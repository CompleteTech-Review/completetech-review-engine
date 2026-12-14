import { describe, expect, it } from 'vitest';
import {
  PermissionSnapshotSchema,
  permissionSnapshotRepositories,
  type PermissionSnapshotScope,
} from '../src/index.js';

const scope = {
  tenantId: '10000000-0000-4000-8000-000000000001',
  sessionId: '20000000-0000-4000-8000-000000000001',
  githubUserId: '901',
  appNamespace: 'review',
  githubAppId: '902',
} satisfies PermissionSnapshotScope;
const firstRepository = {
  repositoryId: '30000000-0000-4000-8000-000000000001',
  installationId: '40000000-0000-4000-8000-000000000001',
};
const secondRepository = {
  repositoryId: '30000000-0000-4000-8000-000000000002',
  installationId: '40000000-0000-4000-8000-000000000002',
};
const observedAtMs = Date.UTC(2026, 0, 1);
const expiresAtMs = observedAtMs + 60_000;
const ready = {
  state: 'ready',
  scope,
  observedAtMs,
  expiresAtMs,
  repositories: [firstRepository, secondRepository],
};

describe('permission snapshot read filter', () => {
  it('returns exact repository and installation pairs in the observation window', () => {
    const snapshot = PermissionSnapshotSchema.parse(ready);
    expect(permissionSnapshotRepositories(snapshot, scope, observedAtMs)).toEqual(
      ready.repositories,
    );
    expect(permissionSnapshotRepositories(snapshot, scope, expiresAtMs - 1)).toEqual(
      ready.repositories,
    );
  });

  it('retains multiple repositories belonging to the same installation', () => {
    const sharedInstallation = {
      ...secondRepository,
      installationId: firstRepository.installationId,
    };
    const snapshot = PermissionSnapshotSchema.parse({
      ...ready,
      repositories: [firstRepository, sharedInstallation],
    });

    expect(permissionSnapshotRepositories(snapshot, scope, observedAtMs)).toEqual([
      firstRepository,
      sharedInstallation,
    ]);
  });

  it.each<[string, Partial<PermissionSnapshotScope>]>([
    ['tenant', { tenantId: '10000000-0000-4000-8000-000000000002' }],
    ['session', { sessionId: '20000000-0000-4000-8000-000000000002' }],
    ['user', { githubUserId: '903' }],
    ['app namespace', { appNamespace: 'planner' }],
    ['app ID', { githubAppId: '904' }],
  ])('returns an empty filter for another %s', (_label, otherScope) => {
    const snapshot = PermissionSnapshotSchema.parse(ready);
    expect(
      permissionSnapshotRepositories(snapshot, { ...scope, ...otherScope }, observedAtMs),
    ).toEqual([]);
  });

  it.each([observedAtMs - 1, expiresAtMs, expiresAtMs + 1, NaN, Infinity, observedAtMs + 0.5])(
    'returns an empty filter at time %s',
    (nowMs) => {
      const snapshot = PermissionSnapshotSchema.parse(ready);
      expect(permissionSnapshotRepositories(snapshot, scope, nowMs)).toEqual([]);
    },
  );

  it('returns an empty filter for missing and unavailable observations', () => {
    const snapshot = PermissionSnapshotSchema.parse({ state: 'unavailable', scope });
    expect(permissionSnapshotRepositories(snapshot, scope, observedAtMs)).toEqual([]);
    expect(permissionSnapshotRepositories(null, scope, observedAtMs)).toEqual([]);
    expect(permissionSnapshotRepositories(undefined, scope, observedAtMs)).toEqual([]);
  });

  it('preserves a successful observation with no repositories as ready', () => {
    const snapshot = PermissionSnapshotSchema.parse({ ...ready, repositories: [] });
    expect(snapshot.state).toBe('ready');
    expect(permissionSnapshotRepositories(snapshot, scope, observedAtMs)).toEqual([]);
  });

  it('copies and freezes the observation and its nested values', () => {
    const repository = { ...firstRepository };
    const input = { ...ready, scope: { ...scope }, repositories: [repository] };
    const snapshot = PermissionSnapshotSchema.parse(input);
    const repositories = permissionSnapshotRepositories(snapshot, scope, observedAtMs);

    input.scope.tenantId = '10000000-0000-4000-8000-000000000002';
    repository.installationId = secondRepository.installationId;
    input.repositories.push(secondRepository);

    expect(snapshot.scope).toEqual(scope);
    expect(repositories).toEqual([firstRepository]);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.scope)).toBe(true);
    expect(Object.isFrozen(repositories)).toBe(true);
    expect(Object.isFrozen(repositories[0])).toBe(true);
  });

  it('keeps the previous observation immutable when a new observation replaces it', () => {
    const first = PermissionSnapshotSchema.parse(ready);
    const next = PermissionSnapshotSchema.parse({
      ...ready,
      observedAtMs: observedAtMs + 1,
      repositories: [secondRepository],
    });

    expect(permissionSnapshotRepositories(next, scope, observedAtMs + 1)).toEqual([
      secondRepository,
    ]);
    expect(permissionSnapshotRepositories(first, scope, observedAtMs + 1)).toEqual(
      ready.repositories,
    );
  });

  it.each([
    { ...ready, expiresAtMs: observedAtMs },
    { ...ready, expiresAtMs: observedAtMs - 1 },
    { ...ready, expiresAtMs: Infinity },
    { ...ready, scope: { ...scope, sessionId: '' } },
    { ...ready, repositories: [{ ...firstRepository, installationId: '' }] },
    {
      ...ready,
      repositories: [
        firstRepository,
        { ...firstRepository, installationId: secondRepository.installationId },
      ],
    },
    { state: 'unavailable', scope, repositories: [firstRepository] },
  ])('rejects an invalid or inconsistent observation (%#)', (input) => {
    expect(PermissionSnapshotSchema.safeParse(input).success).toBe(false);
  });
});
