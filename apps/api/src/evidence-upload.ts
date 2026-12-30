import { createRemoteJWKSet, customFetch, jwtVerify, errors } from 'jose';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  EvidenceRuntimeError,
  type EvidenceRuntime,
  type TrustedToolProvenance,
} from '@ctr/evidence';

export const ACTIONS_ISSUER = 'https://token.actions.githubusercontent.com';
export const EVIDENCE_AUDIENCE = 'https://completetech.review/evidence/uploads';
const JWKS_URL = `${ACTIONS_ISSUER}/.well-known/jwks`;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SHA = /^[a-f0-9]{40}$/;
const ID = /^[1-9][0-9]{0,19}$/;
const MAX_REPORT = 1024 * 1024;
const MAX_RETENTION_MS = 30 * 86_400_000;
const BODY_DEADLINE_MS = 15_000;
const OPERATION_DEADLINE_MS = 15_000;

class JwksUnavailable extends Error {}

/** Implemented by a shared transactional authority, not by the requesting workflow. */
export interface EvidenceUploadAdmission {
  authorizeAndConsume(
    input: {
      tokenId: string;
      expiresAt: number;
      repository: string;
      repositoryId: string;
      repositoryOwnerId: string;
      workflowRef: string;
      workflowSha: string;
      eventName: string;
      sha: string;
      runId: string;
      runAttempt: string;
      reviewRunId: string;
      artifactId: string;
    },
    signal?: AbortSignal,
  ): Promise<
    | {
        status: 'accepted';
        tenantId: string;
        installationId: string;
        headSha: string;
        expiresAt: string;
        provenance: TrustedToolProvenance;
      }
    | { status: 'denied' | 'rate_limited' | 'replay' }
  >;
}

/** Independent current binding snapshot for head and revocation revalidation. */
export interface EvidenceUploadBindingSnapshot {
  tenantId: string;
  installationId: string;
  repositoryId: string;
  repositoryOwnerId: string;
  reviewRunId: string;
  headSha: string;
}

/**
 * Trusted server-side reader that independently resolves the current binding
 * for a review run. Returning null or undefined indicates no active binding
 * (revoked, closed, or missing); throwing indicates unavailability.
 *
 * Reads before and after ingestion narrow the stale-head window but cannot
 * guarantee atomic storage or invalidate objects already retained.
 */
export interface EvidenceUploadFreshnessReader {
  readCurrentBinding(
    binding: {
      tenantId: string;
      installationId: string;
      repositoryId: string;
      repositoryOwnerId: string;
      reviewRunId: string;
    },
    signal?: AbortSignal,
  ): Promise<EvidenceUploadBindingSnapshot | null | undefined>;
}

/** Trusted server composition only. Omit the options entirely to leave ingress disabled. */
export interface EvidenceUploadOptions {
  admission: EvidenceUploadAdmission;
  runtime: Pick<EvidenceRuntime, 'ingest'>;
  /**
   * Optional trusted reader checked after admission (before ingestion) and
   * again after ingestion (before returning 201). Omit to preserve existing
   * disabled defaults.
   */
  freshness?: EvidenceUploadFreshnessReader;
  /** Network transport dependency; production must use the default fetch. */
  fetch?: typeof fetch;
}

function boundedJwks(fetcher: typeof fetch) {
  return createRemoteJWKSet(new URL(JWKS_URL), {
    timeoutDuration: 3000,
    cooldownDuration: 30000,
    cacheMaxAge: 600000,
    [customFetch]: async (url, options) => {
      if (url !== JWKS_URL) throw new Error('Invalid JWKS URL');
      const response = await fetcher(url, { ...options, redirect: 'manual' });
      if (response.status !== 200 || !response.body) throw new Error('JWKS unavailable');
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let length = 0;
      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          length += part.value.byteLength;
          if (length > 65536) throw new Error('JWKS too large');
          chunks.push(part.value);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
      return new Response(Buffer.concat(chunks), { status: 200 });
    },
  });
}

function claim(value: unknown, pattern: RegExp, max = 512): value is string {
  return typeof value === 'string' && value.length <= max && pattern.test(value);
}

