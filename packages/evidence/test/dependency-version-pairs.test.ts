import { describe, expect, it } from 'vitest';
import {
  DEPENDENCY_REVIEW_DELTA_VERSION,
  normalizeDependencyReviewDelta,
  type DependencyReviewBinding,
  type DependencyReviewChange,
  type NormalizedDependencyReviewDelta,
} from '../src/dependency-review-delta.js';
import {
  DEPENDENCY_VERSION_PAIRS_VERSION,
  pairDependencyVersions,
} from '../src/dependency-version-pairs.js';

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
  source: 'dependency-review',
  ...overrides,
});

const deltaOf = (
  changes: readonly DependencyReviewChange[],
  complete = true,
): NormalizedDependencyReviewDelta =>
  normalizeDependencyReviewDelta(binding, { binding, complete, changes });

const handBuiltDelta = (
  changes: readonly Record<string, unknown>[],
  overrides: Partial<NormalizedDependencyReviewDelta> = {},
): NormalizedDependencyReviewDelta =>
  ({
    validatorVersion: DEPENDENCY_REVIEW_DELTA_VERSION,
    binding,
    complete: true,
    changes,
    ...overrides,
  }) as unknown as NormalizedDependencyReviewDelta;

describe('dependency version pairer', () => {
  it('pairs exact matches into changed and unchanged observations with revision provenance', () => {
    const result = pairDependencyVersions(
      binding,
      deltaOf([
        change({ action: 'removed', version: '10.0.0' }),
        change({ action: 'added', version: '2.0.0' }),
        change({
          packageName: '@types/node',
          action: 'removed',
          version: 'v24.0.0',
        }),
        change({
          packageName: '@types/node',
          action: 'added',
          version: 'v24.0.0',
        }),
      ]),
    );

    expect(result).toEqual({
      validatorVersion: DEPENDENCY_VERSION_PAIRS_VERSION,
      deltaValidatorVersion: DEPENDENCY_REVIEW_DELTA_VERSION,
      binding,
      complete: true,
      status: 'complete',
      observations: [
        {
          ecosystem: 'npm',
          packageName: '@types/node',
          manifest: 'packages/app/package-lock.json',
          source: 'dependency-review',
          kind: 'unchanged',
          fromVersion: 'v24.0.0',
          toVersion: 'v24.0.0',
        },
        {
          ecosystem: 'npm',
          packageName: 'left-pad',
          manifest: 'packages/app/package-lock.json',
          source: 'dependency-review',
          kind: 'changed',
          fromVersion: '10.0.0',
          toVersion: '2.0.0',
        },
      ],
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.binding)).toBe(true);
    expect(Object.isFrozen(result.observations)).toBe(true);
    expect(Object.isFrozen(result.observations[0])).toBe(true);
  });

  it('compares version strings opaquely without release ordering assumptions', () => {
    const result = pairDependencyVersions(
      binding,
      deltaOf([
        change({ action: 'removed', version: '1.0.0' }),
        change({ action: 'added', version: 'v1.0.0' }),
      ]),
    );
    expect(result.observations).toEqual([
      {
        ecosystem: 'npm',
        packageName: 'left-pad',
        manifest: 'packages/app/package-lock.json',
        source: 'dependency-review',
        kind: 'changed',
        fromVersion: '1.0.0',
        toVersion: 'v1.0.0',
      },
    ]);
  });

  it('preserves unpaired additions and removals across manifests and ecosystems', () => {
    const result = pairDependencyVersions(
      binding,
      deltaOf([
        change({
          manifest: 'packages/a/package-lock.json',
          action: 'removed',
          version: '1.0.0',
        }),
        change({
          manifest: 'packages/b/package-lock.json',
          action: 'added',
          version: '2.0.0',
        }),
        change({
          ecosystem: 'pypi',
          manifest: 'packages/a/package-lock.json',
          action: 'added',
          version: '1.0.0',
        }),
      ]),
    );

    expect(result.observations).toEqual([
      {
        ecosystem: 'npm',
        packageName: 'left-pad',
        manifest: 'packages/a/package-lock.json',
        source: 'dependency-review',
        kind: 'removed',
        fromVersion: '1.0.0',
        toVersion: null,
      },
      {
        ecosystem: 'npm',
        packageName: 'left-pad',
        manifest: 'packages/b/package-lock.json',
        source: 'dependency-review',
        kind: 'added',
        fromVersion: null,
        toVersion: '2.0.0',
      },
      {
        ecosystem: 'pypi',
        packageName: 'left-pad',
        manifest: 'packages/a/package-lock.json',
        source: 'dependency-review',
        kind: 'added',
        fromVersion: null,
        toVersion: '1.0.0',
      },
    ]);
  });

  it('keeps source switches separate instead of inferring a version change', () => {
    const result = pairDependencyVersions(
      binding,
      deltaOf([
        change({ action: 'removed', version: '1.0.0', source: 'dependency-review' }),
        change({ action: 'added', version: '2.0.0', source: 'sbom-diff' }),
      ]),
    );

    expect(result.observations).toEqual([
      {
        ecosystem: 'npm',
        packageName: 'left-pad',
        manifest: 'packages/app/package-lock.json',
        source: 'dependency-review',
        kind: 'removed',
        fromVersion: '1.0.0',
        toVersion: null,
      },
      {
        ecosystem: 'npm',
        packageName: 'left-pad',
        manifest: 'packages/app/package-lock.json',
        source: 'sbom-diff',
        kind: 'added',
        fromVersion: null,
        toVersion: '2.0.0',
      },
    ]);
  });

  it('distinguishes a complete empty delta from an incomplete inventory', () => {
    expect(pairDependencyVersions(binding, deltaOf([], true))).toEqual({
      validatorVersion: DEPENDENCY_VERSION_PAIRS_VERSION,
      deltaValidatorVersion: DEPENDENCY_REVIEW_DELTA_VERSION,
      binding,
      complete: true,
      status: 'complete',
      observations: [],
    });

    expect(
      pairDependencyVersions(
        binding,
        deltaOf(
          [change({ action: 'removed', version: '1.0.0' }), change({ version: '2.0.0' })],
          false,
        ),
      ),
    ).toEqual({
      validatorVersion: DEPENDENCY_VERSION_PAIRS_VERSION,
      deltaValidatorVersion: DEPENDENCY_REVIEW_DELTA_VERSION,
      binding,
      complete: false,
      status: 'incomplete',
      observations: [],
    });
  });

  it('is deterministic for reordered records and collapses exact duplicates', () => {
    const rows = [
      {
        ecosystem: 'npm',
        packageName: '@scope/zeta',
        manifest: 'apps/web/package-lock.json',
        action: 'removed',
        version: '1.0.0',
        source: 'dependency-review',
      },
      {
        ecosystem: 'npm',
        packageName: '@scope/zeta',
        manifest: 'apps/web/package-lock.json',
        action: 'added',
        version: '1.1.0',
        source: 'dependency-review',
      },
      {
        ecosystem: 'npm',
        packageName: '@scope/alpha',
        manifest: 'apps/api/package-lock.json',
        action: 'added',
        version: '3.0.0',
        source: 'dependency-review',
      },
    ];

    expect(pairDependencyVersions(binding, handBuiltDelta(rows))).toEqual(
      pairDependencyVersions(binding, handBuiltDelta([...rows].reverse())),
    );
    expect(
      pairDependencyVersions(binding, handBuiltDelta([rows[2]!, rows[2]!])).observations,
    ).toHaveLength(1);
  });

  it('drops unexpected extra properties so raw reports do not leak into observations', () => {
    const result = pairDependencyVersions(
      binding,
      handBuiltDelta([
        {
          ecosystem: 'npm',
          packageName: 'left-pad',
          manifest: 'packages/app/package-lock.json',
          action: 'added',
          version: '2.0.0',
          source: 'dependency-review',
          rawReport: { secret: 'do-not-copy' },
        },
      ]),
    );
    expect(Object.keys(result.observations[0]!)).toEqual([
      'ecosystem',
      'packageName',
      'manifest',
      'source',
      'kind',
      'fromVersion',
      'toVersion',
    ]);
  });

  it('rejects stale heads, mismatched bindings and wrong delta validator versions', () => {
    const staleBinding = { ...binding, headSha: 'c'.repeat(40) };
    const otherBase = { ...binding, baseSha: 'd'.repeat(40) };
    const otherRepo = { ...binding, repository: 'other/service' };

    for (const badBinding of [staleBinding, otherBase, otherRepo]) {
      expect(() =>
        pairDependencyVersions(binding, handBuiltDelta([], { binding: badBinding })),
      ).toThrow('invalid dependency version pairs input');
    }
    expect(() =>
      pairDependencyVersions(
        binding,
        handBuiltDelta([], { validatorVersion: '0.0.1' as typeof DEPENDENCY_REVIEW_DELTA_VERSION }),
      ),
    ).toThrow('invalid dependency version pairs input');
  });

  it('rejects conflicting rows, unsafe paths and oversized inputs even when incomplete', () => {
    const row = {
      ecosystem: 'npm',
      packageName: 'left-pad',
      manifest: 'packages/app/package-lock.json',
      action: 'added',
      version: '2.0.0',
      source: 'dependency-review',
    };

    expect(() =>
      pairDependencyVersions(binding, handBuiltDelta([row, { ...row, version: '3.0.0' }])),
    ).toThrow('invalid dependency version pairs input');
    expect(() =>
      pairDependencyVersions(
        binding,
        handBuiltDelta([row, { ...row, source: 'sbom-diff' }], { complete: false }),
      ),
    ).toThrow('invalid dependency version pairs input');

    for (const candidate of [
      { ...row, manifest: '../package-lock.json' },
      { ...row, manifest: '/package-lock.json' },
      { ...row, packageName: 'bad name' },
      { ...row, version: 'x'.repeat(257) },
      { ...row, source: 'x'.repeat(513) },
    ]) {
      expect(() => pairDependencyVersions(binding, handBuiltDelta([candidate]))).toThrow(
        'invalid dependency version pairs input',
      );
    }

    expect(() => pairDependencyVersions(binding, handBuiltDelta(Array(10_001).fill(row)))).toThrow(
      'invalid dependency version pairs input',
    );
  });
});
