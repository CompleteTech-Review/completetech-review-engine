import { z } from 'zod';

const localId = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
const githubId = z.string().regex(/^[1-9][0-9]{0,18}$/);
const timestampMs = z.int().nonnegative();

const ScopeSchema = z
  .strictObject({
    tenantId: localId,
    sessionId: localId,
    githubUserId: githubId,
    appNamespace: z.enum(['review', 'planner']),
    githubAppId: githubId,
  })
  .readonly();

const RepositorySchema = z
  .strictObject({
    repositoryId: localId,
    installationId: localId,
  })
  .readonly();

const RepositoriesSchema = z
  .array(RepositorySchema)
  .refine(
    (repositories) =>
      new Set(repositories.map(({ repositoryId }) => repositoryId)).size === repositories.length,
    { message: 'Each repository must have one installation binding in the snapshot' },
  )
  .readonly();

/** Parse server-resolved observations into immutable values before using them for filtering. */
export const PermissionSnapshotSchema = z
  .discriminatedUnion('state', [
    z
      .strictObject({
        state: z.literal('ready'),
        scope: ScopeSchema,
        observedAtMs: timestampMs,
        expiresAtMs: timestampMs,
        repositories: RepositoriesSchema,
      })
      .refine(({ observedAtMs, expiresAtMs }) => observedAtMs < expiresAtMs, {
        path: ['expiresAtMs'],
        message: 'Snapshot expiry must follow observation',
      }),
    z.strictObject({
      state: z.literal('unavailable'),
      scope: ScopeSchema,
    }),
  ])
  .readonly()
  .brand<'PermissionSnapshot'>();

export type PermissionSnapshot = z.infer<typeof PermissionSnapshotSchema>;
export type PermissionSnapshotScope = z.infer<typeof ScopeSchema>;
export type PermissionSnapshotRepository = z.infer<typeof RepositorySchema>;

const noRepositories: readonly PermissionSnapshotRepository[] = Object.freeze([]);

/** Return the current observation's read filter for an independently verified session and app. */
export function permissionSnapshotRepositories(
  snapshot: PermissionSnapshot | null | undefined,
  scope: PermissionSnapshotScope,
  nowMs: number,
): readonly PermissionSnapshotRepository[] {
  if (
    snapshot?.state !== 'ready' ||
    !Number.isSafeInteger(nowMs) ||
    nowMs < snapshot.observedAtMs ||
    nowMs >= snapshot.expiresAtMs ||
    scope.tenantId !== snapshot.scope.tenantId ||
    scope.sessionId !== snapshot.scope.sessionId ||
    scope.githubUserId !== snapshot.scope.githubUserId ||
    scope.appNamespace !== snapshot.scope.appNamespace ||
    scope.githubAppId !== snapshot.scope.githubAppId
  ) {
    return noRepositories;
  }
  return snapshot.repositories;
}
