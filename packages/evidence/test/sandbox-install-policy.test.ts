import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createSandboxPackagePreparationDispatcher } from '../src/sandbox-pack-executor.js';
import type {
  PackagePreparationRequest,
  TrustedPackagePreparationProfile,
} from '../src/sandbox-install-policy.js';

const profile: TrustedPackagePreparationProfile = {
  id: 'platform-safe-v1',
  operations: {
    npm: ['metadata', 'artifact'],
    pip: ['metadata', 'artifact'],
    cargo: ['metadata', 'artifact'],
    go: ['metadata', 'artifact'],
  },
};
const sameRepo = { baseRepositoryId: '42', headRepositoryId: '42' };
const fork = { baseRepositoryId: '42', headRepositoryId: '43' };

function harness(
  profiles: Readonly<Record<string, TrustedPackagePreparationProfile>> = { [profile.id]: profile },
) {
  const requests: PackagePreparationRequest[] = [];
  const prepare = vi.fn(async (request: PackagePreparationRequest) => {
    requests.push(request);
  });
  return {
    requests,
    prepare,
    dispatch: createSandboxPackagePreparationDispatcher({
      backend: { prepare },
      trustedProfiles: profiles,
    }),
  };
}

describe('sandbox package preparation policy', () => {
  it.each([
    ['npm', 'metadata', ['view', '--json']],
    ['npm', 'artifact', ['pack', '--ignore-scripts']],
    ['pip', 'metadata', ['index', 'versions']],
    ['pip', 'artifact', ['download', '--only-binary=:all:']],
    ['cargo', 'metadata', ['metadata', '--no-deps', '--format-version', '1']],
    ['cargo', 'artifact', ['fetch', '--locked']],
    ['go', 'metadata', ['list', '-m', '-json']],
    ['go', 'artifact', ['mod', 'download']],
  ] as const)(
    'allows only pinned %s %s preparation with platform restrictions',
    async (manager, operation, args) => {
      const h = harness();
      const result = await h.dispatch({
        manager,
        operation,
        profileId: profile.id,
        repositoryIdentity: sameRepo,
        repositoryConfigRef: 'repo-safe',
        platformConfigRef: 'platform-safe',
      });
      expect(result.status).toBe('allowed');
      expect(h.prepare).toHaveBeenCalledOnce();
      expect(h.requests[0]).toMatchObject({
        manager,
        operation,
        argv: args,
        configuration: { source: 'repository', ref: 'repo-safe' },
        restrictions: { scripts: 'disabled', sourceBuilds: 'disabled', profileId: profile.id },
      });
    },
  );

  it('forces platform configuration for forks and ignores the supplied repository reference', async () => {
    const h = harness();
    const result = await h.dispatch({
      manager: 'npm',
      operation: 'artifact',
      profileId: profile.id,
      repositoryIdentity: fork,
      repositoryConfigRef: 'attacker-value',
      platformConfigRef: 'platform-safe',
    });
    expect(result).toMatchObject({
      status: 'allowed',
      request: { configuration: { source: 'platform', ref: 'platform-safe' } },
    });
  });

  it('refuses unknown profiles, unsupported operations, and missing configuration before dispatch', async () => {
    const h = harness();
    const base = {
      manager: 'cargo' as const,
      operation: 'artifact' as const,
      repositoryIdentity: fork,
      platformConfigRef: 'platform-safe',
    };
    expect(await h.dispatch({ ...base, profileId: 'missing' })).toMatchObject({
      status: 'refused',
      reason: 'profile_unavailable',
    });
    const limited = harness({
      [profile.id]: { id: profile.id, operations: { cargo: ['metadata'] } },
    });
    expect(await limited.dispatch({ ...base, profileId: profile.id })).toMatchObject({
      status: 'refused',
      reason: 'operation_unsupported',
    });
    expect(
      await h.dispatch({
        manager: 'cargo',
        operation: 'artifact',
        profileId: profile.id,
        repositoryIdentity: fork,
      }),
    ).toMatchObject({ status: 'refused', reason: 'configuration_unavailable' });
    expect(h.prepare).not.toHaveBeenCalled();
    expect(limited.prepare).not.toHaveBeenCalled();
  });

  it('does not dispatch on cancellation and propagates backend failure', async () => {
    const h = harness();
    const controller = new AbortController();
    controller.abort();
    expect(
      await h.dispatch(
        {
          manager: 'pip',
          operation: 'artifact',
          profileId: profile.id,
          repositoryIdentity: sameRepo,
          platformConfigRef: 'platform-safe',
        },
        controller.signal,
      ),
    ).toEqual({ status: 'cancelled' });
    expect(h.prepare).not.toHaveBeenCalled();
    h.prepare.mockRejectedValueOnce(new Error('backend failed'));
    await expect(
      h.dispatch({
        manager: 'pip',
        operation: 'artifact',
        profileId: profile.id,
        repositoryIdentity: sameRepo,
        platformConfigRef: 'platform-safe',
      }),
    ).rejects.toThrow('backend failed');
  });

  it('keeps inert lifecycle, source-build, and build-script fixtures away from refused requests', async () => {
    const fixturePath = fileURLToPath(
      new URL('./fixtures/sandbox-package-preparation-hazards.json', import.meta.url),
    );
    const fixtureHazards = JSON.parse(readFileSync(fixturePath, 'utf8')) as Record<string, unknown>;
    const h = harness({ [profile.id]: { id: profile.id, operations: { npm: ['metadata'] } } });
    for (const manager of ['npm', 'pip', 'cargo', 'go'] as const) {
      await h.dispatch({
        manager,
        operation: 'artifact',
        profileId: profile.id,
        repositoryIdentity: fork,
        platformConfigRef: 'platform-safe',
      });
    }
    expect(Object.keys(fixtureHazards)).toEqual(['npm', 'pip', 'cargo', 'go']);
    expect(h.requests).toEqual([]);
    expect(h.prepare).not.toHaveBeenCalled();
  });
});
