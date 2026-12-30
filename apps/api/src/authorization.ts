import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthorizationAuditStore } from '@ctr/db';

export type ProtectedAction =
  'review' | 'tech_writer' | 'review_read' | 'workflow_validate' | 'session';
export interface AuthorizationTarget {
  readonly tenantId: string;
  readonly scope: 'tenant' | 'repository';
  readonly headSha?: string;
}
export interface VerifiedPrincipal {
  readonly tenantId: string;
  readonly actor: { readonly type: 'user' | 'github_app' | 'system'; readonly id: string };
  /** Explicit grants resolved from trusted server state, never from request claims. */
  readonly actions: readonly ProtectedAction[];
}
export type RouteAuthorization =
  | { readonly kind: 'public' | 'webhook' | 'actions-oidc' }
  | {
      readonly kind: 'protected';
      readonly action: ProtectedAction;
      readonly target: (request: FastifyRequest) => AuthorizationTarget;
    };
export interface AuthorizationOptions {
  readonly audit: AuthorizationAuditStore;
  /** Authenticate and resolve live tenant membership/permissions. No resolver means deny. */
  readonly resolve?: (
    request: FastifyRequest,
    signal: AbortSignal,
  ) => Promise<VerifiedPrincipal | null>;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    authorization?: RouteAuthorization;
  }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DEADLINE_MS = 5000;
const MAX_CONCURRENT = 128;
const verified = new WeakMap<FastifyRequest, VerifiedPrincipal>();

/** Only populated after the shared session decision is committed. */
export function verifiedPrincipal(request: FastifyRequest): VerifiedPrincipal | undefined {
  return verified.get(request);
}

/** Register before all routes. Unknown registered routes deny before reading their bodies. */
export function registerAuthorization(app: FastifyInstance, options?: AuthorizationOptions): void {
  let active = 0;
  app.addHook('onRequest', async (request, reply) => {
    if (!request.routeOptions.url) return; // No handler exists; retain the ordinary 404 path.
    const route = request.routeOptions.config.authorization;
    if (route?.kind === 'public' || route?.kind === 'webhook') return;
    // Only the signed upload endpoint can use the Actions token verifier.
    if (
      route?.kind === 'actions-oidc' &&
      request.method === 'POST' &&
      request.routeOptions.url === '/evidence/uploads'
    )
      return;
    if (!options || active >= MAX_CONCURRENT) {
      return reply.code(503).send({ error: 'authorization_unavailable' });
    }
    active++;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const decide = async (): Promise<boolean> => {
        const id = randomUUID();
        if (!route || route.kind !== 'protected') {
          await options.audit.writeSecurity(
            {
              id,
              actor: { status: 'unresolved' },
              action: 'unknown',
              scope: 'unknown',
              reason: 'unknown_action',
            },
            controller.signal,
          );
          return false;
        }
        const rawTarget = route.target(request);
        const action = route.action;
        const tenantId = rawTarget.tenantId;
        const scope = rawTarget.scope;
        const headSha = rawTarget.headSha;
        if (
          typeof tenantId !== 'string' ||
          !uuid.test(tenantId) ||
          !['tenant', 'repository'].includes(scope) ||
          !['review', 'tech_writer', 'review_read', 'workflow_validate', 'session'].includes(
            action,
          ) ||
          (headSha !== undefined &&
            (typeof headSha !== 'string' || !/^[0-9a-f]{40}$/.test(headSha)))
        )
          throw new Error('Invalid authorization target');
        const target = Object.freeze({
          action,
          tenantId,
          scope,
          ...(headSha !== undefined ? { headSha } : {}),
        });
        const resolved = (await options.resolve?.(request, controller.signal)) ?? null;
        const principal = resolved && {
          tenantId: resolved.tenantId,
          actor: resolved.actor && { type: resolved.actor.type, id: resolved.actor.id },
          actions: Array.isArray(resolved.actions) ? [...resolved.actions] : resolved.actions,
        };
        if (controller.signal.aborted) throw new Error('Authorization expired');
        if (!principal) {
          await options.audit.writeSecurity(
            {
              id,
              actor: { status: 'unresolved' },
              action: target.action,
              scope: target.scope,
              reason: 'unauthenticated',
            },
            controller.signal,
          );
          return false;
        }
        if (
          typeof principal.tenantId !== 'string' ||
          !uuid.test(principal.tenantId) ||
          !principal.actor ||
          !['user', 'github_app', 'system'].includes(principal.actor.type) ||
          typeof principal.actor.id !== 'string' ||
          !/^[A-Za-z0-9_.:@-]{1,128}$/.test(principal.actor.id) ||
          !Array.isArray(principal.actions) ||
          principal.actions.some(
            (grantedAction) =>
              !['review', 'tech_writer', 'review_read', 'workflow_validate', 'session'].includes(
                grantedAction,
              ),
          )
        )
          throw new Error('Invalid verified principal');
        Object.freeze(principal.actor);
        Object.freeze(principal.actions);
        Object.freeze(principal);
        const sameTenant = principal.tenantId === target.tenantId;
        const allowed = sameTenant && principal.actions.includes(target.action);
        await options.audit.writeTenant(
          {
            id,
            tenantId: principal.tenantId,
            actor: principal.actor,
            action: target.action,
            scope: target.scope,
            outcome: allowed ? 'allow' : 'deny',
            reason: !sameTenant ? 'tenant_mismatch' : allowed ? 'permitted' : 'access_denied',
            ...(sameTenant && target.headSha !== undefined ? { headSha: target.headSha } : {}),
          },
          controller.signal,
        );
        if (allowed && !controller.signal.aborted) verified.set(request, principal);
        return allowed;
      };
      const decision = decide().finally(() => {
        active--;
      });
      const allowed = await Promise.race([
        decision,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error('Authorization expired'));
          }, DEADLINE_MS);
        }),
      ]);
      if (request.raw.aborted || reply.raw.destroyed) return reply;
      if (!allowed) return reply.code(403).send({ error: 'access_denied' });
    } catch {
      // Never expose resolver/DB errors or authorize when an audit commit is unconfirmed.
      return reply.code(503).send({ error: 'authorization_unavailable' });
    } finally {
      if (timer) clearTimeout(timer);
      controller.abort();
    }
  });
}