/** Register on the actual API instance. No authority means the route returns 503. */
export function registerEvidenceUploads(
  app: FastifyInstance,
  options?: EvidenceUploadOptions,
): void {
  const remoteKeys = options ? boundedJwks(options.fetch ?? fetch) : undefined;
  const keys =
    remoteKeys &&
    (async (...args: Parameters<typeof remoteKeys>) => {
      try {
        return await remoteKeys(...args);
      } catch (error) {
        if (error instanceof errors.JWKSNoMatchingKey) throw error;
        throw new JwksUnavailable();
      }
    });
  let active = 0;
  type VerifiedClaims = {
    jti: string;
    exp: number;
    iat: number;
    repository: string;
    repository_id: string;
    repository_owner_id: string;
    workflow_ref: string;
    workflow_sha: string;
    event_name: string;
    sha: string;
    run_id: string;
    run_attempt: string;
  };
  const requests = new WeakMap<
    FastifyRequest,
    {
      claims: VerifiedClaims | undefined;
      working: boolean;
      disconnected: boolean;
      clearBodyDeadline: () => void;
      controller: AbortController | undefined;
      release: () => void;
    }
  >();
  app.post(
    '/evidence/uploads',
    {
      bodyLimit: 1_400_000,
      config: { authorization: { kind: 'actions-oidc' } },
      async onRequest(request, reply) {
        if (!options || !keys) return reply.code(503).send({ error: 'unavailable' });
        if (active >= 32) return reply.code(503).send({ error: 'unavailable' });
        active++;
        let released = false;
        let bodyDeadline: ReturnType<typeof setTimeout> | undefined;
        const clearBodyDeadline = () => {
          if (bodyDeadline !== undefined) clearTimeout(bodyDeadline);
          bodyDeadline = undefined;
        };
        const state = {
          claims: undefined as VerifiedClaims | undefined,
          working: true,
          disconnected: false,
          clearBodyDeadline,
          controller: undefined as AbortController | undefined,
          release: () => {
            clearBodyDeadline();
            if (!released) {
              released = true;
              active--;
            }
          },
        };
        requests.set(request, state);
        const disconnected = () => {
          state.disconnected = true;
          state.controller?.abort();
          if (!state.working) state.release();
        };
        request.raw.once('aborted', disconnected);
        reply.raw.once('close', disconnected);
        try {
          const auth = request.headers.authorization;
          if (
            typeof auth !== 'string' ||
            !/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(auth) ||
            auth.length > 8192
          )
            return reply.code(401).send({ error: 'unauthorized' });
          let payload;
          try {
            ({ payload } = await jwtVerify(auth.slice(7), keys, {
              issuer: ACTIONS_ISSUER,
              audience: EVIDENCE_AUDIENCE,
              algorithms: ['RS256'],
              requiredClaims: ['exp', 'iat', 'jti', 'sub'],
              maxTokenAge: '5m',
            }));
          } catch (error) {
            return error instanceof JwksUnavailable
              ? reply.code(503).send({ error: 'unavailable' })
              : reply.code(401).send({ error: 'unauthorized' });
          }
          const {
            jti,
            exp,
            iat,
            repository,
            repository_id,
            repository_owner_id,
            workflow_ref,
            workflow_sha,
            event_name,
            sha,
            run_id,
            run_attempt,
          } = payload;
          if (
            payload.aud !== EVIDENCE_AUDIENCE ||
            !claim(jti, /^[A-Za-z0-9_-]+$/, 128) ||
            typeof exp !== 'number' ||
            typeof iat !== 'number' ||
            !Number.isSafeInteger(exp) ||
            !Number.isSafeInteger(iat) ||
            exp <= iat ||
            exp > iat + 600 ||
            !claim(repository, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/) ||
            !claim(repository_id, ID) ||
            !claim(repository_owner_id, ID) ||
            !claim(workflow_ref, /^[^\s]+$/) ||
            !claim(workflow_sha, SHA) ||
            event_name !== 'push' ||
            !claim(sha, SHA) ||
            !claim(run_id, ID) ||
            !claim(run_attempt, ID)
          )
            return reply.code(403).send({ error: 'denied' });
          state.claims = {
            jti,
            exp,
            iat,
            repository,
            repository_id,
            repository_owner_id,
            workflow_ref,
            workflow_sha,
            event_name,
            sha,
            run_id,
            run_attempt,
          };
          // This is an absolute deadline, so sending occasional bytes cannot
          // keep an authenticated parsing slot open indefinitely.
          if (!state.disconnected) {
            bodyDeadline = setTimeout(() => {
              state.disconnected = true;
              state.release();
              request.raw.destroy();
            }, BODY_DEADLINE_MS);
            bodyDeadline.unref();
          }
        } catch {
          return reply.code(503).send({ error: 'unavailable' });
        } finally {
          state.working = false;
          if (!state.claims || state.disconnected) state.release();
        }
      },
      onResponse(request, _reply, done) {
        const state = requests.get(request);
        if (state) {
          state.disconnected = true;
          state.controller?.abort();
          if (!state.working) state.release();
        }
        done();
      },
      errorHandler(error, _request, reply) {
        const status = error.statusCode === 413 ? 413 : error.statusCode === 415 ? 415 : 400;
        void reply.code(status).send({ error: 'invalid' });
      },
    },
    async (request, reply) => {
      const state = requests.get(request);
      if (!options || !state?.claims || state.disconnected)
        return reply.code(503).send({ error: 'unavailable' });
      state.working = true;
      state.clearBodyDeadline();
      const controller = new AbortController();
      state.controller = controller;
      const deadline = setTimeout(() => controller.abort(), OPERATION_DEADLINE_MS);
      deadline.unref();
      const {
        jti,
        exp,
        iat,
        repository,
        repository_id,
        repository_owner_id,
        workflow_ref,
        workflow_sha,
        event_name,
        sha,
        run_id,
        run_attempt,
      } = state.claims;
      const work = async () => {
        try {
          const body = request.body;
          if (!body || typeof body !== 'object' || Array.isArray(body))
            return reply.code(400).send({ error: 'invalid' });
          const data = body as Record<string, unknown>;
          if (
            Object.keys(data).sort().join(',') !== 'artifactId,reviewRunId,sarif' ||
            !claim(data.artifactId, UUID) ||
            !claim(data.reviewRunId, UUID) ||
            typeof data.sarif !== 'string' ||
            data.sarif.length > Math.ceil(MAX_REPORT / 3) * 4 ||
            !/^[A-Za-z0-9+/]*={0,2}$/.test(data.sarif)
          )
            return reply.code(400).send({ error: 'invalid' });
          const bytes = Buffer.from(data.sarif, 'base64');
          if (!bytes.length || bytes.length > MAX_REPORT || bytes.toString('base64') !== data.sarif)
            return reply.code(400).send({ error: 'invalid' });
          // A verified token may expire while the client streams its request body.
          const nowSeconds = Date.now() / 1000;
          if (exp <= nowSeconds || iat > nowSeconds || nowSeconds - iat > 300)
            return reply.code(401).send({ error: 'unauthorized' });
          if (state.disconnected) return reply.code(503).send({ error: 'unavailable' });
          const admission = await options.admission.authorizeAndConsume(
            {
              tokenId: jti,
              expiresAt: exp,
              repository,
              repositoryId: repository_id,
              repositoryOwnerId: repository_owner_id,
              workflowRef: workflow_ref,
              workflowSha: workflow_sha,
              eventName: event_name,
              sha,
              runId: run_id,
              runAttempt: run_attempt,
              reviewRunId: data.reviewRunId,
              artifactId: data.artifactId,
            },
            controller.signal,
          );
          if (controller.signal.aborted) return;
          if (admission.status !== 'accepted')
            return reply
              .code(admission.status === 'rate_limited' ? 429 : 403)
              .send({ error: 'denied' });
          if (
            admission.headSha !== sha ||
            !UUID.test(admission.tenantId) ||
            !UUID.test(admission.installationId)
          )
            return reply.code(503).send({ error: 'unavailable' });
          const now = Date.now();
          const approvedExpiry = Date.parse(admission.expiresAt);
          if (
            !Number.isFinite(approvedExpiry) ||
            new Date(approvedExpiry).toISOString() !== admission.expiresAt ||
            approvedExpiry <= now
          )
            return reply.code(503).send({ error: 'unavailable' });
          const expiresAt = new Date(
            Math.min(approvedExpiry, now + MAX_RETENTION_MS),
          ).toISOString();
          const reviewRunId = data.reviewRunId;
          const checkFreshness = async (): Promise<'ok' | 'denied' | 'unavailable' | 'aborted'> => {
            if (!options.freshness) return 'ok';
            let current: EvidenceUploadBindingSnapshot | null | undefined;
            try {
              current = await options.freshness.readCurrentBinding(
                {
                  tenantId: admission.tenantId,
                  installationId: admission.installationId,
                  repositoryId: repository_id,
                  repositoryOwnerId: repository_owner_id,
                  reviewRunId,
                },
                controller.signal,
              );
            } catch {
              return controller.signal.aborted ? 'aborted' : 'unavailable';
            }
            if (controller.signal.aborted) return 'aborted';
            if (current === null || current === undefined) return 'denied';
            if (
              typeof current !== 'object' ||
              Array.isArray(current) ||
              !claim(current.tenantId, UUID) ||
              !claim(current.installationId, UUID) ||
              !claim(current.repositoryId, ID) ||
              !claim(current.repositoryOwnerId, ID) ||
              !claim(current.reviewRunId, UUID) ||
              !claim(current.headSha, SHA)
            )
              return 'unavailable';
            if (
              current.tenantId !== admission.tenantId ||
              current.installationId !== admission.installationId ||
              current.repositoryId !== repository_id ||
              current.repositoryOwnerId !== repository_owner_id ||
              current.reviewRunId !== reviewRunId ||
              current.headSha !== admission.headSha
            )
              return 'denied';
            return 'ok';
          };
          const preCheck = await checkFreshness();
          if (preCheck === 'aborted') return;
          if (preCheck === 'denied') return reply.code(403).send({ error: 'denied' });
          if (preCheck === 'unavailable') return reply.code(503).send({ error: 'unavailable' });
          try {
            await options.runtime.ingest(
              {
                binding: {
                  tenantId: admission.tenantId,
                  reviewRunId: data.reviewRunId,
                  artifactId: data.artifactId,
                  headSha: admission.headSha,
                },
                expiresAt,
                provenance: admission.provenance,
                sarif: bytes,
              },
              controller.signal,
            );
            if (controller.signal.aborted) return;
          } catch (error) {
            if (controller.signal.aborted) return;
            if (error instanceof EvidenceRuntimeError && error.reason === 'invalid')
              return reply.code(400).send({ error: 'invalid' });
            if (error instanceof EvidenceRuntimeError && error.reason === 'conflict')
              return reply.code(409).send({ error: 'conflict' });
            throw error;
          }
          const postCheck = await checkFreshness();
          if (postCheck === 'aborted') return;
          if (postCheck === 'denied') return reply.code(403).send({ error: 'denied' });
          if (postCheck === 'unavailable') return reply.code(503).send({ error: 'unavailable' });
          return reply.code(201).send({ status: 'accepted' });
        } catch {
          if (!controller.signal.aborted) return reply.code(503).send({ error: 'unavailable' });
        } finally {
          clearTimeout(deadline);
          state.working = false;
          state.release();
        }
      };
      const operation = work();
      let onAbort: (() => void) | undefined;
      const aborted = new Promise<void>((resolve) => {
        onAbort = () => resolve();
        if (controller.signal.aborted) resolve();
        else controller.signal.addEventListener('abort', onAbort, { once: true });
      });
      await Promise.race([operation, aborted]);
      if (onAbort) controller.signal.removeEventListener('abort', onAbort);
      if (controller.signal.aborted && !reply.sent && !state.disconnected)
        return reply.code(503).send({ error: 'unavailable' });
    },
  );
}
