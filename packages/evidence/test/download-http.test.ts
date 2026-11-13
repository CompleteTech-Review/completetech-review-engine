import {
  Agent,
  createServer,
  request,
  type IncomingHttpHeaders,
  type RequestOptions,
} from 'node:http';
import { setImmediate } from 'node:timers/promises';
import type { EvidenceArtifactBinding } from '@ctr/db';
import { describe, expect, it, vi } from 'vitest';
import { createEvidenceDownloadHandler } from '../src/download-http.js';
import { EvidenceRuntimeError, type EvidenceRuntime } from '../src/runtime.js';

const origin = 'https://evidence.example.test';
const binding: EvidenceArtifactBinding = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  reviewRunId: '22222222-2222-4222-8222-222222222222',
  headSha: 'a'.repeat(40),
  artifactId: '33333333-3333-4333-8333-333333333333',
};

interface Reply {
  status: number | undefined;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

async function within<T>(operation: Promise<T>, description: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Owned fixture stalled: ${description}`)), 1000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function stub(download: EvidenceRuntime['download']): EvidenceRuntime {
  return {
    download,
    async ingest() {
      throw new Error('Unused handler-only runtime stub');
    },
    async issueDownload() {
      throw new Error('Unused handler-only runtime stub');
    },
    close() {},
  };
}

async function httpFixture(
  runtime: EvidenceRuntime,
  run: (
    base: RequestOptions,
    get: (options?: RequestOptions, body?: string) => Promise<Reply>,
  ) => Promise<void>,
  authorized = { ...binding },
): Promise<void> {
  const server = createServer(createEvidenceDownloadHandler(runtime, authorized, origin));
  const agent = new Agent({ keepAlive: false, maxSockets: 8 });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Owned handler fixture did not listen');
  const base: RequestOptions = {
    hostname: '127.0.0.1',
    port: address.port,
    path: '/evidence/download?cap=handler-unit-capability',
    agent,
    method: 'GET',
  };
  const get = (options: RequestOptions = {}, body?: string) =>
    new Promise<Reply>((resolve, reject) => {
      const outgoing = request({ ...base, ...options }, (incoming) => {
        const chunks: Buffer[] = [];
        incoming.on('data', (chunk: Uint8Array) => chunks.push(Buffer.from(chunk)));
        incoming.once('error', reject);
        incoming.once('end', () =>
          resolve({
            status: incoming.statusCode,
            headers: incoming.headers,
            body: Buffer.concat(chunks),
          }),
        );
      });
      outgoing.once('error', reject);
      outgoing.setTimeout(4000, () => outgoing.destroy(new Error('Owned HTTP request timed out')));
      outgoing.end(body);
    });
  try {
    await run(base, get);
  } finally {
    agent.destroy();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

function expectPrivacyHeaders(reply: Reply): void {
  expect(reply.headers['cache-control']).toBe('no-store');
  expect(reply.headers['referrer-policy']).toBe('no-referrer');
  expect(reply.headers.connection).toBe('close');
}

describe('fixed-profile evidence download handler over real loopback HTTP', () => {
  it('uses the trusted origin and frozen authorized binding, ignoring caller Host and tenant claims', async () => {
    const authorized = { ...binding };
    const download = vi.fn<EvidenceRuntime['download']>().mockResolvedValue(Buffer.from('{}'));
    await httpFixture(
      stub(download),
      async (_base, get) => {
        authorized.tenantId = '44444444-4444-4444-8444-444444444444';
        const path = '/evidence/download?cap=unit&tenantId=forged';
        const reply = await get({
          path,
          headers: { Host: 'attacker.example', 'X-Forwarded-Host': 'other.example' },
        });
        expect(reply.status).toBe(200);
        expect(download).toHaveBeenCalledTimes(1);
        expect(download.mock.calls[0]![0]).toBe(`${origin}${path}`);
        expect(download.mock.calls[0]![1]).toEqual(binding);
        expect(download.mock.calls[0]![2]).toBeInstanceOf(AbortSignal);
        expectPrivacyHeaders(reply);
      },
      authorized,
    );
  });

  it('delivers the complete plaintext response from a copy before wiping the temporary buffer', async () => {
    const plaintext = Buffer.alloc(4 * 1024 * 1024, 97);
    plaintext.write('{"handlerUnit":"');
    plaintext.write('"}', plaintext.byteLength - 2);
    const expected = Buffer.from(plaintext);
    await httpFixture(
      stub(async () => plaintext),
      async (_base, get) => {
        const reply = await get();
        expect(reply.status).toBe(200);
        expect(reply.body).toEqual(expected);
        expect(plaintext.every((byte) => byte === 0)).toBe(true);
        expect(reply.headers['content-type']).toBe('application/json');
        expect(reply.headers['content-disposition']).toBe('attachment; filename="evidence.json"');
        expectPrivacyHeaders(reply);
      },
    );
  });

  it.each(['POST', 'PUT', 'DELETE', 'HEAD'])(
    'rejects %s before invoking the runtime',
    async (method) => {
      const download = vi.fn<EvidenceRuntime['download']>();
      await httpFixture(stub(download), async (_base, get) => {
        const reply = await get({ method });
        expect(reply.status).toBe(405);
        expect(reply.body.byteLength).toBe(0);
        expect(download).not.toHaveBeenCalled();
        expectPrivacyHeaders(reply);
      });
    },
  );

  it.each([{ 'content-length': '1' }, { 'transfer-encoding': 'chunked' }])(
    'rejects GET with a body framing header %j',
    async (headers) => {
      const download = vi.fn<EvidenceRuntime['download']>();
      await httpFixture(stub(download), async (_base, get) => {
        const reply = await get({ headers }, 'x');
        expect(reply.status).toBe(405);
        expect(reply.body.byteLength).toBe(0);
        expect(download).not.toHaveBeenCalled();
        expectPrivacyHeaders(reply);
      });
    },
  );

  it('accepts explicit zero-length GET framing', async () => {
    const download = vi.fn<EvidenceRuntime['download']>().mockResolvedValue(Buffer.from('{}'));
    await httpFixture(stub(download), async (_base, get) => {
      const reply = await get({ headers: { 'content-length': '0' } });
      expect(reply.status).toBe(200);
      expect(download).toHaveBeenCalledTimes(1);
    });
  });

  it('allows four active downloads, rejects the fifth, and releases slots after completion', async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let fourStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      fourStarted = resolve;
    });
    let activeCalls = 0;
    const outputs: Buffer[] = [];
    const download = vi.fn<EvidenceRuntime['download']>(async () => {
      if (++activeCalls === 4) fourStarted();
      await blocked;
      const output = Buffer.from('{"handlerUnit":true}');
      outputs.push(output);
      return output;
    });
    await httpFixture(stub(download), async (_base, get) => {
      const pending = Array.from({ length: 4 }, () => get());
      try {
        await within(started, 'four active downloads');
        const fifth = await get();
        expect(fifth.status).toBe(429);
        expect(fifth.body.byteLength).toBe(0);
        expectPrivacyHeaders(fifth);
        expect(download).toHaveBeenCalledTimes(4);
        release();
        const completed = await Promise.all(pending);
        expect(completed.map((reply) => reply.status)).toEqual([200, 200, 200, 200]);
        expect(outputs.every((output) => output.every((byte) => byte === 0))).toBe(true);
        expect((await get()).status).toBe(200);
        expect(download).toHaveBeenCalledTimes(5);
      } finally {
        release();
        await Promise.allSettled(pending);
      }
    });
  });

  it('aborts on actual client socket disconnect before a blocked download is released', async () => {
    let started!: (signal: AbortSignal) => void;
    const entered = new Promise<AbortSignal>((resolve) => {
      started = resolve;
    });
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const plaintext = Buffer.from('{"handlerUnit":"not delivered"}');
    let returned!: () => void;
    const downloadReturned = new Promise<void>((resolve) => {
      returned = resolve;
    });
    let abortedBeforeRelease = false;
    let didStart = false;
    const download = vi.fn<EvidenceRuntime['download']>(async (_url, _binding, signal) => {
      if (!signal) throw new Error('Expected handler cancellation signal');
      didStart = true;
      started(signal);
      await blocked;
      abortedBeforeRelease = signal.aborted;
      returned();
      return plaintext;
    });
    await httpFixture(stub(download), async (base) => {
      let responseReceived = false;
      const outgoing = request(base);
      outgoing.on('response', () => {
        responseReceived = true;
      });
      const closed = new Promise<void>((resolve) => outgoing.once('close', resolve));
      outgoing.on('error', () => {});
      outgoing.end();
      try {
        const signal = await within(entered, 'download start');
        expect(signal.aborted).toBe(false);
        const cancelled = new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        );
        outgoing.destroy();
        await within(cancelled, 'disconnect cancellation');
        expect(signal.aborted).toBe(true);
        expect(responseReceived).toBe(false);
        release();
        await within(downloadReturned, 'cancelled download return');
        await setImmediate();
        await closed;
        expect(abortedBeforeRelease).toBe(true);
        expect(responseReceived).toBe(false);
        expect(plaintext.every((byte) => byte === 0)).toBe(true);
      } finally {
        outgoing.destroy();
        release();
        if (didStart) await within(downloadReturned, 'download cleanup');
        await closed;
      }
    });
  });

  it.each([
    [new EvidenceRuntimeError('denied'), 403],
    [new EvidenceRuntimeError('invalid'), 503],
    [new EvidenceRuntimeError('conflict'), 503],
    [new EvidenceRuntimeError('unavailable'), 503],
    [new EvidenceRuntimeError('cancelled'), 503],
    [new Error('TOP_SECRET raw backend failure'), 503],
    [{ reason: 'denied', message: 'TOP_SECRET spoofed error' }, 503],
  ] as const)('maps error %# to a fixed empty response', async (error, status) => {
    const download = vi.fn<EvidenceRuntime['download']>().mockRejectedValue(error);
    await httpFixture(stub(download), async (_base, get) => {
      const reply = await get();
      expect(reply.status).toBe(status);
      expect(reply.body.byteLength).toBe(0);
      expect(JSON.stringify(reply.headers)).not.toContain('TOP_SECRET');
      expectPrivacyHeaders(reply);
    });
  });
});
