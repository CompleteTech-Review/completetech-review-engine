import { createHash } from 'node:crypto';
import { CapturedFeedbackSignalSchema, type CapturedFeedbackSignal } from '@ctr/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { verifiedPrincipal, type VerifiedPrincipal } from './authorization.js';

type FindingAction = 'reverify' | 'dismiss';
export type PublishedFindingState = Readonly<{
  id: string;
  tenantId: string;
  repositoryId: number;
  pullRequest: number;
  installationId: number;
  headSha: string;
  reviewRunId: string;
}>;
type PermissionEvidence = Readonly<{
  tenantId: string;
  actorId: string;
  repositoryId: number;
  pullRequest: number;
  installationId: number;
  headSha: string;
  operation: FindingAction;
  decision: 'allow' | 'deny';
}>;
type Decision = Readonly<{
  operation: FindingAction;
  outcome: 'allowed' | 'denied' | 'unavailable';
}>;
export type FindingActionOptions = Readonly<{
  /** Resolves only the currently published finding and its run/install/head from trusted state. */
  resolvePublishedFinding: (findingId: string) => Promise<PublishedFindingState | null>;
  /** Returns live, operation-specific evidence for the exact trusted binding. */
  lookupPermission: (
    scope: Omit<PublishedFindingState, 'id' | 'reviewRunId'> & {
      actorId: string;
      operation: FindingAction;
    },
  ) => Promise<PermissionEvidence | null>;
  audit: (actor: VerifiedPrincipal['actor'], record: Decision) => Promise<void>;
  reverifySink: (
    request: Readonly<{
      findingId: string;
      reviewRunId: string;
      installationId: number;
      headSha: string;
      requestId: string;
    }>,
  ) => Promise<void>;
  feedbackSink: (signal: CapturedFeedbackSignal) => Promise<void>;
  now?: () => Date;
}>;

function validState(
  value: PublishedFindingState | null,
  id: string,
): value is PublishedFindingState {
  return (
    !!value &&
    value.id === id &&
    typeof value.tenantId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value.tenantId) &&
    Number.isSafeInteger(value.repositoryId) &&
    value.repositoryId > 0 &&
    Number.isSafeInteger(value.pullRequest) &&
    value.pullRequest > 0 &&
    Number.isSafeInteger(value.installationId) &&
    value.installationId > 0 &&
    /^[0-9a-f]{40}$/.test(value.headSha) &&
    typeof value.reviewRunId === 'string' &&
    value.reviewRunId.length > 0 &&
    value.reviewRunId.length <= 200
  );
}

function eventIdentity(
  operation: FindingAction,
  actorId: string,
  state: PublishedFindingState,
  key: string,
): string {
  const binding = createHash('sha256')
    .update(JSON.stringify([operation, actorId, state.id, state.reviewRunId]))
    .digest('hex');
  return `api:${operation}:${binding}:${key}`;
}

function requestId(request: FastifyRequest): string | null {
  const value = request.headers['idempotency-key'];
  return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(value) ? value : null;
}

/** Registers mutation routes only when explicitly called by an isolated composition. */
export function registerFindingActionHandlers(
  app: FastifyInstance,
  options: FindingActionOptions,
): void {
  for (const operation of ['reverify', 'dismiss'] as const) {
    app.post<{ Params: { id: string }; Body: { reason?: unknown } }>(
      `/findings/:id/${operation}`,
      {
        config: {
          authorization: {
            kind: 'protected',
            action: 'review_read',
            target: (request) => ({
              tenantId:
                typeof request.headers['x-tenant-id'] === 'string'
                  ? request.headers['x-tenant-id']
                  : '',
              scope: 'repository',
            }),
          },
        },
      },
      async (request, reply) => {
        const principal = verifiedPrincipal(request);
        const id = request.params.id;
        const audit = async (outcome: Decision['outcome']) =>
          options.audit(principal!.actor, { operation, outcome });
        const denied = async (status: number, error: string) => {
          try {
            await audit('denied');
          } catch {
            return reply.code(503).send({ error: 'unavailable' });
          }
          return reply.code(status).send({ error });
        };
        if (!principal) return reply.code(403).send({ error: 'access_denied' });
        if (
          principal.actor.type !== 'user' ||
          !/^[A-Za-z0-9_.:@-]{1,128}$/.test(principal.actor.id)
        )
          return denied(403, 'access_denied');
        if (!/^[A-Za-z0-9_.:-]{1,200}$/.test(id)) return denied(404, 'not_found');
        let state: PublishedFindingState | null;
        try {
          state = await options.resolvePublishedFinding(id);
        } catch {
          try {
            await audit('unavailable');
          } catch {
            /* fail closed */
          }
          return reply.code(503).send({ error: 'unavailable' });
        }
        if (!validState(state, id) || state.tenantId !== principal.tenantId)
          return denied(404, 'not_found');
        state = Object.freeze({ ...state });
        const key = requestId(request);
        if (!key) return denied(400, 'invalid_request');
        let evidence: PermissionEvidence | null;
        try {
          evidence = await options.lookupPermission({
            tenantId: state.tenantId,
            actorId: principal.actor.id,
            repositoryId: state.repositoryId,
            pullRequest: state.pullRequest,
            installationId: state.installationId,
            headSha: state.headSha,
            operation,
          });
        } catch {
          evidence = null;
        }
        if (!evidence) {
          try {
            await audit('unavailable');
          } catch {
            /* fail closed */
          }
          return reply.code(503).send({ error: 'unavailable' });
        }
        const allowed =
          evidence.decision === 'allow' &&
          evidence.operation === operation &&
          evidence.tenantId === state.tenantId &&
          evidence.actorId === principal.actor.id &&
          evidence.repositoryId === state.repositoryId &&
          evidence.pullRequest === state.pullRequest &&
          evidence.installationId === state.installationId &&
          evidence.headSha === state.headSha;
        try {
          await audit(allowed ? 'allowed' : 'denied');
        } catch {
          return reply.code(503).send({ error: 'unavailable' });
        }
        if (!allowed) return reply.code(403).send({ error: 'access_denied' });

        if (operation === 'reverify') {
          try {
            await options.reverifySink({
              findingId: state.id,
              reviewRunId: state.reviewRunId,
              installationId: state.installationId,
              headSha: state.headSha,
              requestId: eventIdentity(operation, principal.actor.id, state, key),
            });
          } catch {
            return reply.code(503).send({ error: 'unavailable' });
          }
          return reply.code(202).send({ status: 'accepted' });
        }
        const body = request.body && typeof request.body === 'object' ? request.body : {};
        const reason = body.reason;
        if (typeof reason !== 'string' || reason.trim().length === 0 || reason.length > 2000)
          return reply.code(400).send({ error: 'invalid_feedback' });
        const parsed = CapturedFeedbackSignalSchema.safeParse({
          findingId: state.id,
          reviewRunId: state.reviewRunId,
          kind: 'dismiss',
          source: 'api',
          actorType: 'user',
          actorId: principal.actor.id,
          reason,
          occurredAt: (options.now?.() ?? new Date()).toISOString(),
          idempotencyKey: eventIdentity(operation, principal.actor.id, state, key),
        });
        if (!parsed.success) return reply.code(400).send({ error: 'invalid_feedback' });
        try {
          await options.feedbackSink(Object.freeze(parsed.data));
        } catch {
          return reply.code(503).send({ error: 'unavailable' });
        }
        return reply.code(202).send({ status: 'accepted' });
      },
    );
  }
}
