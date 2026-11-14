import { generateKeyPairSync, verify } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { captureInstallationLifecycle, type LifecycleBinding } from '../src/lifecycle-client.js';
import { captureConfiguredInstallationLifecycle } from '../src/lifecycle.js';

const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const credential = `ghs_123_${'a'.repeat(180)}.${'b-'.repeat(90)}.${'c'.repeat(150)}`;
const binding: LifecycleBinding = {
  tenantId: '10000000-0000-4000-8000-000000000001',
  organizationId: '20000000-0000-4000-8000-000000000001',
  organizationGithubId: '70',
  installationId: '30000000-0000-4000-8000-000000000001',
  githubInstallationId: '42',
  app: 'review',
  githubAppId: '123',
  revision: '0',
  state: 'active',
};
let directory: string;
let environment: NodeJS.ProcessEnv;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ctr-lifecycle-'));
  const keyPath = join(directory, 'key.pem');
  await writeFile(keyPath, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    mode: 0o600,
  });
  environment = {
    CTR_REVIEW_APP_CLIENT_ID: 'Iv1.review',
    CTR_REVIEW_APP_PRIVATE_KEY_PATH: keyPath,
    CTR_PLANNER_APP_CLIENT_ID: 'Iv1.planner',
    CTR_PLANNER_APP_PRIVATE_KEY_PATH: keyPath,
  };
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const installation = (extra: Record<string, unknown> = {}) => ({
  id: 42,
  app_id: 123,
  account: { id: 70 },
  repository_selection: 'selected',
  updated_at: '2026-11-13T00:00:00Z',
  suspended_at: null,
  ...extra,
});
const repository = (id = 100) => ({
  id,
  name: `repository-${id}`,
  full_name: `organization/repository-${id}`,
  owner: { id: 70, login: 'organization' },
  default_branch: 'main',
  archived: false,
});
const accessToken = (extra: Record<string, unknown> = {}) => ({
  token: credential,
  expires_at: new Date(Date.now() + 3600000).toISOString(),
  permissions: { metadata: 'read' },
  ...extra,
});
type Call = { path: string; method: string; authorization: string; body: string };
type Reply = (call: Call, index: number) => Response | Promise<Response>;
const normal: Reply = (call) => {
  if (call.path === '/app') return json({ id: 123 });
  if (call.path === '/app/installations/42') return json(installation());
  if (call.path === '/app/installations/42/access_tokens') return json(accessToken(), 201);
  if (call.path.startsWith('/installation/repositories?'))
    return json({ total_count: 1, repositories: [repository()] });
  return json({}, 500);
};

