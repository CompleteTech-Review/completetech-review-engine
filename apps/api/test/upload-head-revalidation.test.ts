import Fastify from 'fastify';
import { request as httpRequest } from 'node:http';
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { createEvidenceRuntime, type EvidenceRuntimeOptions } from '@ctr/evidence';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ACTIONS_ISSUER,
  EVIDENCE_AUDIENCE,
  registerEvidenceUploads,
  type EvidenceUploadAdmission,
  type EvidenceUploadBindingSnapshot,
  type EvidenceUploadFreshnessReader,
} from '../src/evidence-upload.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const otherTenantId = '99999999-9999-4999-8999-999999999999';
const installationId = '44444444-4444-4444-8444-444444444444';
const otherInstallationId = '55555555-5555-4555-8555-555555555555';
const reviewRunId = '22222222-2222-4222-8222-222222222222';
const otherReviewRunId = '66666666-6666-4666-8666-666666666666';
const artifactId = '33333333-3333-4333-8333-333333333333';
const repositoryId = '123';
const repositoryOwnerId = '42';
const headSha = 'a'.repeat(40);
const driftedHeadSha = 'd'.repeat(40);
const provenance = { toolName: 'scanner', toolVersion: '1', tier: 0 as const };
const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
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

function currentBinding(
  overrides: Partial<EvidenceUploadBindingSnapshot> = {},
): EvidenceUploadBindingSnapshot {
  return {
    tenantId,
    installationId,
    repositoryId,
    repositoryOwnerId,
    reviewRunId,
    headSha,
    ...overrides,
  };
}

