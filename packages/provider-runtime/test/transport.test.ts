import { execFile } from 'node:child_process';
import dns from 'node:dns';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer, type AddressInfo, type LookupFunction } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { OpenAIProviderAdapter } from '../src/openai.js';
import {
  events,
  fetchResponse,
  Operation,
  readBody,
  trackProviderCleanup,
} from '../src/transport.js';

const execFileAsync = promisify(execFile);

it('tracks nested operations after their deadline has returned', async () => {
  const controller = new AbortController();
  const drain = trackProviderCleanup(controller.signal);
  const parent = new Operation(controller.signal, 5000);
  const child = new Operation(parent.signal, 5000);
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const result = child.wait(() => pending);
  const rejected = expect(result).rejects.toBeDefined();
  controller.abort();
  await rejected;
  let drained = false;
  const done = drain().then(() => {
    drained = true;
  });
  await Promise.resolve();
  expect(drained).toBe(false);
  finish();
  await done;
  expect(drained).toBe(true);
  child.close();
  parent.close();
});

async function framed(chunks: readonly Uint8Array[]) {
  const operation = new Operation(undefined, 5000);
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
  );
  try {
    const result = [];
    for await (const event of events(operation, response)) result.push(event);
    return result;
  } finally {
    operation.close();
  }
}

describe('bounded SSE framing boundaries', () => {
  it.each(['\n', '\r\n', '\r'])('accepts complete events ending in %j at EOF', async (ending) => {
    const bytes = Buffer.from(`event: ping${ending}data: {"type":"ping"}${ending}${ending}`);
    await expect(framed([bytes])).resolves.toEqual([{ event: 'ping', data: { type: 'ping' } }]);
  });

  it('handles every byte boundary across CRLF and multi-byte UTF-8', async () => {
    const bytes = Buffer.from('event: ping\r\ndata: {"type":"ping","label":"é🧪"}\r\n\r\n');
    await expect(framed([...bytes].map((byte) => Uint8Array.of(byte)))).resolves.toEqual([
      { event: 'ping', data: { type: 'ping', label: 'é🧪' } },
    ]);
  });

  it('joins multiline data with CR-only boundaries', async () => {
    await expect(
      framed([Buffer.from('event: ping\rdata: {\rdata: "type":"ping"}\r\r')]),
    ).resolves.toEqual([{ event: 'ping', data: { type: 'ping' } }]);
  });

  it.each([
    'event: ping\ndata: {"type":"ping"}',
    'event: ping\ndata: {"type":"ping"}\n',
    'event: ping\rdata: {"type":"ping"}\r',
  ])('rejects an event missing its final blank line: %j', async (text) => {
    await expect(framed([Buffer.from(text)])).rejects.toMatchObject({ kind: 'output_invalid' });
  });
});

