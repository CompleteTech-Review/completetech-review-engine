import Fastify from 'fastify';
import { request as httpRequest } from 'node:http';
import { parseConfig } from '@ctr/config';
import { buildApp } from '../src/app.js';
import { generateKeyPair, exportJWK, SignJWT, type JWTPayload } from 'jose';
import {
  createEvidenceRuntime,
  EvidenceRuntimeError,
  type EvidenceRuntimeOptions,
} from '@ctr/evidence';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ACTIONS_ISSUER,
  EVIDENCE_AUDIENCE,
  registerEvidenceUploads,
  type EvidenceUploadAdmission,
} from '../src/evidence-upload.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const reviewRunId = '22222222-2222-4222-8222-222222222222';
const artifactId = '33333333-3333-4333-8333-333333333333';
const headSha = 'a'.repeat(40);
const provenance = { toolName: 'scanner', toolVersion: '1', tier: 0 as const };
const expiresAt = new Date(Date.now() + 3600000).toISOString();
const sarif = Buffer.from(
  JSON.stringify({
    version: '2.1.0',
    runs: [{ tool: { driver: { name: 'scanner', version: '1' } }, results: [] }],
  }),
).toString('base64');
const body = { reviewRunId, artifactId, sarif };
let pair: Awaited<ReturnType<typeof generateKeyPair>>;
let jwks: string;
beforeAll(async () => {
  pair = await generateKeyPair('RS256');
  jwks = JSON.stringify({
    keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'fixture', alg: 'RS256', use: 'sig' }],
  });
});
async function token(changes: JWTPayload = {}, header = { alg: 'RS256', kid: 'fixture' }) {
  return new SignJWT({
    repository: 'org/repo',
    repository_id: '123',
    repository_owner_id: '42',
    workflow_ref: 'org/repo/.github/workflows/ci.yml@refs/heads/main',
    workflow_sha: 'b'.repeat(40),
    event_name: 'push',
    sha: headSha,
    run_id: '7',
    run_attempt: '1',
    ...changes,
  })
    .setProtectedHeader(header)
    .setIssuer(ACTIONS_ISSUER)
    .setAudience(EVIDENCE_AUDIENCE)
    .setSubject('fixture')
    .setIssuedAt()
    .setExpirationTime('5m')
    .setJti('fixture-jti')
    .sign(pair.privateKey);
}
function fixture() {
  const consumed = new Set<string>();
  const authorizeAndConsume = vi.fn<EvidenceUploadAdmission['authorizeAndConsume']>(
    async (input) => {
      if (
        input.repository !== 'org/repo' ||
        input.repositoryId !== '123' ||
        input.repositoryOwnerId !== '42' ||
        input.workflowSha !== 'b'.repeat(40) ||
        input.workflowRef !== 'org/repo/.github/workflows/ci.yml@refs/heads/main' ||
        input.sha !== headSha ||
        input.runId !== '7' ||
        input.reviewRunId !== reviewRunId
      )
        return { status: 'denied' };
      if (consumed.has(input.tokenId)) return { status: 'replay' };
      consumed.add(input.tokenId);
      return {
        status: 'accepted',
        tenantId,
        installationId: '44444444-4444-4444-8444-444444444444',
        headSha,
        expiresAt,
        provenance,
      };
    },
  );
  const rows = new Map<
    string,
    Awaited<ReturnType<EvidenceRuntimeOptions['metadata']['reserve']>>
  >();
  const objects = new Map<string, Uint8Array>();
  const runtime = createEvidenceRuntime({
    metadata: {
      reserve: async (reservation) => {
        const row = { ...reservation, status: 'pending' as const, cipherDigest: null };
        rows.set(reservation.artifactId, row);
        return row;
      },
      find: async (binding) => rows.get(binding.artifactId),
      finalize: async (binding, cipherDigest) => {
        const row = rows.get(binding.artifactId)!;
        const ready = { ...row, status: 'ready' as const, cipherDigest };
        rows.set(binding.artifactId, ready);
        return ready;
      },
    },
    objects: {
      putIfAbsent: async (key, bytes) => {
        objects.set(key, bytes);
        return 'created';
      },
      read: async (key) => objects.get(key),
    },
    keys: {
      generate: async () => ({
        plaintext: Buffer.alloc(32, 1),
        wrapped: Buffer.from('wrapped'),
        keyId: 'test',
      }),
      unwrap: async () => Buffer.alloc(32, 1),
    },
    capabilityKey: Buffer.alloc(32, 2),
    downloadOrigin: 'https://example.test',
  });
  const app = Fastify();
  const fetcher = vi.fn(async () => new Response(jwks, { status: 200 })) as unknown as typeof fetch;
  registerEvidenceUploads(app, { admission: { authorizeAndConsume }, runtime, fetch: fetcher });
  return { app, authorizeAndConsume, rows, objects, fetcher, runtime };
}
async function post(
  app: ReturnType<typeof Fastify>,
  authorization: string | undefined,
  payload: unknown = body,
) {
  return app.inject({
    method: 'POST',
    url: '/evidence/uploads',
    headers: authorization ? { authorization } : {},
    payload,
  });
}

