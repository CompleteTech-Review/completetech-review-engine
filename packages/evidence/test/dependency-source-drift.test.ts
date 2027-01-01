import { describe, expect, it } from 'vitest';
import {
  DEPENDENCY_SOURCE_DRIFT_VERSION,
  detectDependencySourceDrift,
} from '../src/dependency-source-drift.js';
import type {
  DependencyReviewBinding,
  DependencyReviewChange,
  DependencyReviewInput,
} from '../src/dependency-review-delta.js';

const binding: DependencyReviewBinding = {
  repository: 'acme/service',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
};

const change = (overrides: Partial<DependencyReviewChange> = {}): DependencyReviewChange => ({
  ...binding,
  packageName: 'left-pad',
  ecosystem: 'npm',
  manifest: 'packages/app/package-lock.json',
  action: 'added',
  version: '2.0.0',
  source: 'registry-b',
  ...overrides,
});

const input = (
  changes: readonly DependencyReviewChange[],
  complete = true,
): DependencyReviewInput => ({ binding, complete, changes });

describe('dependency source drift detector', () => {
  it('reports retained versions whose opaque source label changed and caps evidence at static_tool', () => {
    const result = detectDependencySourceDrift(
      binding,
      input([
        change({ action: 'removed', version: '2.0.0', source: 'registry-a' }),
        change({ action: 'added', version: '2.0.0', source: 'registry-A' }),
      ]),
    );

    expect(result).toEqual({
      validatorVersion: DEPENDENCY_SOURCE_DRIFT_VERSION,
      binding,
      complete: true,
      evidenceCeiling: 'static_tool',
      drifts: [
        {
          ecosystem: 'npm',
          packageName: 'left-pad',
          manifest: 'packages/app/package-lock.json',
          version: '2.0.0',
          previousSource: 'registry-a',
          nextSource: 'registry-A',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.binding)).toBe(true);
    expect(Object.isFrozen(result.drifts)).toBe(true);
    expect(Object.isFrozen(result.drifts[0])).toBe(true);
  });

  it('ignores retained versions whose source label did not change', () => {
    const result = detectDependencySourceDrift(
      binding,
      input([
        change({ action: 'removed', version: '2.0.0', source: 'mirror-1' }),
        change({ action: 'added', version: '2.0.0', source: 'mirror-1' }),
      ]),
    );

    expect(result.complete).toBe(true);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.drifts).toEqual([]);
  });

  it('handles scoped npm package names', () => {
    const result = detectDependencySourceDrift(
      binding,
      input([
        change({
          packageName: '@acme/logger',
          action: 'removed',
          version: '1.4.2',
          source: 'public-feed',
        }),
        change({
          packageName: '@acme/logger',
          action: 'added',
          version: '1.4.2',
          source: 'internal-mirror',
        }),
      ]),
    );

    expect(result.drifts).toEqual([
      {
        ecosystem: 'npm',
        packageName: '@acme/logger',
        manifest: 'packages/app/package-lock.json',
        version: '1.4.2',
        previousSource: 'public-feed',
        nextSource: 'internal-mirror',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('tracks identical versions across two manifests independently', () => {
    const result = detectDependencySourceDrift(
      binding,
      input([
        change({
          manifest: 'apps/api/package-lock.json',
          action: 'removed',
          version: '2.0.0',
          source: 'source-one',
        }),
        change({
          manifest: 'apps/api/package-lock.json',
          action: 'added',
          version: '2.0.0',
          source: 'source-two',
        }),
        change({
          manifest: 'apps/web/package-lock.json',
          action: 'removed',
          version: '2.0.0',
          source: 'source-one',
        }),
        change({
          manifest: 'apps/web/package-lock.json',
          action: 'added',
          version: '2.0.0',
          source: 'source-one',
        }),
      ]),
    );

    expect(result.drifts).toEqual([
      {
        ecosystem: 'npm',
        packageName: 'left-pad',
        manifest: 'apps/api/package-lock.json',
        version: '2.0.0',
        previousSource: 'source-one',
        nextSource: 'source-two',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('excludes simultaneous version changes even when source labels differ', () => {
    const result = detectDependencySourceDrift(
      binding,
      input([
        change({ action: 'removed', version: '1.0.0', source: 'source-one' }),
        change({ action: 'added', version: '2.0.0', source: 'source-two' }),
      ]),
    );

    expect(result.drifts).toEqual([]);
  });

  it('does not pair moved files or different ecosystems', () => {
    const result = detectDependencySourceDrift(
      binding,
      input([
        change({
          manifest: 'packages/old/package-lock.json',
          action: 'removed',
          version: '2.0.0',
          source: 'source-one',
        }),
        change({
          manifest: 'packages/new/package-lock.json',
          action: 'added',
          version: '2.0.0',
          source: 'source-two',
        }),
        change({
          ecosystem: 'pypi',
          packageName: 'requests',
          manifest: 'requirements.lock',
          action: 'removed',
          version: '2.31.0',
          source: 'source-one',
        }),
        change({
          ecosystem: 'npm',
          packageName: 'requests',
          manifest: 'requirements.lock',
          action: 'added',
          version: '2.31.0',
          source: 'source-two',
        }),
      ]),
    );

    expect(result.drifts).toEqual([]);
  });

  it('distinguishes partial input from a complete comparison', () => {
    const drifted = [
      change({ action: 'removed', version: '2.0.0', source: 'source-a' }),
      change({ action: 'added', version: '2.0.0', source: 'source-b' }),
    ];

    expect(detectDependencySourceDrift(binding, input([], true))).toMatchObject({
      complete: true,
      evidenceCeiling: 'static_tool',
      drifts: [],
    });
    expect(detectDependencySourceDrift(binding, input([], false))).toMatchObject({
      complete: false,
      evidenceCeiling: 'static_tool',
      drifts: [],
    });
    expect(detectDependencySourceDrift(binding, input(drifted, false))).toMatchObject({
      complete: false,
      evidenceCeiling: 'static_tool',
      drifts: [
        expect.objectContaining({
          previousSource: 'source-a',
          nextSource: 'source-b',
          evidenceLevel: 'static_tool',
        }),
      ],
    });
  });

  it('rejects stale heads and mismatched repository or revision bindings', () => {
    const stale = { ...binding, headSha: 'c'.repeat(40) };
    expect(() => detectDependencySourceDrift(binding, { ...input([]), binding: stale })).toThrow(
      'invalid dependency review input',
    );
    expect(() =>
      detectDependencySourceDrift(binding, input([change({ baseSha: 'c'.repeat(40) })])),
    ).toThrow('invalid dependency review input');
    expect(() =>
      detectDependencySourceDrift(binding, input([change({ repository: 'other/service' })])),
    ).toThrow('invalid dependency review input');
  });

  it('rejects conflicting duplicate rows', () => {
    expect(() =>
      detectDependencySourceDrift(
        binding,
        input([
          change({ action: 'added', version: '2.0.0', source: 'source-a' }),
          change({ action: 'added', version: '2.0.0', source: 'source-b' }),
        ]),
      ),
    ).toThrow('invalid dependency review input');
    expect(() =>
      detectDependencySourceDrift(
        binding,
        input([
          change({ action: 'removed', version: '1.0.0', source: 'source-a' }),
          change({ action: 'removed', version: '2.0.0', source: 'source-a' }),
        ]),
      ),
    ).toThrow('invalid dependency review input');
  });

  it('collapses exact duplicate rows without emitting duplicate drifts', () => {
    const removed = change({ action: 'removed', version: '2.0.0', source: 'source-a' });
    const added = change({ action: 'added', version: '2.0.0', source: 'source-b' });

    const result = detectDependencySourceDrift(binding, input([removed, removed, added, added]));

    expect(result.drifts).toHaveLength(1);
    expect(result.drifts[0]).toEqual({
      ecosystem: 'npm',
      packageName: 'left-pad',
      manifest: 'packages/app/package-lock.json',
      version: '2.0.0',
      previousSource: 'source-a',
      nextSource: 'source-b',
      evidenceLevel: 'static_tool',
    });
  });

  it('produces deterministic ordering regardless of input order', () => {
    const entries = [
      change({
        ecosystem: 'pypi',
        packageName: 'urllib3',
        manifest: 'python/requirements.txt',
        action: 'added',
        version: '2.0.0',
        source: 'after-py',
      }),
      change({
        ecosystem: 'npm',
        packageName: 'zeta',
        manifest: 'apps/b/package-lock.json',
        action: 'removed',
        version: '1.0.0',
        source: 'before-z',
      }),
      change({
        ecosystem: 'npm',
        packageName: 'alpha',
        manifest: 'apps/a/package-lock.json',
        action: 'added',
        version: '3.0.0',
        source: 'after-a',
      }),
      change({
        ecosystem: 'pypi',
        packageName: 'urllib3',
        manifest: 'python/requirements.txt',
        action: 'removed',
        version: '2.0.0',
        source: 'before-py',
      }),
      change({
        ecosystem: 'npm',
        packageName: 'zeta',
        manifest: 'apps/b/package-lock.json',
        action: 'added',
        version: '1.0.0',
        source: 'after-z',
      }),
      change({
        ecosystem: 'npm',
        packageName: 'alpha',
        manifest: 'apps/a/package-lock.json',
        action: 'removed',
        version: '3.0.0',
        source: 'before-a',
      }),
    ];

    const forward = detectDependencySourceDrift(binding, input(entries));
    const reversed = detectDependencySourceDrift(binding, input([...entries].reverse()));

    expect(forward).toEqual(reversed);
    expect(forward.drifts.map((d) => [d.ecosystem, d.packageName, d.manifest])).toEqual([
      ['npm', 'alpha', 'apps/a/package-lock.json'],
      ['npm', 'zeta', 'apps/b/package-lock.json'],
      ['pypi', 'urllib3', 'python/requirements.txt'],
    ]);
  });
});