async function token(changes: JWTPayload = {}) {
  return new SignJWT({
    repository: 'org/repo',
    repository_id: repositoryId,
    repository_owner_id: repositoryOwnerId,
    workflow_ref: 'org/repo/.github/workflows/ci.yml@refs/heads/main',
    workflow_sha: 'b'.repeat(40),
    event_name: 'push',
    sha: headSha,
    run_id: '7',
    run_attempt: '1',
    ...changes,
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
    .setIssuer(ACTIONS_ISSUER)
    .setAudience(EVIDENCE_AUDIENCE)
    .setSubject('fixture')
    .setIssuedAt()
    .setExpirationTime('5m')
    .setJti('fixture-jti')
    .sign(pair.privateKey);
}

function fixture(options?: { freshness?: EvidenceUploadFreshnessReader; withFreshness?: boolean }) {
  const consumed = new Set<string>();
  const authorizeAndConsume = vi.fn<EvidenceUploadAdmission['authorizeAndConsume']>(
    async (input) => {
      if (
        input.repository !== 'org/repo' ||
        input.repositoryId !== repositoryId ||
        input.repositoryOwnerId !== repositoryOwnerId ||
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
        installationId,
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
  let state: EvidenceUploadBindingSnapshot | null = currentBinding();
  const readCurrentBinding = vi.fn<EvidenceUploadFreshnessReader['readCurrentBinding']>(
    async () => state,
  );
  const freshness =
    options?.withFreshness === false ? undefined : (options?.freshness ?? { readCurrentBinding });
  const app = Fastify();
  const fetcher = vi.fn(async () => new Response(jwks, { status: 200 })) as unknown as typeof fetch;
  registerEvidenceUploads(app, {
    admission: { authorizeAndConsume },
    runtime,
    ...(freshness ? { freshness } : {}),
    fetch: fetcher,
  });
  return {
    app,
    authorizeAndConsume,
    consumed,
    readCurrentBinding,
    setState: (next: EvidenceUploadBindingSnapshot | null) => {
      state = next;
    },
    rows,
    objects,
    runtime,
    fetcher,
  };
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

describe('upload head revalidation', () => {
  it('preserves existing disabled default when no freshness reader is supplied', async () => {
    const f = fixture({ withFreshness: false });
    const bearer = `Bearer ${await token()}`;
    try {
      const response = await post(f.app, bearer);
      expect(response.statusCode).toBe(201);
      expect(response.json()).toEqual({ status: 'accepted' });
      expect(f.rows.get(artifactId)?.status).toBe('ready');
    } finally {
      await f.app.close();
    }
  });

  it('revalidates before and after ingestion and succeeds when both snapshots match', async () => {
    const f = fixture();
    const events: string[] = [];
    const origIngest = f.runtime.ingest.bind(f.runtime);
    const ingest = vi.spyOn(f.runtime, 'ingest');
    f.readCurrentBinding.mockImplementation(async () => {
      events.push('read');
      return currentBinding();
    });
    ingest.mockImplementation(async (input, signal) => {
      events.push('ingest');
      return origIngest(input, signal);
    });
    const bearer = `Bearer ${await token()}`;
    try {
      const response = await post(f.app, bearer);
      expect(response.statusCode).toBe(201);
      expect(response.json()).toEqual({ status: 'accepted' });
      expect(events).toEqual(['read', 'ingest', 'read']);
      expect(f.readCurrentBinding).toHaveBeenCalledTimes(2);
      expect(f.readCurrentBinding.mock.calls[0]?.[0]).toEqual({
        tenantId,
        installationId,
        repositoryId,
        repositoryOwnerId,
        reviewRunId,
      });
      expect(f.readCurrentBinding.mock.calls[0]?.[1]).toBeInstanceOf(AbortSignal);
      expect(f.readCurrentBinding.mock.calls[1]?.[1]).toBe(f.readCurrentBinding.mock.calls[0]?.[1]);
      expect(f.rows.get(artifactId)?.status).toBe('ready');
      expect(f.objects.size).toBe(1);
    } finally {
      await f.app.close();
    }
  });

  it.each([
    ['tenant', { tenantId: otherTenantId }],
    ['installation', { installationId: otherInstallationId }],
    ['repository id', { repositoryId: '999' }],
    ['repository owner id', { repositoryOwnerId: '888' }],
    ['review run', { reviewRunId: otherReviewRunId }],
    ['head sha', { headSha: driftedHeadSha }],
  ] as const)(
    'denies before ingestion when %s differs at the first check and leaves admission spent',
    async (_label, override) => {
      const f = fixture();
      const ingest = vi.spyOn(f.runtime, 'ingest');
      f.setState(currentBinding(override));
      const bearer = `Bearer ${await token()}`;
      try {
        const first = await post(f.app, bearer);
        expect(first.statusCode).toBe(403);
        expect(first.json()).toEqual({ error: 'denied' });
        expect(f.authorizeAndConsume).toHaveBeenCalledTimes(1);
        expect(f.readCurrentBinding).toHaveBeenCalledTimes(1);
        expect(ingest).not.toHaveBeenCalled();
        expect(f.rows.size).toBe(0);
        expect(f.objects.size).toBe(0);
        expect(f.consumed.has('fixture-jti')).toBe(true);

        // Even after state recovers, the consumed token remains spent.
        f.setState(currentBinding());
        const retry = await post(f.app, bearer);
        expect(retry.statusCode).toBe(403);
        expect(retry.json()).toEqual({ error: 'denied' });
        expect(f.readCurrentBinding).toHaveBeenCalledTimes(1);
        expect(ingest).not.toHaveBeenCalled();
      } finally {
        await f.app.close();
      }
    },
  );

  it('denies before ingestion when no current binding exists (revoked or missing)', async () => {
    const f = fixture();
    const ingest = vi.spyOn(f.runtime, 'ingest');
    f.setState(null);
    const bearer = `Bearer ${await token()}`;
    try {
      const response = await post(f.app, bearer);
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: 'denied' });
      expect(ingest).not.toHaveBeenCalled();
      expect(f.rows.size).toBe(0);
      expect(f.objects.size).toBe(0);
      expect(f.consumed.has('fixture-jti')).toBe(true);
    } finally {
      await f.app.close();
    }
  });

  it('returns unavailable before ingestion when reader throws and leaves admission spent', async () => {
    const f = fixture();
    const ingest = vi.spyOn(f.runtime, 'ingest');
    f.readCurrentBinding.mockRejectedValueOnce(new Error('private reader failure'));
    const bearer = `Bearer ${await token()}`;
    try {
      const first = await post(f.app, bearer);
      expect(first.statusCode).toBe(503);
      expect(first.json()).toEqual({ error: 'unavailable' });
      expect(ingest).not.toHaveBeenCalled();
      expect(f.rows.size).toBe(0);
      expect(f.objects.size).toBe(0);
      expect(f.consumed.has('fixture-jti')).toBe(true);

      const retry = await post(f.app, bearer);
      expect(retry.statusCode).toBe(403);
      expect(retry.json()).toEqual({ error: 'denied' });
      expect(ingest).not.toHaveBeenCalled();
    } finally {
      await f.app.close();
    }
  });

  it('returns unavailable before ingestion when reader returns a malformed snapshot', async () => {
    const f = fixture();
    const ingest = vi.spyOn(f.runtime, 'ingest');
    f.readCurrentBinding.mockResolvedValueOnce({
      ...currentBinding(),
      headSha: 'not-a-sha',
    });
    const bearer = `Bearer ${await token()}`;
    try {
      const response = await post(f.app, bearer);
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ error: 'unavailable' });
      expect(ingest).not.toHaveBeenCalled();
      expect(f.rows.size).toBe(0);
      expect(f.objects.size).toBe(0);
      expect(f.consumed.has('fixture-jti')).toBe(true);
    } finally {
      await f.app.close();
    }
  });

  it('prevents 201 when binding drifts during ingestion and leaves admission spent', async () => {
    const f = fixture();
    const origIngest = f.runtime.ingest.bind(f.runtime);
    vi.spyOn(f.runtime, 'ingest').mockImplementation(async (input, signal) => {
      const result = await origIngest(input, signal);
      f.setState(currentBinding({ headSha: driftedHeadSha }));
      return result;
    });
    const bearer = `Bearer ${await token()}`;
    try {
      const first = await post(f.app, bearer);
      expect(first.statusCode).toBe(403);
      expect(first.json()).toEqual({ error: 'denied' });
      expect(f.readCurrentBinding).toHaveBeenCalledTimes(2);
      expect(f.consumed.has('fixture-jti')).toBe(true);
      // Note: storage is not atomic with the second read, so the object written
      // during ingestion may remain retained in the store.
      expect(f.objects.size).toBe(1);

      f.setState(currentBinding());
      const retry = await post(f.app, bearer);
      expect(retry.statusCode).toBe(403);
      expect(retry.json()).toEqual({ error: 'denied' });
    } finally {
      await f.app.close();
    }
  });

  it('prevents 201 when post-ingestion freshness read is unavailable and leaves admission spent', async () => {
    const f = fixture();
    f.readCurrentBinding
      .mockResolvedValueOnce(currentBinding())
      .mockRejectedValueOnce(new Error('reader lost'));
    const bearer = `Bearer ${await token()}`;
    try {
      const first = await post(f.app, bearer);
      expect(first.statusCode).toBe(503);
      expect(first.json()).toEqual({ error: 'unavailable' });
      expect(f.readCurrentBinding).toHaveBeenCalledTimes(2);
      expect(f.consumed.has('fixture-jti')).toBe(true);

      const retry = await post(f.app, bearer);
      expect(retry.statusCode).toBe(403);
      expect(retry.json()).toEqual({ error: 'denied' });
    } finally {
      await f.app.close();
    }
  });

  it('propagates abort signal on timeout during pre-ingestion freshness read and suppresses late ingest', async () => {
    const f = fixture();
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const ingest = vi.spyOn(f.runtime, 'ingest');
    let resume: (() => void) | undefined;
    let observedSignal: AbortSignal | undefined;
    let started: (() => void) | undefined;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    f.readCurrentBinding.mockImplementationOnce(async (_binding, signal) => {
      observedSignal = signal;
      started!();
      await new Promise<void>((resolve) => {
        resume = resolve;
      });
      return currentBinding();
    });
    try {
      const req = post(f.app, `Bearer ${await token()}`);
      await startedPromise;
      const deadlines = timer.mock.calls.filter(([, delay]) => delay === 15_000);
      (deadlines[deadlines.length - 1]![0] as () => void)();
      const response = await req;
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ error: 'unavailable' });
      expect(observedSignal?.aborted).toBe(true);
      resume!();
      await new Promise((resolve) => setImmediate(resolve));
      expect(ingest).not.toHaveBeenCalled();
      expect(f.objects.size).toBe(0);
    } finally {
      resume?.();
      timer.mockRestore();
      await f.app.close();
    }
  });

  it('propagates disconnect cancellation to the freshness reader', async () => {
    const f = fixture();
    const ingest = vi.spyOn(f.runtime, 'ingest');
    let started: ((signal: AbortSignal) => void) | undefined;
    const startedPromise = new Promise<AbortSignal>((resolve) => {
      started = resolve;
    });
    f.readCurrentBinding.mockImplementationOnce(async (_binding, signal) => {
      started!(signal!);
      await new Promise<void>((resolve) =>
        signal!.addEventListener('abort', () => resolve(), { once: true }),
      );
      return currentBinding();
    });
    await f.app.listen({ port: 0, host: '127.0.0.1' });
    const address = f.app.server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test address');
    const req = httpRequest({
      host: '127.0.0.1',
      port: address.port,
      path: '/evidence/uploads',
      method: 'POST',
      headers: {
        authorization: `Bearer ${await token()}`,
        'content-type': 'application/json',
      },
    });
    req.on('error', () => {});
    try {
      req.end(JSON.stringify(body));
      const signal = await startedPromise;
      const aborted = new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
      req.destroy();
      await aborted;
      expect(signal.aborted).toBe(true);
      expect(ingest).not.toHaveBeenCalled();
    } finally {
      req.destroy();
      await f.app.close();
    }
  });
});