describe('response reader cleanup', () => {
  it('includes late body cancellation in the work registered before invoke rejects', async () => {
    let respond!: (response: Response) => void;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          respond = resolve;
        }),
    );
    try {
      const controller = new AbortController();
      const pending: Promise<unknown>[] = [];
      const model = 'synthetic-owned-model';
      const adapter = new OpenAIProviderAdapter({
        apiKey: 'synthetic-test-key',
        model,
        authorize: async () => {},
      });
      const result = adapter.invoke(
        { model, messages: [{ role: 'user', content: 'owned test' }], maxOutputTokens: 64 },
        {
          signal: controller.signal,
          trackCompletion: (work) => pending.push(work),
        },
      );
      await Promise.race([result, new Promise<void>((resolve) => setImmediate(resolve))]);
      expect(fetch).toHaveBeenCalledOnce();
      controller.abort();
      await expect(result).rejects.toMatchObject({ kind: 'cancelled' });

      const registered = pending.length;
      const drained = vi.fn();
      const completion = Promise.all(pending).then(drained);
      let fail!: (error: Error) => void;
      const cancel = vi.fn(
        () =>
          new Promise<void>((_, reject) => {
            fail = reject;
          }),
      );
      respond(new Response(new ReadableStream({ cancel })));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(cancel).toHaveBeenCalledOnce();
      fail(new Error('private cancellation diagnostics'));
      expect(drained).not.toHaveBeenCalled();
      await completion;
      expect(pending).toHaveLength(registered);
      expect(drained).toHaveBeenCalledWith(Array(registered).fill(undefined));
    } finally {
      fetch.mockRestore();
    }
  });

  it('keeps signal-based cleanup pending for a late response body', async () => {
    const controller = new AbortController();
    const drain = trackProviderCleanup(controller.signal);
    const operation = new Operation(controller.signal, 5000);
    let respond!: (value: Response) => void;
    const response = new Promise<Response>((resolve) => {
      respond = resolve;
    });
    let close!: () => void;
    const closed = new Promise<void>((resolve) => {
      close = resolve;
    });
    const cancel = vi.fn(() => closed);
    const result = operation.wait(
      () => response,
      (late) => late.body?.cancel(),
    );
    controller.abort();
    await expect(result).rejects.toMatchObject({ kind: 'cancelled' });
    const finished = vi.fn();
    const completion = drain().then(finished);
    respond(new Response(new ReadableStream({ cancel })));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(cancel).toHaveBeenCalledOnce();
    expect(finished).not.toHaveBeenCalled();
    close();
    await completion;
    operation.close();
  });

  it('keeps errored body diagnostics out of every completion promise', async () => {
    const canary = new Error('private stream diagnostic');
    const response = new Response(
      new ReadableStream({ start: (controller) => controller.error(canary) }),
    );
    const pending: Promise<unknown>[] = [];
    const operation = new Operation(undefined, 5000, 'openai', (work) => pending.push(work));
    try {
      await expect(readBody(operation, response)).rejects.toBe(canary);
      expect(pending).toHaveLength(2);
      expect(await Promise.allSettled(pending)).toEqual([
        { status: 'fulfilled', value: undefined },
        { status: 'fulfilled', value: undefined },
      ]);
    } finally {
      operation.close();
    }
  });

  it.each([
    ['JSON', readBody],
    ['SSE', (operation: Operation, response: Response) => events(operation, response).next()],
  ] as const)(
    'tracks pending %s reader cancellation after the bounded read rejects',
    async (_kind, read) => {
      let release!: () => void;
      const cleanup = new Promise<void>((resolve) => {
        release = resolve;
      });
      const cancel = vi.fn(() => cleanup);
      const response = new Response(new ReadableStream({ cancel }));
      const controller = new AbortController();
      const pending: Promise<unknown>[] = [];
      const operation = new Operation(controller.signal, 5000, 'anthropic', (work) => {
        pending.push(work);
      });
      try {
        const result = read(operation, response);
        controller.abort();
        await expect(result).rejects.toMatchObject({ kind: 'cancelled' });
        expect(cancel).toHaveBeenCalledTimes(1);

        const completed = vi.fn();
        const completion = Promise.allSettled(pending).then(completed);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(completed).not.toHaveBeenCalled();
        release();
        await completion;
        expect(completed).toHaveBeenCalledTimes(1);
      } finally {
        release();
        operation.close();
      }
    },
  );
});

