import { isDeepStrictEqual } from 'node:util';
import {
  PermissionSnapshotSchema,
  permissionSnapshotRepositories,
  type PermissionSnapshotScope,
} from '@ctr/core';
import type { PlannerScopeReadInput } from '@ctr/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { verifiedPrincipal, type VerifiedPrincipal } from './authorization.js';
import {
  downloadSealedScopeMarkdown,
  type ScopeReader,
  type VerifiedScopeApproval,
} from './sealed-scope-markdown.js';

interface PlannerAccess {
  /** Verified login session and active installation, established independently of the snapshot. */
  readonly scope: PermissionSnapshotScope;
  readonly installationId: string;
  readonly snapshot: unknown;
}

export interface PlanningScopePorts {
  /** Resolve current server state for this request and target, including any session revocation. */
  currentAccess(
    request: FastifyRequest,
    principal: VerifiedPrincipal,
    input: Readonly<PlannerScopeReadInput>,
  ): Promise<PlannerAccess | null>;
  /** Return only an independently verified, still effective approval for the exact draft. */
  verifyApproval(input: Readonly<PlannerScopeReadInput>): Promise<VerifiedScopeApproval | null>;
  readonly readScope: ScopeReader;
}

interface ScopeDownloadRoute {
  Params: Omit<PlannerScopeReadInput, 'version'>;
  Querystring: { version?: unknown };
  Reply: {
    200: string;
    400: { error: 'invalid_request' };
    403: { error: 'access_denied' };
    503: { error: 'scope_unavailable' | 'authorization_unavailable' };
  };
}

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const maxSnapshotMs = 5 * 60_000;

function allowedSnapshot(
  access: PlannerAccess | null,
  principal: VerifiedPrincipal,
  repositoryId: string,
) {
  if (
    !access ||
    access.scope.appNamespace !== 'planner' ||
    access.scope.tenantId !== principal.tenantId ||
    principal.actor.id !== `github:${access.scope.githubUserId}`
  )
    return null;

  const parsed = PermissionSnapshotSchema.safeParse(access.snapshot);
  if (!parsed.success || parsed.data.state !== 'ready') return null;
  const snapshot = parsed.data;
  if (snapshot.expiresAtMs - snapshot.observedAtMs > maxSnapshotMs) return null;
  const pairs = permissionSnapshotRepositories(snapshot, access.scope, Date.now());
  return pairs.some(
    (pair) => pair.repositoryId === repositoryId && pair.installationId === access.installationId,
  )
    ? snapshot
    : null;
}

/** Internal only. Install registerAuthorization before registering this route. */
export function registerPlanningScopeRoute(app: FastifyInstance, ports: PlanningScopePorts): void {
  app.get<ScopeDownloadRoute>(
    '/tenants/:tenantId/repositories/:repositoryId/planning-sessions/:sessionId/scope',
    {
      logLevel: 'silent',
      exposeHeadRoute: false,
      config: {
        authorization: {
          kind: 'protected',
          action: 'session',
          target: (request) => ({
            tenantId: (request.params as ScopeDownloadRoute['Params']).tenantId,
            scope: 'repository',
          }),
        },
      },
      onSend: async (_request, reply, payload) => {
        reply.header('Cache-Control', 'private, no-store');
        return payload;
      },
    },
    async (request, reply) => {
      const deny = () => reply.code(403).send({ error: 'access_denied' });
      const principal = verifiedPrincipal(request);
      const { tenantId, repositoryId, sessionId } = request.params;
      if (!principal || principal.tenantId !== tenantId || principal.actor.type !== 'user')
        return deny();

      const { version } = request.query;
      if (
        !uuid.test(repositoryId) ||
        !uuid.test(sessionId) ||
        Object.keys(request.query).length !== 1 ||
        typeof version !== 'string' ||
        !/^[1-9][0-9]{0,9}$/.test(version) ||
        Number(version) > 2_147_483_647
      )
        return reply.code(400).send({ error: 'invalid_request' });

      const input = Object.freeze({ tenantId, repositoryId, sessionId, version: Number(version) });
      const permissions = async () =>
        allowedSnapshot(
          await ports.currentAccess(request, principal, input),
          principal,
          repositoryId,
        );
      try {
        const snapshot = await permissions();
        if (!snapshot) return deny();
        const verified = await ports.verifyApproval(input);
        if (!verified) return deny();
        const approval = { ...verified };

        // Permissions may have changed while we waited for approval verification.
        const download = await downloadSealedScopeMarkdown(
          async (target) => {
            if (!isDeepStrictEqual(snapshot, await permissions())) return null;
            return ports.readScope(target);
          },
          input,
          approval,
        );
        if (!download) return deny();

        // Buffer the entire document until both authorities have been checked again.
        if (
          !isDeepStrictEqual(approval, await ports.verifyApproval(input)) ||
          !isDeepStrictEqual(snapshot, await permissions())
        )
          return deny();

        return reply
          .type('text/markdown; charset=utf-8')
          .header('Content-Disposition', `attachment; filename="${download.filename}"`)
          .header('X-Content-Type-Options', 'nosniff')
          .code(200)
          .send(download.content);
      } catch {
        return reply.code(503).send({ error: 'scope_unavailable' });
      }
    },
  );
}