describe('Actions evidence uploads', () => {
  it('verifies a local signed token, admits trusted bindings into the real runtime and rejects replay', async () => {
    const f = fixture();
    const bearer = `Bearer ${await token()}`;
    expect((await post(f.app, bearer)).statusCode).toBe(201);
    expect(f.rows.get(artifactId)).toMatchObject({
      tenantId,
      reviewRunId,
      headSha,
      status: 'ready',
    });
    expect(f.objects.size).toBe(1);
    expect((await post(f.app, bearer)).statusCode).toBe(403);
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    await f.app.close();
  });
  it('is disabled without server composition', async () => {
    const app = Fastify();
    registerEvidenceUploads(app);
    expect((await post(app, undefined)).statusCode).toBe(503);
    await app.close();
  });
  it('rejects absent, invalid and tampered signatures', async () => {
    const f = fixture();
    expect((await post(f.app, undefined)).statusCode).toBe(401);
    expect((await post(f.app, 'Bearer abc.def.ghi')).statusCode).toBe(401);
    const good = await token();
    expect((await post(f.app, `Bearer ${good.slice(0, -8)}xxxxxxxx`)).statusCode).toBe(401);
    expect(f.authorizeAndConsume).not.toHaveBeenCalled();
    expect(f.rows.size).toBe(0);
    expect(f.objects.size).toBe(0);
    await f.app.close();
  });
  it.each([
    ['denied', 403],
    ['replay', 403],
    ['rate_limited', 429],
  ] as const)('does not ingest evidence when admission returns %s', async (status, code) => {
    const f = fixture();
    const ingest = vi.spyOn(f.runtime, 'ingest');
    f.authorizeAndConsume.mockResolvedValueOnce({ status });
    try {
      expect((await post(f.app, `Bearer ${await token()}`)).statusCode).toBe(code);
      expect(f.authorizeAndConsume).toHaveBeenCalledOnce();
      expect(ingest).not.toHaveBeenCalled();
      expect(f.rows.size).toBe(0);
      expect(f.objects.size).toBe(0);
    } finally {
      await f.app.close();
    }
  });
  it.each([
    ['repository', { repository: 'other/repo' }],
    ['repository id', { repository_id: '124' }],
    ['owner id', { repository_owner_id: '43' }],
    ['workflow', { workflow_sha: 'c'.repeat(40) }],
    ['head', { sha: 'd'.repeat(40) }],
    ['merge event', { event_name: 'pull_request' }],
    ['run', { run_id: '8' }],
  ])('rejects mismatched %s', async (_name, changes) => {
    const f = fixture();
    const ingest = vi.spyOn(f.runtime, 'ingest');
    try {
      expect((await post(f.app, `Bearer ${await token(changes)}`)).statusCode).toBe(403);
      expect(ingest).not.toHaveBeenCalled();
      expect(f.rows.size).toBe(0);
      expect(f.objects.size).toBe(0);
      // The rejected token's ID must remain usable by an otherwise valid token.
      expect((await post(f.app, `Bearer ${await token()}`)).statusCode).toBe(201);
      expect(f.rows.get(artifactId)).toMatchObject({ tenantId, reviewRunId, headSha });
    } finally {
      await f.app.close();
    }
  });
  it('rejects malformed, oversized and extra fields', async () => {
    const f = fixture();
    const bearer = `Bearer ${await token()}`;
    expect((await post(f.app, bearer, { ...body, sarif: 'x' })).statusCode).toBe(400);
    expect((await post(f.app, bearer, { ...body, tenantId })).statusCode).toBe(400);
    expect((await post(f.app, bearer, { ...body, sarif: 'A'.repeat(1_400_000) })).statusCode).toBe(
      413,
    );
    expect(f.authorizeAndConsume).not.toHaveBeenCalled();
    await f.app.close();
  });
  it.each(['junit', 'coverage', 'json'])(
    'rejects a %s report upload before admission',
    async (format) => {
      const f = fixture();
      try {
        const response = await post(f.app, `Bearer ${await token()}`, {
          reviewRunId,
          artifactId,
          report: { kind: format, bytes: Buffer.from('report').toString('base64') },
        });
        expect(response.statusCode).toBe(400);
        expect(f.authorizeAndConsume).not.toHaveBeenCalled();
        expect(f.rows.size).toBe(0);
        expect(f.objects.size).toBe(0);
      } finally {
        await f.app.close();
      }
    },
  );
  it('authenticates before invoking a body parser and releases slots after parser errors', async () => {
    const f = fixture();
    const parser = vi.fn((_request, _payload, done) => done(new Error('invalid')));
    f.app.addContentTypeParser('application/test-upload', parser);
    const unauthorized = await f.app.inject({
      method: 'POST',
      url: '/evidence/uploads',
      headers: { 'content-type': 'application/test-upload' },
      payload: 'private body',
    });
    expect(unauthorized.statusCode).toBe(401);
    expect(parser).not.toHaveBeenCalled();
    const bearer = `Bearer ${await token()}`;
    for (let i = 0; i < 40; i++) {
      const response = await f.app.inject({
        method: 'POST',
        url: '/evidence/uploads',
        headers: { 'content-type': 'application/test-upload', authorization: bearer },
        payload: 'x',
      });
      expect(response.statusCode).toBe(400);
    }
    expect((await post(f.app, bearer)).statusCode).toBe(201);
    await f.app.close();
  });
  it('bounds streamed bodies and releases slots on abort or an absolute deadline', async () => {
    const f = fixture();
    let parsing = 0;
    let notify: (() => void) | undefined;
    let aborted: (() => void) | undefined;
    f.app.addHook('onRequest', (request, _reply, done) => {
      request.raw.once('aborted', () => aborted?.());
      done();
    });
    f.app.addHook('preParsing', (_request, _reply, payload, done) => {
      parsing++;
      notify?.();
      done(null, payload);
    });
    await f.app.listen({ port: 0, host: '127.0.0.1' });
    const address = f.app.server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test address');
    const bearer = `Bearer ${await token()}`;
    const timeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const streams: ReturnType<typeof httpRequest>[] = [];
    const open = () => {
      const req = httpRequest({
        host: '127.0.0.1',
        port: address.port,
        path: '/evidence/uploads',
        method: 'POST',
        headers: {
          authorization: bearer,
          'content-type': 'application/json',
          'content-length': '100',
        },
      });
      req.on('error', () => {});
      streams.push(req);
      req.write('{');
      return req;
    };
    const waitForParsing = async (count: number) => {
      while (parsing < count)
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
      notify = undefined;
    };
    try {
      // Establish the two stream-to-deadline identities before filling the
      // remaining slots. Concurrent signature checks may finish out of order.
      open();
      await waitForParsing(1);
      open();
      await waitForParsing(2);
      for (let i = 2; i < 32; i++) open();
      await waitForParsing(32);
      const overflow = open();
      const response = await new Promise<number | undefined>((resolve) =>
        overflow.once('response', (res) => {
          res.resume();
          resolve(res.statusCode);
        }),
      );
      expect(response).toBe(503);
      const observedAbort = new Promise<void>((resolve) => {
        aborted = resolve;
      });
      streams[0]!.destroy();
      await observedAbort;
      open();
      await waitForParsing(33);
      // Simulate occasional body progress, then fire the original deadline.
      // A trickle must not extend the deadline or reach admission.
      streams[1]!.write(' ');
      const deadlines = timeoutSpy.mock.calls.filter(([, delay]) => delay === 15_000);
      expect(deadlines).toHaveLength(33);
      const timedOut = new Promise<void>((resolve) => {
        aborted = resolve;
      });
      deadlines[1]![0]();
      await timedOut;
      open();
      await waitForParsing(34);
      expect(f.authorizeAndConsume).not.toHaveBeenCalled();
    } finally {
      timeoutSpy.mockRestore();
      for (const stream of streams) stream.destroy();
      await f.app.close();
    }
  });
  it('times out admission without releasing slots for work that ignores cancellation', async () => {
    const f = fixture();
    const app = Fastify();
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const pending: Array<{
      resolve: (value: Awaited<ReturnType<EvidenceUploadAdmission['authorizeAndConsume']>>) => void;
      signal: AbortSignal;
      fire: () => void;
    }> = [];
    let notify: (() => void) | undefined;
    const accepted = {
      status: 'accepted' as const,
      tenantId,
      installationId: '44444444-4444-4444-8444-444444444444',
      headSha,
      expiresAt,
      provenance,
    };
    const ingest = vi.spyOn(f.runtime, 'ingest');
    registerEvidenceUploads(app, {
      admission: {
        authorizeAndConsume: (_input, signal) =>
          new Promise((resolve) => {
            const deadlines = timer.mock.calls.filter(([, delay]) => delay === 15_000);
            pending.push({
              resolve,
              signal: signal!,
              fire: deadlines[deadlines.length - 1]![0] as () => void,
            });
            notify?.();
          }),
      },
      runtime: f.runtime,
      fetch: f.fetcher,
    });
    const bearer = `Bearer ${await token()}`;
    const requests: Array<ReturnType<typeof post>> = [];
    try {
      for (let i = 0; i < 32; i++) {
        requests.push(post(app, bearer));
        while (pending.length <= i)
          await new Promise<void>((resolve) => {
            notify = resolve;
          });
        notify = undefined;
        if (i === 0) {
          pending[0]!.fire();
          expect((await requests[0]!).statusCode).toBe(503);
          expect(pending[0]!.signal.aborted).toBe(true);
        }
      }
      expect((await post(app, bearer)).statusCode).toBe(503);
      pending[0]!.resolve(accepted);
      await vi.waitFor(() => expect(ingest).not.toHaveBeenCalled());
      // The cancelled admission cannot begin a late ingest. Its slot is freed
      // only when that admission settles, so a fresh request can enter now.
      requests.push(post(app, bearer));
      while (pending.length < 33)
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
      for (const item of pending.slice(1)) item.resolve(accepted);
      const responses = await Promise.all(requests.slice(1));
      expect(responses.every((response) => response.statusCode === 201)).toBe(true);
      expect(ingest).toHaveBeenCalledTimes(32);
    } finally {
      for (const item of pending) item.resolve(accepted);
      timer.mockRestore();
      await app.close();
      await f.app.close();
    }
  });
  it('times out ingestion and suppresses a late successful result', async () => {
    const f = fixture();
    const timer = vi.spyOn(globalThis, 'setTimeout');
    let resume: (() => void) | undefined;
    let signal: AbortSignal | undefined;
    let started: (() => void) | undefined;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    vi.spyOn(f.runtime, 'ingest').mockImplementation(async (_input, incoming) => {
      signal = incoming;
      started!();
      await new Promise<void>((resolve) => {
        resume = resolve;
      });
      return undefined as never;
    });
    try {
      const request = post(f.app, `Bearer ${await token()}`);
      await startedPromise;
      const deadlines = timer.mock.calls.filter(([, delay]) => delay === 15_000);
      (deadlines[deadlines.length - 1]![0] as () => void)();
      expect((await request).statusCode).toBe(503);
      expect(signal?.aborted).toBe(true);
      resume!();
    } finally {
      resume?.();
      timer.mockRestore();
      await f.app.close();
    }
  });
  it('propagates disconnect cancellation to a running ingestion', async () => {
    const f = fixture();
    const app = Fastify();
    let started: ((signal: AbortSignal) => void) | undefined;
    const startedPromise = new Promise<AbortSignal>((resolve) => {
      started = resolve;
    });
    const ingest = vi.spyOn(f.runtime, 'ingest').mockImplementation(async (_input, signal) => {
      started!(signal!);
      await new Promise<void>((resolve) =>
        signal!.addEventListener('abort', () => resolve(), { once: true }),
      );
      throw new EvidenceRuntimeError('cancelled');
    });
    registerEvidenceUploads(app, {
      admission: { authorizeAndConsume: f.authorizeAndConsume },
      runtime: f.runtime,
      fetch: f.fetcher,
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test address');
    const req = httpRequest({
      host: '127.0.0.1',
      port: address.port,
      path: '/evidence/uploads',
      method: 'POST',
      headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json' },
    });
    req.on('error', () => {});
    try {
      req.end(JSON.stringify(body));
      const signal = await startedPromise;
      const cancelled = new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
      req.destroy();
      await cancelled;
      expect(signal.aborted).toBe(true);
      expect(ingest).toHaveBeenCalledTimes(1);
    } finally {
      req.destroy();
      await app.close();
      await f.app.close();
    }
  });
  it('rejects a token that expires during body parsing before admission', async () => {
    const f = fixture();
    const bearer = `Bearer ${await token()}`;
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now');
    f.app.addContentTypeParser(
      'application/test-upload',
      { parseAs: 'string' },
      (_req, _body, done) => {
        clock.mockReturnValue(now + 301_000);
        done(null, body);
      },
    );
    try {
      const response = await f.app.inject({
        method: 'POST',
        url: '/evidence/uploads',
        headers: { authorization: bearer, 'content-type': 'application/test-upload' },
        payload: 'x',
      });
      expect(response.statusCode).toBe(401);
      expect(f.authorizeAndConsume).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
      await f.app.close();
    }
  });
  it('does not follow JWKS redirects', async () => {
    const f = fixture();
    await f.app.close();
    const app = Fastify();
    const fetcher = vi.fn(
      async () =>
        new Response(null, { status: 302, headers: { location: 'https://example.test' } }),
    ) as unknown as typeof fetch;
    registerEvidenceUploads(app, {
      admission: { authorizeAndConsume: f.authorizeAndConsume },
      runtime: f.runtime,
      fetch: fetcher,
    });
    expect((await post(app, `Bearer ${await token()}`)).statusCode).toBe(503);
    expect(fetcher).toHaveBeenCalledOnce();
    await app.close();
  });
  it('rejects wrong issuer, audience, expiration and missing token ID', async () => {
    const f = fixture();
    const sign = (issuer: string, audience: string, expiration: string, includeJti: boolean) => {
      let jwt = new SignJWT({
        repository: 'org/repo',
        repository_id: '123',
        repository_owner_id: '42',
        workflow_ref: 'org/repo/.github/workflows/ci.yml@refs/heads/main',
        workflow_sha: 'b'.repeat(40),
        event_name: 'push',
        sha: headSha,
        run_id: '7',
        run_attempt: '1',
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
        .setIssuer(issuer)
        .setAudience(audience)
        .setSubject('fixture')
        .setIssuedAt()
        .setExpirationTime(expiration);
      if (includeJti) jwt = jwt.setJti('another-jti');
      return jwt.sign(pair.privateKey);
    };
    for (const args of [
      ['https://wrong.example', EVIDENCE_AUDIENCE, '5m', true],
      [ACTIONS_ISSUER, 'https://wrong.example', '5m', true],
      [ACTIONS_ISSUER, EVIDENCE_AUDIENCE, '-1s', true],
      [ACTIONS_ISSUER, EVIDENCE_AUDIENCE, '5m', false],
    ] as const)
      expect(
        (await post(f.app, `Bearer ${await sign(args[0], args[1], args[2], args[3])}`)).statusCode,
      ).toBe(401);
    expect(f.authorizeAndConsume).not.toHaveBeenCalled();
    await f.app.close();
  });
  it('charges admission before a failed ingest and reports rate limiting', async () => {
    const f = fixture();
    const bearer = `Bearer ${await token()}`;
    expect(
      (
        await post(f.app, bearer, {
          ...body,
          sarif: Buffer.from('invalid SARIF').toString('base64'),
        })
      ).statusCode,
    ).toBe(400);
    expect((await post(f.app, bearer)).statusCode).toBe(403);
    await f.app.close();
    const app = Fastify();
    registerEvidenceUploads(app, {
      admission: { authorizeAndConsume: async () => ({ status: 'rate_limited' }) },
      runtime: f.runtime,
      fetch: f.fetcher,
    });
    expect((await post(app, bearer)).statusCode).toBe(429);
    await app.close();
  });
  it('rejects an oversized key set before admission', async () => {
    const f = fixture();
    await f.app.close();
    const app = Fastify();
    const fetcher = vi.fn(
      async () => new Response('x'.repeat(65537), { status: 200 }),
    ) as unknown as typeof fetch;
    registerEvidenceUploads(app, {
      admission: { authorizeAndConsume: f.authorizeAndConsume },
      runtime: f.runtime,
      fetch: fetcher,
    });
    expect((await post(app, `Bearer ${await token()}`)).statusCode).toBe(503);
    expect(f.authorizeAndConsume).not.toHaveBeenCalled();
    await app.close();
  });
  it('accepts through the composed API and does not expose rejected request contents', async () => {
    const f = fixture();
    await f.app.close();
    let logs = '';
    const app = buildApp({
      config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'info' }),
      evidenceUploads: {
        admission: { authorizeAndConsume: f.authorizeAndConsume },
        runtime: f.runtime,
        fetch: f.fetcher,
      },
      logStream: {
        write: (chunk) => {
          logs += chunk;
        },
      },
    });
    const bearer = `Bearer ${await token()}`;
    expect((await post(app, bearer)).statusCode).toBe(201);
    const sensitive = 'synthetic-report-secret';
    const rejected = await post(app, 'Bearer synthetic-token-secret', {
      ...body,
      sarif: sensitive,
    });
    expect(rejected.statusCode).toBe(401);
    expect(rejected.body).not.toContain(sensitive);
    expect(rejected.body).not.toContain('synthetic-token-secret');
    const malformed = await app.inject({
      method: 'POST',
      url: '/evidence/uploads',
      headers: { 'content-type': 'application/json', authorization: bearer },
      payload: '{"secret":"synthetic-json-secret',
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.body).not.toContain('synthetic-json-secret');
    await app.close();
    expect(logs).not.toContain(bearer);
    expect(logs).not.toContain('synthetic-token-secret');
    expect(logs).not.toContain(sensitive);
    expect(logs).not.toContain('synthetic-json-secret');
  });
  it.each([
    ['malformed JSON', () => Promise.resolve(new Response('not-json', { status: 200 }))],
    ['malformed key set', () => Promise.resolve(new Response('{"keys":42}', { status: 200 }))],
    ['network failure', () => Promise.reject(new Error('private network detail'))],
  ])('reports unavailable for %s without disclosing details', async (_name, fetcher) => {
    const f = fixture();
    await f.app.close();
    const app = Fastify();
    registerEvidenceUploads(app, {
      admission: { authorizeAndConsume: f.authorizeAndConsume },
      runtime: f.runtime,
      fetch: fetcher as typeof fetch,
    });
    const response = await post(app, `Bearer ${await token()}`);
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: 'unavailable' });
    expect(f.authorizeAndConsume).not.toHaveBeenCalled();
    await app.close();
  });
  it('classifies an unmatched signing key as an unauthorized token', async () => {
    const f = fixture();
    expect(
      (await post(f.app, `Bearer ${await token({}, { alg: 'RS256', kid: 'unknown' })}`)).statusCode,
    ).toBe(401);
    expect(f.authorizeAndConsume).not.toHaveBeenCalled();
    await f.app.close();
  });
  it.each([
    ['invalid', 400, 'invalid'],
    ['conflict', 409, 'conflict'],
    ['unavailable', 503, 'unavailable'],
  ] as const)('returns fixed status for runtime %s', async (reason, status, message) => {
    const f = fixture();
    vi.spyOn(f.runtime, 'ingest').mockRejectedValue(new EvidenceRuntimeError(reason));
    const response = await post(f.app, `Bearer ${await token()}`);
    expect(response.statusCode).toBe(status);
    expect(response.json()).toEqual({ error: message });
    await f.app.close();
  });
  it.each([-1, 0, 1])(
    'caps retention at 30 days and never exceeds the approved expiry (%s ms)',
    async (offset) => {
      // JOSE uses new Date() and the upload handler uses Date.now(). Keep
      // both on the same side of the second boundary without pausing I/O.
      const now = Date.UTC(2026, 0, 1, 0, 0, 0, 999);
      let f: ReturnType<typeof fixture> | undefined;
      vi.useFakeTimers({ now, toFake: ['Date'] });
      try {
        // The evidence runtime captures Date.now when constructed.
        f = fixture();
        const approvedExpiry = new Date(now + 30 * 86_400_000 + offset).toISOString();
        f.authorizeAndConsume.mockResolvedValueOnce({
          status: 'accepted',
          tenantId,
          installationId: '44444444-4444-4444-8444-444444444444',
          headSha,
          expiresAt: approvedExpiry,
          provenance,
        });
        expect((await post(f.app, `Bearer ${await token()}`)).statusCode).toBe(201);
        expect(f.rows.get(artifactId)?.expiresAt).toBe(
          new Date(now + 30 * 86_400_000 + Math.min(offset, 0)).toISOString(),
        );
      } finally {
        vi.useRealTimers();
        await f?.app.close();
      }
    },
  );
  it.each(['invalid', '2000-01-01T00:00:00.000Z'])(
    'fails closed on invalid or expired approval expiry %s',
    async (approvedExpiry) => {
      const f = fixture();
      f.authorizeAndConsume.mockResolvedValueOnce({
        status: 'accepted',
        tenantId,
        installationId: '44444444-4444-4444-8444-444444444444',
        headSha,
        expiresAt: approvedExpiry,
        provenance,
      });
      const response = await post(f.app, `Bearer ${await token()}`);
      expect(response.statusCode).toBe(503);
      expect(f.objects.size).toBe(0);
      await f.app.close();
    },
  );
});