/** All test requests are forwarded to an owned ephemeral loopback server. */
async function withProtocol<T>(
  reply: Reply,
  operation: (
    options: {
      environment: NodeJS.ProcessEnv;
      transport: typeof fetch;
    },
    calls: Call[],
  ) => Promise<T>,
): Promise<T> {
  const calls: Call[] = [];
  const server = createServer(async (request: IncomingMessage, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const call = {
        path: request.url!,
        method: request.method!,
        authorization: request.headers.authorization ?? '',
        body: Buffer.concat(chunks).toString('utf8'),
      };
      calls.push(call);
      const result = await reply(call, calls.length - 1);
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(Buffer.from(await result.arrayBuffer()));
    } catch {
      response.destroy();
    }
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Owned server unavailable');
  const transport: typeof fetch = (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe('https://api.github.com');
    expect(init?.redirect).toBe('manual');
    expect(new Headers(init?.headers).get('x-github-api-version')).toBe('2026-03-10');
    return fetch(`http://127.0.0.1:${address.port}${url.pathname}${url.search}`, init);
  };
  try {
    return await operation({ environment, transport }, calls);
  } finally {
    const closed = new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    server.closeAllConnections();
    await closed;
  }
}

describe('authoritative installation acquisition', () => {
  it.each(['review', 'planner'] as const)(
    'uses selected %s App and confirms complete repositories twice',
    async (app) => {
      await withProtocol(normal, async (options, calls) => {
        const result = await captureInstallationLifecycle({ ...binding, app }, options);
        expect(result).toEqual({
          state: 'active',
          installationId: '42',
          appId: '123',
          accountId: '70',
          suspendedAt: null,
          repositories: [
            {
              id: '100',
              ownerId: '70',
              fullName: 'organization/repository-100',
              defaultBranch: 'main',
              archived: false,
            },
          ],
        });
        expect(Object.isFrozen(result)).toBe(true);
        expect(Object.isFrozen(result.repositories)).toBe(true);
        expect(calls).toHaveLength(6);
        const tokenCall = calls.find((call) => call.method === 'POST')!;
        expect(JSON.parse(tokenCall.body)).toEqual({ permissions: { metadata: 'read' } });
        const jwt = tokenCall.authorization.slice(7).split('.');
        expect(
          verify(
            'RSA-SHA256',
            Buffer.from(`${jwt[0]}.${jwt[1]}`),
            pair.publicKey,
            Buffer.from(jwt[2]!, 'base64url'),
          ),
        ).toBe(true);
        expect(JSON.parse(Buffer.from(jwt[1]!, 'base64url').toString()).iss).toBe(`Iv1.${app}`);
        expect(
          calls.filter((call) => call.path.startsWith('/installation/repositories?')),
        ).toHaveLength(2);
        expect(
          calls
            .filter((call) => call.path.startsWith('/installation/repositories?'))
            .every((call) => call.authorization === `Bearer ${credential}`),
        ).toBe(true);
        expect(JSON.stringify(result)).not.toContain(credential);
      });
    },
  );

  it('enumerates the full two-page ceiling twice and canonicalizes order', async () => {
    await withProtocol(
      (call, index) => {
        if (!call.path.startsWith('/installation/repositories?')) return normal(call, index);
        const page = new URL(`https://api.github.com${call.path}`).searchParams.get('page');
        return json({
          total_count: 200,
          repositories: Array.from({ length: 100 }, (_, i) =>
            repository((page === '1' ? 100 : 200) + i),
          ).reverse(),
        });
      },
      async (options, calls) => {
        const result = await captureInstallationLifecycle(binding, options);
        expect(result.repositories).toHaveLength(200);
        expect(result.repositories[0]?.id).toBe('100');
        expect(
          calls.filter((call) => call.path.startsWith('/installation/repositories?')),
        ).toHaveLength(4);
      },
    );
  });

  it('checks suspension without minting or enumerating installation credentials', async () => {
    await withProtocol(
      (call, index) =>
        call.path === '/app/installations/42'
          ? json(installation({ suspended_at: '2026-11-13T01:00:00Z' }))
          : normal(call, index),
      async (options, calls) => {
        expect(await captureInstallationLifecycle(binding, options)).toMatchObject({
          state: 'suspended',
          repositories: [],
        });
        expect(calls).toHaveLength(3);
        expect(calls.some((call) => call.method === 'POST')).toBe(false);
      },
    );
  });

  it('returns deleted only after verifying the configured App identity', async () => {
    await withProtocol(
      (call, index) =>
        call.path === '/app/installations/42' ? json({}, 404) : normal(call, index),
      async (options, calls) => {
        expect(await captureInstallationLifecycle(binding, options)).toMatchObject({
          state: 'deleted',
          repositories: [],
        });
        expect(calls.map((call) => call.path)).toEqual(['/app', '/app/installations/42']);
      },
    );
  });

  it.each([301, 403, 429, 500])('fails closed on installation HTTP %s', async (status) => {
    await withProtocol(
      (call, index) =>
        call.path === '/app/installations/42' ? json({}, status) : normal(call, index),
      async (options) => {
        await expect(captureInstallationLifecycle(binding, options)).rejects.toMatchObject({
          reason: 'http',
          status,
        });
      },
    );
  });

  it.each([
    { id: 43 },
    { app_id: 124 },
    { account: { id: 71 } },
    { id: Number.MAX_SAFE_INTEGER + 1 },
    { repository_selection: 'unknown' },
    { updated_at: '2026-02-30T00:00:00Z' },
    { suspended_at: '2026-11-13T24:00:00Z' },
  ])('rejects malformed or foreign installation metadata %j', async (change) => {
    await withProtocol(
      (call, index) =>
        call.path === '/app/installations/42' ? json(installation(change)) : normal(call, index),
      async (options, calls) => {
        await expect(captureInstallationLifecycle(binding, options)).rejects.toMatchObject({
          reason: 'response',
        });
        expect(calls.some((call) => call.method === 'POST')).toBe(false);
      },
    );
  });

  it.each([
    { token: '' },
    { token: `${credential}\n` },
    { token: 'x'.repeat(4097) },
    { token: 'a b' },
    { permissions: { metadata: 'read', contents: 'read' } },
    { permissions: { metadata: 'write' } },
    { expires_at: new Date(0).toISOString() },
    { expires_at: '2026-02-30T00:00:00Z' },
  ])('rejects unsafe, expired or overprivileged credential response %j', async (change) => {
    await withProtocol(
      (call, index) =>
        call.method === 'POST' ? json(accessToken(change), 201) : normal(call, index),
      async (options, calls) => {
        await expect(captureInstallationLifecycle(binding, options)).rejects.toMatchObject({
          reason: 'response',
        });
        expect(calls.some((call) => call.path.startsWith('/installation/repositories?'))).toBe(
          false,
        );
      },
    );
  });

  it.each([
    { total_count: 201, repositories: [] },
    { total_count: 2, repositories: [repository()] },
    { total_count: 2, repositories: [repository(), repository()] },
    {
      total_count: 1,
      repositories: [{ ...repository(), owner: { id: 71, login: 'organization' } }],
    },
    { total_count: 1, repositories: [{ ...repository(), default_branch: 'bad\nbranch' }] },
    { total_count: 1, repositories: [{ ...repository(), full_name: 'organization/other' }] },
  ])('rejects incomplete or ambiguous repository enumeration %j', async (response) => {
    await withProtocol(
      (call, index) =>
        call.path.startsWith('/installation/repositories?') ? json(response) : normal(call, index),
      async (options) => {
        await expect(captureInstallationLifecycle(binding, options)).rejects.toHaveProperty(
          'reason',
          response.total_count > 200 ? 'limit' : 'response',
        );
      },
    );
  });

  it('refuses a changing repository set instead of applying a mixed snapshot', async () => {
    let enumerations = 0;
    await withProtocol(
      (call, index) =>
        call.path.startsWith('/installation/repositories?')
          ? json({ total_count: 1, repositories: [repository(++enumerations === 1 ? 100 : 101)] })
          : normal(call, index),
      async (options) => {
        await expect(captureInstallationLifecycle(binding, options)).rejects.toHaveProperty(
          'reason',
          'changed',
        );
      },
    );
  });

  it('refuses suspension occurring after repository acquisition', async () => {
    let reads = 0;
    await withProtocol(
      (call, index) =>
        call.path === '/app/installations/42'
          ? json(installation(++reads === 1 ? {} : { suspended_at: '2026-11-13T01:00:00Z' }))
          : normal(call, index),
      async (options) => {
        await expect(captureInstallationLifecycle(binding, options)).rejects.toHaveProperty(
          'reason',
          'changed',
        );
      },
    );
  });

  it('does not contact an installation when App identity mismatches', async () => {
    await withProtocol(
      () => json({ id: 124 }),
      async (options, calls) => {
        await expect(captureInstallationLifecycle(binding, options)).rejects.toHaveProperty(
          'reason',
          'response',
        );
        expect(calls).toHaveLength(1);
      },
    );
  });

  it('uses fixed redacted errors for malformed JSON and UTF-8', async () => {
    for (const response of [
      new Response('private installation secret'),
      new Response(new Uint8Array([0xff])),
    ]) {
      await withProtocol(
        () => response,
        async (options) => {
          await expect(captureInstallationLifecycle(binding, options)).rejects.toMatchObject({
            reason: 'response',
            message: 'Installation acquisition failed: response',
          });
        },
      );
    }
  });

  it('rejects oversized response bytes before parsing private JSON', async () => {
    await withProtocol(
      () => new Response('x'.repeat(2 * 1024 * 1024 + 1)),
      async (options) => {
        await expect(captureInstallationLifecycle(binding, options)).rejects.toMatchObject({
          reason: 'limit',
          message: 'Installation acquisition failed: limit',
        });
      },
    );
  });

  it.each([
    { tenantId: undefined },
    { organizationId: 'tenant-claim' },
    { installationId: null },
    { githubInstallationId: '../other' },
    { githubAppId: '9007199254740992' },
    { revision: '9223372036854775808' },
    { revision: 1 },
    { app: 'unknown' },
    { state: 'unknown' },
  ])('rejects malformed trusted bindings before network work %j', async (change) => {
    const transport = vi.fn<typeof fetch>();
    await expect(
      captureInstallationLifecycle({ ...binding, ...change } as LifecycleBinding, {
        environment,
        transport,
      }),
    ).rejects.toHaveProperty('reason', 'configuration');
    expect(transport).not.toHaveBeenCalled();
  });

  it('snapshots trusted binding before a caller can mutate it across network awaits', async () => {
    const mutable = { ...binding };
    await withProtocol(
      (call, index) => {
        if (call.path === '/app') {
          mutable.githubInstallationId = '999';
          mutable.githubAppId = '999';
        }
        return normal(call, index);
      },
      async (options, calls) => {
        expect(await captureInstallationLifecycle(mutable, options)).toMatchObject({
          installationId: '42',
          appId: '123',
        });
        expect(calls.some((call) => call.path.includes('999'))).toBe(false);
      },
    );
  });

  it('provides a fixed-origin configured wrapper without environment mutation', async () => {
    const priorClient = process.env.CTR_REVIEW_APP_CLIENT_ID;
    const priorKey = process.env.CTR_REVIEW_APP_PRIVATE_KEY_PATH;
    const requests: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input));
        expect(url.origin).toBe('https://api.github.com');
        expect(init?.redirect).toBe('manual');
        requests.push(url.pathname);
        if (url.pathname === '/app') return json({ id: 123 });
        return json({}, 404);
      }),
    );
    expect(
      await captureConfiguredInstallationLifecycle(binding, {
        clientId: environment.CTR_REVIEW_APP_CLIENT_ID!,
        privateKeyPath: environment.CTR_REVIEW_APP_PRIVATE_KEY_PATH!,
      }),
    ).toMatchObject({ state: 'deleted' });
    expect(requests).toEqual(['/app', '/app/installations/42']);
    expect(process.env.CTR_REVIEW_APP_CLIENT_ID).toBe(priorClient);
    expect(process.env.CTR_REVIEW_APP_PRIVATE_KEY_PATH).toBe(priorKey);
  });

  it('rejects extra configured origin/transport fields rather than enabling an override', async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchSpy);
    const configuration = {
      clientId: 'Iv1.review',
      privateKeyPath: '/private/key',
      origin: 'http://127.0.0.1',
    };
    await expect(
      captureConfiguredInstallationLifecycle(binding, configuration),
    ).rejects.toHaveProperty('reason', 'configuration');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects a pre-aborted capture before signing or network access', async () => {
    const controller = new AbortController();
    controller.abort();
    const transport = vi.fn<typeof fetch>();
    await expect(
      captureInstallationLifecycle(binding, { environment, transport }, controller.signal),
    ).rejects.toHaveProperty('reason', 'cancelled');
    expect(transport).not.toHaveBeenCalled();
  });

  it('bounds uncooperative transport cancellation and consumes late failures', async () => {
    const controller = new AbortController();
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    let rejectLate!: (error: Error) => void;
    const transport = vi.fn<typeof fetch>(() => {
      started();
      return new Promise<Response>((_resolve, reject) => {
        rejectLate = reject;
      });
    });
    const capture = captureInstallationLifecycle(
      binding,
      { environment, transport },
      controller.signal,
    );
    const rejected = expect(capture).rejects.toMatchObject({
      reason: 'cancelled',
      message: 'Installation acquisition failed: cancelled',
    });
    await ready;
    controller.abort();
    await rejected;
    rejectLate(new Error(`private ${credential}`));
    await Promise.resolve();
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('uses the fixed per-request deadline even for a transport ignoring abort', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const transport = vi.fn<typeof fetch>(() => {
      started();
      return new Promise<Response>(() => {});
    });
    const capture = captureInstallationLifecycle(binding, { environment, transport });
    const rejected = expect(capture).rejects.toHaveProperty('reason', 'timeout');
    await ready;
    await vi.advanceTimersByTimeAsync(8000);
    await rejected;
    expect(transport).toHaveBeenCalledTimes(1);
  });
});