describe('native fetch cleanup', () => {
  it('preserves an existing dispatcher for ordinary requests and fails closed for tracking', async () => {
    const { MockAgent, getGlobalDispatcher, setGlobalDispatcher } = await import('undici');
    const original = getGlobalDispatcher();
    const route = new MockAgent();
    route.disableNetConnect();
    route.get('https://probe.invalid').intercept({ path: '/' }).reply(200, 'routed');
    setGlobalDispatcher(route);
    vi.resetModules();
    try {
      const transport = await import('../src/transport.js');
      const ordinary = new transport.Operation(undefined, 5000);
      const tracked = new transport.Operation(undefined, 5000, 'anthropic', () => {});
      try {
        const response = await ordinary.fetch('https://probe.invalid', {});
        expect(await response.text()).toBe('routed');
        await expect(tracked.fetch('https://probe.invalid', {})).rejects.toMatchObject({
          kind: 'invalid_request',
        });
      } finally {
        ordinary.close();
        tracked.close();
      }
    } finally {
      setGlobalDispatcher(original);
      await route.close();
      vi.resetModules();
    }
  });

  it('refuses tracked requests before fetch when a custom route is configured', async () => {
    const { Agent, getGlobalDispatcher, setGlobalDispatcher } = await import('undici');
    const original = getGlobalDispatcher();
    const route = new Agent({ connect: { family: 4 } });
    const operation = new Operation(undefined, 5000, 'anthropic', () => {});
    const send = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected dispatch'));
    try {
      const request: RequestInit = {};
      Reflect.set(request, 'dispatcher', route);
      await expect(
        fetchResponse(operation, 'https://probe.invalid', request),
      ).rejects.toMatchObject({ kind: 'invalid_request' });
      setGlobalDispatcher(route);
      await expect(fetchResponse(operation, 'https://probe.invalid', {})).rejects.toBeDefined();
      expect(send).not.toHaveBeenCalled();
    } finally {
      setGlobalDispatcher(original);
      operation.close();
      send.mockRestore();
      await route.destroy();
    }
  });

  it('rejects on abort and waits for the pending DNS callback without opening a late socket', async () => {
    const connected = vi.fn();
    const server = createServer((socket) => {
      connected();
      socket.destroy();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    let notifyLookup!: () => void;
    const lookupStarted = new Promise<void>((resolve) => {
      notifyLookup = resolve;
    });
    let finishLookup: (() => void) | undefined;
    const lookup: LookupFunction = (_host, options, callback) => {
      finishLookup = () => {
        if (options.all) callback(null, [{ address: '127.0.0.1', family: 4 }]);
        else callback(null, '127.0.0.1', 4);
      };
      notifyLookup();
    };
    const mock = vi.spyOn(dns, 'lookup').mockImplementation(lookup as typeof dns.lookup);
    const controller = new AbortController();
    const pending: Promise<unknown>[] = [];
    const operation = new Operation(controller.signal, 5000, 'anthropic', (work) => {
      pending.push(work);
    });
    try {
      const result = fetchResponse(operation, `http://probe.test:${port}`, { redirect: 'error' });
      void result.catch(() => {});
      await lookupStarted;
      controller.abort();
      await expect(result).rejects.toMatchObject({ kind: 'cancelled' });
      const drained = vi.fn();
      const completion = Promise.allSettled(pending).then(drained);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(drained).not.toHaveBeenCalled();

      finishLookup?.();
      finishLookup = undefined;
      await completion;
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(drained).toHaveBeenCalledOnce();
      expect(connected).not.toHaveBeenCalled();
    } finally {
      operation.close();
      finishLookup?.();
      mock.mockRestore();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('consumes a response and closes the connection even if the completion observer throws', async () => {
    const server = createHttpServer((_req, response) => response.end('probe response'));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    const peerClosed = new Promise<void>((resolve) => {
      server.once('connection', (socket) => socket.once('close', () => resolve()));
    });
    const pending: Promise<unknown>[] = [];
    const operation = new Operation(undefined, 5000, 'anthropic', (work) => {
      pending.push(work);
      throw new Error('simulated observer failure');
    });
    try {
      const response = await fetchResponse(operation, `http://127.0.0.1:${port}`, {
        redirect: 'error',
      });
      const body = await readBody(operation, response);
      expect(Buffer.from(body).toString()).toBe('probe response');
      operation.close();
      await Promise.allSettled(pending);
      await peerClosed;
    } finally {
      operation.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('observes rejections from async completion trackers without unhandled rejections', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    const pending: Promise<unknown>[] = [];
    let asyncRan = 0;
    try {
      const model = 'synthetic-owned-model';
      const adapter = new OpenAIProviderAdapter({
        apiKey: 'synthetic-test-key',
        model,
        authorize: async () => {
          throw new Error('denied by policy');
        },
      });
      await expect(
        adapter.invoke(
          { model, messages: [{ role: 'user', content: 'owned test' }], maxOutputTokens: 64 },
          {
            trackCompletion: async (work) => {
              pending.push(work);
              await work;
              asyncRan += 1;
              throw new Error('async tracker failure after completion');
            },
          },
        ),
      ).rejects.toMatchObject({ kind: 'authentication' });
      expect(pending.length).toBeGreaterThan(0);
      await Promise.all(pending);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(asyncRan).toBe(pending.length);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

async function buildTransportEsmFixture(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const packageRoot = fileURLToPath(new URL('..', import.meta.url));
  const dir = await mkdtemp(join(tmpdir(), 'ctr-transport-esm-'));
  try {
    await writeFile(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
    await symlink(join(packageRoot, 'node_modules'), join(dir, 'node_modules'), 'junction');
    for (const file of ['native-errors', 'transport'] as const) {
      const source = await readFile(join(packageRoot, 'src', `${file}.ts`), 'utf8');
      const output = ts.transpileModule(source, {
        fileName: `${file}.ts`,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2023,
        },
      });
      await writeFile(join(dir, `${file}.js`), output.outputText);
    }
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  return {
    dir,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

describe('real Node ESM dispatcher detection', () => {
  it('allows tracked direct fetch in Node ESM when node:http is statically imported in either order', async () => {
    const fixture = await buildTransportEsmFixture();
    try {
      const cases = [
        {
          name: 'transport-first.mjs',
          imports: `import { Operation, readBody } from './transport.js';\nimport { createServer } from 'node:http';`,
        },
        {
          name: 'http-first.mjs',
          imports: `import { createServer } from 'node:http';\nimport { Operation, readBody } from './transport.js';`,
        },
      ];
      for (const entry of cases) {
        const script = `
          ${entry.imports}
          import { once } from 'node:events';

          const server = createServer((_req, res) => res.end('esm-tracked-ok'));
          server.listen(0, '127.0.0.1');
          await once(server, 'listening');
          const { port } = server.address();
          try {
            // Exercise an ordinary fetch first so the default Agent populates its pool.
            const ordinary = await fetch(\`http://127.0.0.1:\${port}\`);
            if (await ordinary.text() !== 'esm-tracked-ok') throw new Error('ordinary mismatch');

            const peerClosed = new Promise((resolve) => {
              server.once('connection', (socket) => socket.once('close', resolve));
            });
            const pending = [];
            const operation = new Operation(undefined, 5000, 'anthropic', (work) => {
              pending.push(work);
            });
            try {
              const response = await operation.fetch(\`http://127.0.0.1:\${port}\`, {});
              const body = Buffer.from(await readBody(operation, response)).toString('utf8');
              if (response.status !== 200 || body !== 'esm-tracked-ok') {
                throw new Error(\`unexpected tracked response: \${response.status} \${body}\`);
              }
              operation.close();
              await Promise.all(pending);
              await peerClosed;
            } finally {
              operation.close();
            }
            process.stdout.write(JSON.stringify({ ok: true, tracked: pending.length }));
          } finally {
            server.closeAllConnections();
            await new Promise((resolve) => server.close(resolve));
          }
        `;
        const entryPath = join(fixture.dir, entry.name);
        await writeFile(entryPath, script);
        const { stdout } = await execFileAsync(process.execPath, [entryPath], {
          cwd: fixture.dir,
          timeout: 15_000,
        });
        const parsed = JSON.parse(stdout) as { ok: boolean; tracked: number };
        expect(parsed.ok).toBe(true);
        expect(parsed.tracked).toBeGreaterThan(0);
      }
    } finally {
      await fixture.cleanup();
    }
  });

  it('fails closed for tracked fetch under --use-env-proxy and NODE_USE_ENV_PROXY while preserving ordinary proxied fetch', async () => {
    const fixture = await buildTransportEsmFixture();
    try {
      let originHits = 0;
      const origin = createHttpServer((_req, res) => {
        originHits += 1;
        res.end('origin-direct');
      });
      origin.listen(0, '127.0.0.1');
      await once(origin, 'listening');
      const originPort = (origin.address() as AddressInfo).port;

      let proxyHits = 0;
      const proxy = createHttpServer((_req, res) => {
        proxyHits += 1;
        res.end('via-proxy');
      });
      proxy.on('connect', (_req, socket) => {
        proxyHits += 1;
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        socket.once('data', () => {
          socket.end(
            'HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 9\r\nConnection: close\r\n\r\nvia-proxy',
          );
        });
      });
      proxy.listen(0, '127.0.0.1');
      await once(proxy, 'listening');
      const proxyPort = (proxy.address() as AddressInfo).port;

      try {
        const script = `
          import { Operation } from './transport.js';
          import 'node:http';

          const target = process.env.TARGET_URL;
          const tracked = new Operation(undefined, 5000, 'anthropic', () => {});
          let trackedKind = null;
          try {
            await tracked.fetch(target, {});
          } catch (error) {
            trackedKind = error && typeof error === 'object' ? error.kind ?? 'unknown' : 'unknown';
          } finally {
            tracked.close();
          }

          const ordinary = new Operation(undefined, 5000, 'anthropic');
          let ordinaryBody = null;
          try {
            if (process.env.CHECK_ORDINARY === '1') {
              const response = await ordinary.fetch(target, {});
              ordinaryBody = await response.text();
            }
          } finally {
            ordinary.close();
          }
          process.stdout.write(JSON.stringify({ trackedKind, ordinaryBody }));
        `;
        const entryPath = join(fixture.dir, 'env-proxy.mjs');
        await writeFile(entryPath, script);

        const baseEnv: NodeJS.ProcessEnv = { ...process.env };
        for (const key of [
          'HTTP_PROXY',
          'http_proxy',
          'HTTPS_PROXY',
          'https_proxy',
          'NO_PROXY',
          'no_proxy',
          'NODE_USE_ENV_PROXY',
          'NODE_OPTIONS',
        ]) {
          delete baseEnv[key];
        }

        const httpProxyRun = await execFileAsync(process.execPath, ['--use-env-proxy', entryPath], {
          cwd: fixture.dir,
          timeout: 15_000,
          env: {
            ...baseEnv,
            HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
            TARGET_URL: `http://127.0.0.1:${originPort}/probe`,
            CHECK_ORDINARY: '1',
          },
        });
        expect(JSON.parse(httpProxyRun.stdout)).toEqual({
          trackedKind: 'invalid_request',
          ordinaryBody: 'via-proxy',
        });
        expect(proxyHits).toBe(1);
        expect(originHits).toBe(0);

        const httpsProxyRun = await execFileAsync(process.execPath, [entryPath], {
          cwd: fixture.dir,
          timeout: 15_000,
          env: {
            ...baseEnv,
            NODE_USE_ENV_PROXY: '1',
            HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
            TARGET_URL: `https://probe.invalid/v1/messages`,
            CHECK_ORDINARY: '0',
          },
        });
        expect(JSON.parse(httpsProxyRun.stdout)).toEqual({
          trackedKind: 'invalid_request',
          ordinaryBody: null,
        });
        expect(proxyHits).toBe(1);
        expect(originHits).toBe(0);
      } finally {
        proxy.closeAllConnections();
        origin.closeAllConnections();
        await Promise.all([
          new Promise<void>((resolve) => proxy.close(() => resolve())),
          new Promise<void>((resolve) => origin.close(() => resolve())),
        ]);
      }
    } finally {
      await fixture.cleanup();
    }
  });

  it('fails closed in real Node ESM for preinstalled custom, subclassed, composed or mutated dispatchers', async () => {
    const fixture = await buildTransportEsmFixture();
    try {
      const preload = `
        import { ProxyAgent, setGlobalDispatcher } from 'undici';
        setGlobalDispatcher(new ProxyAgent('http://127.0.0.1:8080'));
      `;
      const preloadPath = join(fixture.dir, 'preload.mjs');
      await writeFile(preloadPath, preload);

      const staticEntry = `
        import { Operation } from './transport.js';
        import 'node:http';

        let fetchCalled = false;
        globalThis.fetch = async () => {
          fetchCalled = true;
          throw new Error('fetch should not be called');
        };
        const operation = new Operation(undefined, 5000, 'openai', () => {});
        let kind = null;
        try {
          await operation.fetch('https://probe.invalid/v1/responses', {});
        } catch (error) {
          kind = error && typeof error === 'object' ? error.kind ?? 'unknown' : 'unknown';
        } finally {
          operation.close();
        }
        process.stdout.write(JSON.stringify({ kind, fetchCalled }));
      `;
      const staticEntryPath = join(fixture.dir, 'static-preloaded.mjs');
      await writeFile(staticEntryPath, staticEntry);

      const staticRun = await execFileAsync(
        process.execPath,
        ['--import', preloadPath, staticEntryPath],
        { cwd: fixture.dir, timeout: 15_000 },
      );
      expect(JSON.parse(staticRun.stdout)).toEqual({
        kind: 'invalid_request',
        fetchCalled: false,
      });

      const matrixScript = `
        import 'node:http';
        import {
          Agent,
          EnvHttpProxyAgent,
          MockAgent,
          Pool,
          ProxyAgent,
          getGlobalDispatcher,
          setGlobalDispatcher,
        } from 'undici';

        class CustomAgent extends Agent {}

        let fetchCalled = false;
        globalThis.fetch = async () => {
          fetchCalled = true;
          throw new Error('fetch should not be called');
        };

        const original = getGlobalDispatcher();
        const NodeAgent = original.constructor;
        class NodeCustomAgent extends NodeAgent {}

        const cases = [
          ['proxy', async () => new ProxyAgent('http://127.0.0.1:8080')],
          ['env-proxy', async () => new EnvHttpProxyAgent()],
          ['mock', async () => new MockAgent()],
          ['connect', async () => new Agent({ connect: { family: 4 } })],
          ['tls', async () => new Agent({ tls: { rejectUnauthorized: false } })],
          ['factory', async () => new Agent({ factory: (origin, opts) => new Pool(origin, opts) })],
          ['interceptors', async () => new Agent({ interceptors: { Agent: [(d) => d] } })],
          ['connections', async () => new Agent({ connections: 2 })],
          ['max-origins', async () => new Agent({ maxOrigins: 4 })],
          ['composed', async () => new Agent().compose((dispatch) => dispatch)],
          ['subclass', async () => new CustomAgent()],
          ['node-connect', async () => new NodeAgent({ connect: { family: 4 } })],
          ['node-tls', async () => new NodeAgent({ tls: { rejectUnauthorized: false } })],
          ['node-factory', async () => new NodeAgent({ factory: () => { throw new Error('unused'); } })],
          ['node-composed', async () => new NodeAgent().compose((dispatch) => dispatch)],
          ['node-subclass', async () => new NodeCustomAgent()],
          ['mutated-dispatch', async () => {
            const agent = new Agent();
            const originalDispatch = agent.dispatch;
            agent.dispatch = function patchedDispatch(opts, handler) {
              return originalDispatch.call(this, opts, handler);
            };
            return agent;
          }],
          ['closed', async () => {
            const agent = new Agent();
            await agent.close();
            return agent;
          }],
        ];

        const results = {};
        try {
          for (const [name, create] of cases) {
            const dispatcher = await create();
            setGlobalDispatcher(dispatcher);
            const { Operation } = await import(\`./transport.js?case=\${name}\`);
            const operation = new Operation(undefined, 5000, 'openai', () => {});
            try {
              await operation.fetch('https://probe.invalid/v1/responses', {});
              results[name] = 'unexpected_success';
            } catch (error) {
              results[name] = error && typeof error === 'object' ? error.kind ?? 'unknown' : 'unknown';
            } finally {
              operation.close();
              if (!dispatcher.closed && typeof dispatcher.close === 'function') {
                await dispatcher.close();
              }
            }
          }

          // Also verify in-place mutation of an accepted default dispatcher after load fails closed.
          setGlobalDispatcher(original);
          const { Operation: LoadedOp } = await import('./transport.js?case=after-load-mutation');
          const origDispatch = original.dispatch;
          original.dispatch = function patchedAfterLoad(opts, handler) {
            return origDispatch.call(this, opts, handler);
          };
          const mutatedOp = new LoadedOp(undefined, 5000, 'anthropic', () => {});
          try {
            await mutatedOp.fetch('https://probe.invalid/v1/messages', {});
            results['after-load-mutation'] = 'unexpected_success';
          } catch (error) {
            results['after-load-mutation'] =
              error && typeof error === 'object' ? error.kind ?? 'unknown' : 'unknown';
          } finally {
            delete original.dispatch;
            mutatedOp.close();
          }
        } finally {
          setGlobalDispatcher(original);
        }
        process.stdout.write(JSON.stringify({ results, fetchCalled }));
      `;
      const matrixPath = join(fixture.dir, 'dispatcher-matrix.mjs');
      await writeFile(matrixPath, matrixScript);

      const matrixRun = await execFileAsync(process.execPath, [matrixPath], {
        cwd: fixture.dir,
        timeout: 15_000,
      });
      const parsed = JSON.parse(matrixRun.stdout) as {
        results: Record<string, string>;
        fetchCalled: boolean;
      };
      expect(parsed.fetchCalled).toBe(false);
      for (const [name, kind] of Object.entries(parsed.results)) {
        expect(kind, `case=${name}`).toBe('invalid_request');
      }
      expect(Object.keys(parsed.results)).toHaveLength(19);
    } finally {
      await fixture.cleanup();
    }
  }, 20_000);

  it('fails closed without a second loopback hit when prototype dispatch methods are wrapped before or after load', async () => {
    const fixture = await buildTransportEsmFixture();
    let serverHits = 0;
    const server = createHttpServer((_req, res) => {
      serverHits += 1;
      res.end('loopback-ok');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    try {
      const target = `http://127.0.0.1:${port}/probe`;
      const cases = [
        { name: 'node-base-after', runtime: 'node', target: 'base', timing: 'after' },
        { name: 'node-base-before', runtime: 'node', target: 'base', timing: 'before' },
        { name: 'node-agent-symbol-after', runtime: 'node', target: 'agent', timing: 'after' },
        { name: 'node-agent-symbol-before', runtime: 'node', target: 'agent', timing: 'before' },
        { name: 'npm-base-after', runtime: 'npm', target: 'base', timing: 'after' },
        { name: 'npm-base-before', runtime: 'npm', target: 'base', timing: 'before' },
        { name: 'npm-agent-symbol-after', runtime: 'npm', target: 'agent', timing: 'after' },
        { name: 'npm-agent-symbol-before', runtime: 'npm', target: 'agent', timing: 'before' },
      ] as const;

      for (const spec of cases) {
        serverHits = 0;
        const script = `
          ${spec.runtime === 'node' ? "import 'node:http';" : "import { getGlobalDispatcher } from 'undici';"}

          const targetUrl = ${JSON.stringify(target)};
          const timing = ${JSON.stringify(spec.timing)};
          const patchTarget = ${JSON.stringify(spec.target)};

          ${
            spec.runtime === 'node'
              ? "const globalDispatcher = Reflect.get(globalThis, Symbol.for('undici.globalDispatcher.1'));"
              : 'const globalDispatcher = getGlobalDispatcher();'
          }
          const agentProto = Object.getPrototypeOf(globalDispatcher);
          const baseProto = Object.getPrototypeOf(agentProto);
          const agentDispatchSym = Object.getOwnPropertySymbols(agentProto).find(
            (symbol) => symbol.description === 'dispatch',
          );

          let wrapperCalls = 0;
          function installWrapper() {
            if (patchTarget === 'base') {
              const orig = baseProto.dispatch;
              baseProto.dispatch = function wrappedBaseDispatch(opts, handler) {
                wrapperCalls += 1;
                return orig.call(this, opts, handler);
              };
              return () => {
                baseProto.dispatch = orig;
              };
            }
            const orig = agentProto[agentDispatchSym];
            agentProto[agentDispatchSym] = function wrappedAgentDispatch(opts, handler) {
              wrapperCalls += 1;
              return orig.call(this, opts, handler);
            };
            return () => {
              agentProto[agentDispatchSym] = orig;
            };
          }

          let restore = () => {};
          try {
            let Operation;
            if (timing === 'before') {
              restore = installWrapper();
              ({ Operation } = await import('./transport.js'));
            } else {
              ({ Operation } = await import('./transport.js'));
              restore = installWrapper();
            }

            const ordinary = await fetch(targetUrl);
            const ordinaryBody = await ordinary.text();
            const wrapperCallsAfterOrdinary = wrapperCalls;

            const tracked = new Operation(undefined, 5000, 'anthropic', () => {});
            let trackedKind = null;
            try {
              const response = await tracked.fetch(targetUrl, {});
              await response.text();
              trackedKind = 'unexpected_success';
            } catch (error) {
              trackedKind =
                error && typeof error === 'object' ? (error.kind ?? 'unknown') : 'unknown';
            } finally {
              tracked.close();
            }

            process.stdout.write(
              JSON.stringify({
                ordinaryBody,
                wrapperCallsAfterOrdinary,
                wrapperCallsAfterTracked: wrapperCalls,
                trackedKind,
              }),
            );
          } finally {
            restore();
          }
        `;
        const entryPath = join(fixture.dir, `proto-wrap-${spec.name}.mjs`);
        await writeFile(entryPath, script);
        const { stdout } = await execFileAsync(process.execPath, [entryPath], {
          cwd: fixture.dir,
          timeout: 15_000,
        });
        const parsed = JSON.parse(stdout) as {
          ordinaryBody: string;
          wrapperCallsAfterOrdinary: number;
          wrapperCallsAfterTracked: number;
          trackedKind: string;
        };
        expect(parsed.ordinaryBody, `ordinaryBody case=${spec.name}`).toBe('loopback-ok');
        expect(
          parsed.wrapperCallsAfterOrdinary,
          `wrapperCallsAfterOrdinary case=${spec.name}`,
        ).toBeGreaterThan(0);
        expect(parsed.trackedKind, `trackedKind case=${spec.name}`).toBe('invalid_request');
        expect(parsed.wrapperCallsAfterTracked, `wrapperCallsAfterTracked case=${spec.name}`).toBe(
          parsed.wrapperCallsAfterOrdinary,
        );
        expect(serverHits, `serverHits case=${spec.name}`).toBe(1);
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fixture.cleanup();
    }
  }, 30_000);

  it('fails closed when prototype dispatch methods are unverifiable or replaced with non-baseline descriptors', async () => {
    const fixture = await buildTransportEsmFixture();
    try {
      const script = `
        import 'node:http';

        let fetchCalled = false;
        globalThis.fetch = async () => {
          fetchCalled = true;
          throw new Error('fetch should not be called');
        };

        const original = Reflect.get(globalThis, Symbol.for('undici.globalDispatcher.1'));
        const agentProto = Object.getPrototypeOf(original);
        const baseProto = Object.getPrototypeOf(agentProto);
        const agentDispatchSym = Object.getOwnPropertySymbols(agentProto).find(
          (symbol) => symbol.description === 'dispatch',
        );
        const origBaseDesc = Object.getOwnPropertyDescriptor(baseProto, 'dispatch');
        const origAgentDesc = Object.getOwnPropertyDescriptor(agentProto, agentDispatchSym);

        const cases = [
          ['base-proxy', () => {
            baseProto.dispatch = new Proxy(origBaseDesc.value, {});
            return () => Object.defineProperty(baseProto, 'dispatch', origBaseDesc);
          }],
          ['base-bound', () => {
            baseProto.dispatch = origBaseDesc.value.bind(original);
            return () => Object.defineProperty(baseProto, 'dispatch', origBaseDesc);
          }],
          ['base-getter', () => {
            Object.defineProperty(baseProto, 'dispatch', {
              configurable: true,
              enumerable: false,
              get() {
                return origBaseDesc.value;
              },
            });
            return () => Object.defineProperty(baseProto, 'dispatch', origBaseDesc);
          }],
          ['base-tostring-spoof', () => {
            const fake = function dispatch(opts, handler) {
              return origBaseDesc.value.call(this, opts, handler);
            };
            Object.defineProperty(fake, 'toString', {
              value: () => Function.prototype.toString.call(origBaseDesc.value),
            });
            baseProto.dispatch = fake;
            return () => Object.defineProperty(baseProto, 'dispatch', origBaseDesc);
          }],
          ['agent-symbol-proxy', () => {
            agentProto[agentDispatchSym] = new Proxy(origAgentDesc.value, {});
            return () => Object.defineProperty(agentProto, agentDispatchSym, origAgentDesc);
          }],
          ['agent-symbol-getter', () => {
            Object.defineProperty(agentProto, agentDispatchSym, {
              configurable: true,
              enumerable: false,
              get() {
                return origAgentDesc.value;
              },
            });
            return () => Object.defineProperty(agentProto, agentDispatchSym, origAgentDesc);
          }],
          ['agent-duplicate-symbol', () => {
            const extra = Symbol('dispatch');
            agentProto[extra] = origAgentDesc.value;
            return () => {
              delete agentProto[extra];
            };
          }],
          ['agent-proto-dispatch', () => {
            agentProto.dispatch = origBaseDesc.value;
            return () => {
              delete agentProto.dispatch;
            };
          }],
        ];

        const results = {};
        for (const [name, apply] of cases) {
          const restore = apply();
          try {
            const { Operation } = await import(\`./transport.js?unverifiable=\${name}\`);
            const op = new Operation(undefined, 5000, 'openai', () => {});
            try {
              await op.fetch('https://probe.invalid/v1/responses', {});
              results[name] = 'unexpected_success';
            } catch (error) {
              results[name] =
                error && typeof error === 'object' ? (error.kind ?? 'unknown') : 'unknown';
            } finally {
              op.close();
            }
          } finally {
            restore();
          }
        }

        // Also check replacing baseProto.dispatch after load with a distinct function that has
        // matching canonical source text (guards against post-load identity swap).
        const { Operation: LoadedOp } = await import('./transport.js?unverifiable=same-source-after-load');
        const cloned = ({ [origBaseDesc.value.name]: undefined,
          dispatch(opts, handler) {
            if (!handler || typeof handler !== 'object') {
              throw new InvalidArgumentError('handler must be an object');
            }
            handler = UnwrapHandler.unwrap(handler);
            try {
              if (!opts || typeof opts !== 'object') {
                throw new InvalidArgumentError('opts must be an object.');
              }
              if (this[kDestroyed] || this[kOnDestroyed]) {
                throw new ClientDestroyedError();
              }
              if (this[kClosed]) {
                throw new ClientClosedError();
              }
              return this[kDispatch](opts, handler);
            } catch (err) {
              if (typeof handler.onError !== 'function') {
                throw err;
              }
              handler.onError(err);
              return false;
            }
          },
        }).dispatch;
        baseProto.dispatch = cloned;
        const afterLoadOp = new LoadedOp(undefined, 5000, 'anthropic', () => {});
        try {
          await afterLoadOp.fetch('https://probe.invalid/v1/messages', {});
          results['base-same-source-after-load'] = 'unexpected_success';
        } catch (error) {
          results['base-same-source-after-load'] =
            error && typeof error === 'object' ? (error.kind ?? 'unknown') : 'unknown';
        } finally {
          Object.defineProperty(baseProto, 'dispatch', origBaseDesc);
          afterLoadOp.close();
        }

        process.stdout.write(JSON.stringify({ results, fetchCalled }));
      `;
      const entryPath = join(fixture.dir, 'unverifiable-dispatch.mjs');
      await writeFile(entryPath, script);
      const { stdout } = await execFileAsync(process.execPath, [entryPath], {
        cwd: fixture.dir,
        timeout: 15_000,
      });
      const parsed = JSON.parse(stdout) as {
        results: Record<string, string>;
        fetchCalled: boolean;
      };
      expect(parsed.fetchCalled).toBe(false);
      for (const [name, kind] of Object.entries(parsed.results)) {
        expect(kind, `case=${name}`).toBe('invalid_request');
      }
      expect(Object.keys(parsed.results)).toHaveLength(9);
    } finally {
      await fixture.cleanup();
    }
  }, 20_000);
});
