import { describe, expect, it } from 'vitest';
import {
  normalizeDependencyReviewDelta,
  type DependencyReviewBinding,
  type DependencyReviewChange,
  type NormalizedDependencyReviewDelta,
} from '../src/dependency-review-delta.js';
import {
  DependencyVersionCoexistenceError,
  type DependencyBaseInventory,
  type DependencyCoordinate,
} from '../src/dependency-version-coexistence.js';
import {
  analyzeDependencyVersionConvergence,
  DEPENDENCY_VERSION_CONVERGENCE_VERSION,
} from '../src/dependency-version-convergence.js';

const binding: DependencyReviewBinding = {
  repository: 'acme/service',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
};

const coord = (overrides: Partial<DependencyCoordinate> = {}): DependencyCoordinate => ({
  packageName: 'left-pad',
  ecosystem: 'npm',
  manifest: 'apps/web/package-lock.json',
  version: '1.0.0',
  source: 'syft',
  ...overrides,
});

const baseInventory = (
  dependencies: readonly DependencyCoordinate[],
  complete = true,
  inventoryBinding: DependencyReviewBinding = binding,
): DependencyBaseInventory => ({
  binding: inventoryBinding,
  complete,
  dependencies,
});

const makeChange = (overrides: Partial<DependencyReviewChange> = {}): DependencyReviewChange => ({
  ...binding,
  packageName: 'left-pad',
  ecosystem: 'npm',
  manifest: 'apps/web/package-lock.json',
  action: 'added',
  version: '2.0.0',
  source: 'dependency-review',
  ...overrides,
});

const makeDelta = (
  changes: readonly DependencyReviewChange[],
  complete = true,
  deltaBinding: DependencyReviewBinding = binding,
): NormalizedDependencyReviewDelta =>
  normalizeDependencyReviewDelta(deltaBinding, { binding: deltaBinding, complete, changes });

describe('analyzeDependencyVersionConvergence', () => {
  it('classifies multiple retained manifests converging onto one exact version', () => {
    const base = baseInventory([
      coord({ manifest: 'apps/web/package-lock.json', version: '1.0.0', source: 'syft' }),
      coord({ manifest: 'apps/api/package-lock.json', version: '2.0.0', source: 'trivy-fs' }),
    ]);
    const delta = makeDelta([
      makeChange({
        manifest: 'apps/web/package-lock.json',
        action: 'removed',
        version: '1.0.0',
        source: 'dependency-review',
      }),
      makeChange({
        manifest: 'apps/web/package-lock.json',
        action: 'added',
        version: '2.0.0',
        source: 'dependency-review',
      }),
    ]);

    const report = analyzeDependencyVersionConvergence(binding, base, delta);

    expect(report.analyzerVersion).toBe(DEPENDENCY_VERSION_CONVERGENCE_VERSION);
    expect(report.evidenceLevel).toBe('static_tool');
    expect(report.status).toBe('complete');
    expect(report.baseComplete).toBe(true);
    expect(report.deltaComplete).toBe(true);
    expect(report.binding).toEqual(binding);
    expect(report.resolutions).toEqual([
      {
        ecosystem: 'npm',
        packageName: 'left-pad',
        outcome: 'converged_retained',
        headVersion: '2.0.0',
        baseVersions: ['1.0.0', '2.0.0'],
        retainedManifests: [
          {
            manifest: 'apps/api/package-lock.json',
            baseVersion: '2.0.0',
            baseSource: 'trivy-fs',
            headVersion: '2.0.0',
            headSource: 'trivy-fs',
            versionChanged: false,
            sourceChanged: false,
          },
          {
            manifest: 'apps/web/package-lock.json',
            baseVersion: '1.0.0',
            baseSource: 'syft',
            headVersion: '2.0.0',
            headSource: 'dependency-review',
            versionChanged: true,
            sourceChanged: true,
          },
        ],
        departedManifests: [],
        addedManifests: [],
      },
    ]);
    expect(report.summary).toEqual({
      baseCoordinateCount: 2,
      headCoordinateCount: 2,
      deltaChangeCount: 2,
      resolvedSplitCount: 1,
      convergedRetainedCount: 1,
      singleSurvivingCount: 0,
      retainedWithNewCount: 0,
      replacedByNewCount: 0,
      removedAllCount: 0,
    });
    expect(report.disclaimers.length).toBeGreaterThan(0);
    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.resolutions)).toBe(true);
    expect(Object.isFrozen(report.resolutions[0]?.retainedManifests)).toBe(true);
  });

  it('distinguishes a partial migration with one departure from a single surviving manifest', () => {
    const base = baseInventory([
      // Partial migration: 2 retained converge + 1 departs
      coord({
        packageName: 'pkg-partial',
        manifest: 'apps/api/package-lock.json',
        version: '2.0.0',
        source: 'trivy-fs',
      }),
      coord({
        packageName: 'pkg-partial',
        manifest: 'apps/web/package-lock.json',
        version: '1.0.0',
        source: 'syft',
      }),
      coord({
        packageName: 'pkg-partial',
        manifest: 'apps/worker/package-lock.json',
        version: '1.0.0',
        source: 'osv-scanner',
      }),
      // Single surviving manifest: 1 survives, 1 departs
      coord({
        packageName: 'pkg-single',
        manifest: 'apps/api/package-lock.json',
        version: '2.0.0',
        source: 'trivy-fs',
      }),
      coord({
        packageName: 'pkg-single',
        manifest: 'apps/legacy/package-lock.json',
        version: '1.0.0',
        source: 'syft',
      }),
    ]);
    const delta = makeDelta([
      makeChange({
        packageName: 'pkg-partial',
        manifest: 'apps/web/package-lock.json',
        action: 'removed',
        version: '1.0.0',
      }),
      makeChange({
        packageName: 'pkg-partial',
        manifest: 'apps/web/package-lock.json',
        action: 'added',
        version: '2.0.0',
      }),
      makeChange({
        packageName: 'pkg-partial',
        manifest: 'apps/worker/package-lock.json',
        action: 'removed',
        version: '1.0.0',
      }),
      makeChange({
        packageName: 'pkg-single',
        manifest: 'apps/legacy/package-lock.json',
        action: 'removed',
        version: '1.0.0',
      }),
    ]);

    const report = analyzeDependencyVersionConvergence(binding, base, delta);

    expect(report.summary).toEqual({
      baseCoordinateCount: 5,
      headCoordinateCount: 3,
      deltaChangeCount: 4,
      resolvedSplitCount: 2,
      convergedRetainedCount: 1,
      singleSurvivingCount: 1,
      retainedWithNewCount: 0,
      replacedByNewCount: 0,
      removedAllCount: 0,
    });

    const partial = report.resolutions.find((entry) => entry.packageName === 'pkg-partial');
    expect(partial).toEqual({
      ecosystem: 'npm',
      packageName: 'pkg-partial',
      outcome: 'converged_retained',
      headVersion: '2.0.0',
      baseVersions: ['1.0.0', '2.0.0'],
      retainedManifests: [
        {
          manifest: 'apps/api/package-lock.json',
          baseVersion: '2.0.0',
          baseSource: 'trivy-fs',
          headVersion: '2.0.0',
          headSource: 'trivy-fs',
          versionChanged: false,
          sourceChanged: false,
        },
        {
          manifest: 'apps/web/package-lock.json',
          baseVersion: '1.0.0',
          baseSource: 'syft',
          headVersion: '2.0.0',
          headSource: 'dependency-review',
          versionChanged: true,
          sourceChanged: true,
        },
      ],
      departedManifests: [
        {
          manifest: 'apps/worker/package-lock.json',
          version: '1.0.0',
          source: 'osv-scanner',
        },
      ],
      addedManifests: [],
    });

    const single = report.resolutions.find((entry) => entry.packageName === 'pkg-single');
    expect(single).toEqual({
      ecosystem: 'npm',
      packageName: 'pkg-single',
      outcome: 'single_surviving',
      headVersion: '2.0.0',
      baseVersions: ['1.0.0', '2.0.0'],
      retainedManifests: [
        {
          manifest: 'apps/api/package-lock.json',
          baseVersion: '2.0.0',
          baseSource: 'trivy-fs',
          headVersion: '2.0.0',
          headSource: 'trivy-fs',
          versionChanged: false,
          sourceChanged: false,
        },
      ],
      departedManifests: [
        {
          manifest: 'apps/legacy/package-lock.json',
          version: '1.0.0',
          source: 'syft',
        },
      ],
      addedManifests: [],
    });
  });

  it('reports complete removal separately from convergence', () => {
    const base = baseInventory([
      coord({ manifest: 'apps/a/package-lock.json', version: '1.0.0', source: 'syft' }),
      coord({ manifest: 'apps/b/package-lock.json', version: '2.0.0', source: 'trivy-fs' }),
    ]);
    const delta = makeDelta([
      makeChange({ manifest: 'apps/a/package-lock.json', action: 'removed', version: '1.0.0' }),
      makeChange({ manifest: 'apps/b/package-lock.json', action: 'removed', version: '2.0.0' }),
    ]);

    const report = analyzeDependencyVersionConvergence(binding, base, delta);

    expect(report.resolutions).toEqual([
      {
        ecosystem: 'npm',
        packageName: 'left-pad',
        outcome: 'removed_all',
        headVersion: null,
        baseVersions: ['1.0.0', '2.0.0'],
        retainedManifests: [],
        departedManifests: [
          { manifest: 'apps/a/package-lock.json', version: '1.0.0', source: 'syft' },
          { manifest: 'apps/b/package-lock.json', version: '2.0.0', source: 'trivy-fs' },
        ],
        addedManifests: [],
      },
    ]);
    expect(report.summary.removedAllCount).toBe(1);
    expect(report.summary.convergedRetainedCount).toBe(0);
    expect(report.summary.headCoordinateCount).toBe(0);
  });

  it('reports newly participating manifests alongside retained and replaced cases', () => {
    const base = baseInventory([
      // One retained + one added (other base manifest departed)
      coord({
        packageName: 'pkg-retained-new',
        manifest: 'apps/a/package-lock.json',
        version: '1.0.0',
        source: 'syft',
      }),
      coord({
        packageName: 'pkg-retained-new',
        manifest: 'apps/b/package-lock.json',
        version: '2.0.0',
        source: 'trivy-fs',
      }),
      // Both base manifests removed, replaced by a new manifest
      coord({
        packageName: 'pkg-replaced',
        manifest: 'apps/old-1/package-lock.json',
        version: '1.0.0',
        source: 'syft',
      }),
      coord({
        packageName: 'pkg-replaced',
        manifest: 'apps/old-2/package-lock.json',
        version: '2.0.0',
        source: 'osv-scanner',
      }),
    ]);
    const delta = makeDelta([
      makeChange({
        packageName: 'pkg-retained-new',
        manifest: 'apps/b/package-lock.json',
        action: 'removed',
        version: '2.0.0',
      }),
      makeChange({
        packageName: 'pkg-retained-new',
        manifest: 'apps/c/package-lock.json',
        action: 'added',
        version: '1.0.0',
        source: 'dependency-review',
      }),
      makeChange({
        packageName: 'pkg-replaced',
        manifest: 'apps/old-1/package-lock.json',
        action: 'removed',
        version: '1.0.0',
      }),
      makeChange({
        packageName: 'pkg-replaced',
        manifest: 'apps/old-2/package-lock.json',
        action: 'removed',
        version: '2.0.0',
      }),
      makeChange({
        packageName: 'pkg-replaced',
        manifest: 'apps/new/package-lock.json',
        action: 'added',
        version: '3.0.0',
        source: 'dependency-review',
      }),
    ]);

    const report = analyzeDependencyVersionConvergence(binding, base, delta);

    expect(report.summary).toMatchObject({
      resolvedSplitCount: 2,
      convergedRetainedCount: 0,
      singleSurvivingCount: 0,
      retainedWithNewCount: 1,
      replacedByNewCount: 1,
      removedAllCount: 0,
    });

    const retainedWithNew = report.resolutions.find(
      (entry) => entry.packageName === 'pkg-retained-new',
    );
    expect(retainedWithNew?.outcome).toBe('retained_with_new');
    expect(retainedWithNew?.retainedManifests).toHaveLength(1);
    expect(retainedWithNew?.departedManifests).toEqual([
      { manifest: 'apps/b/package-lock.json', version: '2.0.0', source: 'trivy-fs' },
    ]);
    expect(retainedWithNew?.addedManifests).toEqual([
      { manifest: 'apps/c/package-lock.json', version: '1.0.0', source: 'dependency-review' },
    ]);

    const replaced = report.resolutions.find((entry) => entry.packageName === 'pkg-replaced');
    expect(replaced?.outcome).toBe('replaced_by_new');
    expect(replaced?.retainedManifests).toEqual([]);
    expect(replaced?.departedManifests).toEqual([
      { manifest: 'apps/old-1/package-lock.json', version: '1.0.0', source: 'syft' },
      { manifest: 'apps/old-2/package-lock.json', version: '2.0.0', source: 'osv-scanner' },
    ]);
    expect(replaced?.addedManifests).toEqual([
      { manifest: 'apps/new/package-lock.json', version: '3.0.0', source: 'dependency-review' },
    ]);
  });

  it('tracks source changes even when a retained manifest keeps the exact same version', () => {
    const base = baseInventory([
      coord({ manifest: 'apps/a/package-lock.json', version: '1.0.0', source: 'syft' }),
      coord({ manifest: 'apps/b/package-lock.json', version: '2.0.0', source: 'trivy-fs' }),
    ]);
    const delta = makeDelta([
      makeChange({
        manifest: 'apps/a/package-lock.json',
        action: 'removed',
        version: '1.0.0',
        source: 'dependency-review',
      }),
      makeChange({
        manifest: 'apps/a/package-lock.json',
        action: 'added',
        version: '1.0.0',
        source: 'osv-scanner',
      }),
      makeChange({
        manifest: 'apps/b/package-lock.json',
        action: 'removed',
        version: '2.0.0',
        source: 'dependency-review',
      }),
      makeChange({
        manifest: 'apps/b/package-lock.json',
        action: 'added',
        version: '1.0.0',
        source: 'dependency-review',
      }),
    ]);

    const report = analyzeDependencyVersionConvergence(binding, base, delta);

    expect(report.resolutions[0]?.retainedManifests).toEqual([
      {
        manifest: 'apps/a/package-lock.json',
        baseVersion: '1.0.0',
        baseSource: 'syft',
        headVersion: '1.0.0',
        headSource: 'osv-scanner',
        versionChanged: false,
        sourceChanged: true,
      },
      {
        manifest: 'apps/b/package-lock.json',
        baseVersion: '2.0.0',
        baseSource: 'trivy-fs',
        headVersion: '1.0.0',
        headSource: 'dependency-review',
        versionChanged: true,
        sourceChanged: true,
      },
    ]);
  });

  it('keeps equal package names in different ecosystems distinct and preserves scoped names', () => {
    const base = baseInventory([
      coord({
        ecosystem: 'npm',
        packageName: '@acme/requests',
        manifest: 'web/package-lock.json',
        version: '1.0.0',
      }),
      coord({
        ecosystem: 'npm',
        packageName: '@acme/requests',
        manifest: 'api/package-lock.json',
        version: '2.0.0',
      }),
      coord({
        ecosystem: 'pip',
        packageName: 'requests',
        manifest: 'svc/requirements.txt',
        version: '2.31.0',
      }),
      coord({
        ecosystem: 'pip',
        packageName: 'requests',
        manifest: 'worker/requirements.txt',
        version: '2.32.0',
      }),
    ]);
    const delta = makeDelta([
      makeChange({
        ecosystem: 'npm',
        packageName: '@acme/requests',
        manifest: 'web/package-lock.json',
        action: 'removed',
        version: '1.0.0',
      }),
      makeChange({
        ecosystem: 'npm',
        packageName: '@acme/requests',
        manifest: 'web/package-lock.json',
        action: 'added',
        version: '2.0.0',
      }),
      makeChange({
        ecosystem: 'pip',
        packageName: 'requests',
        manifest: 'svc/requirements.txt',
        action: 'removed',
        version: '2.31.0',
      }),
    ]);

    const report = analyzeDependencyVersionConvergence(binding, base, delta);

    expect(
      report.resolutions.map((entry) => [entry.ecosystem, entry.packageName, entry.outcome]),
    ).toEqual([
      ['npm', '@acme/requests', 'converged_retained'],
      ['pip', 'requests', 'single_surviving'],
    ]);
  });

  it('collapses exact duplicate deltas and rejects conflicting duplicate deltas', () => {
    const base = baseInventory([
      coord({ manifest: 'apps/a/package-lock.json', version: '1.0.0' }),
      coord({ manifest: 'apps/b/package-lock.json', version: '2.0.0' }),
    ]);
    const duplicateDelta = makeDelta([
      makeChange({
        manifest: 'apps/a/package-lock.json',
        action: 'removed',
        version: '1.0.0',
        source: 'dependency-review',
      }),
      makeChange({
        manifest: 'apps/a/package-lock.json',
        action: 'removed',
        version: '1.0.0',
        source: 'dependency-review',
      }),
      makeChange({
        manifest: 'apps/a/package-lock.json',
        action: 'added',
        version: '2.0.0',
        source: 'dependency-review',
      }),
    ]);

    const report = analyzeDependencyVersionConvergence(binding, base, duplicateDelta);
    expect(report.summary.deltaChangeCount).toBe(2);
    expect(report.resolutions[0]?.outcome).toBe('converged_retained');

    const conflictingDelta: NormalizedDependencyReviewDelta = {
      validatorVersion: '1.0.0',
      binding,
      complete: true,
      changes: [
        {
          packageName: 'left-pad',
          ecosystem: 'npm',
          manifest: 'apps/a/package-lock.json',
          action: 'added',
          version: '2.0.0',
          source: 'dependency-review',
        },
        {
          packageName: 'left-pad',
          ecosystem: 'npm',
          manifest: 'apps/a/package-lock.json',
          action: 'added',
          version: '3.0.0',
          source: 'dependency-review',
        },
      ],
    };

    expect(() => analyzeDependencyVersionConvergence(binding, base, conflictingDelta)).toThrow(
      DependencyVersionCoexistenceError,
    );
  });

  it('rejects the same manifest carrying multiple versions via existing reconciliation errors', () => {
    const baseWithMultiVersionManifest = baseInventory([
      coord({ manifest: 'apps/web/package-lock.json', version: '1.0.0', source: 'syft' }),
      coord({ manifest: 'apps/web/package-lock.json', version: '2.0.0', source: 'syft' }),
    ]);

    expect(() =>
      analyzeDependencyVersionConvergence(binding, baseWithMultiVersionManifest, makeDelta([])),
    ).toThrow(DependencyVersionCoexistenceError);
    expect(() =>
      analyzeDependencyVersionConvergence(binding, baseWithMultiVersionManifest, makeDelta([])),
    ).toThrow('ambiguous duplicate base dependency coordinate');
  });

  it('marks incomplete base coverage or incomplete delta as inconclusive', () => {
    const base = baseInventory([coord({ version: '1.0.0' })], false);
    const delta = makeDelta([
      makeChange({ manifest: 'missing/package-lock.json', action: 'removed', version: '9.9.9' }),
    ]);

    const incompleteBase = analyzeDependencyVersionConvergence(binding, base, delta);
    expect(incompleteBase.status).toBe('inconclusive');
    expect(incompleteBase.baseComplete).toBe(false);
    expect(incompleteBase.deltaComplete).toBe(true);
    expect(incompleteBase.resolutions).toEqual([]);
    expect(incompleteBase.summary).toEqual({
      baseCoordinateCount: 1,
      headCoordinateCount: null,
      deltaChangeCount: 1,
      resolvedSplitCount: 0,
      convergedRetainedCount: 0,
      singleSurvivingCount: 0,
      retainedWithNewCount: 0,
      replacedByNewCount: 0,
      removedAllCount: 0,
    });

    const incompleteDelta = analyzeDependencyVersionConvergence(
      binding,
      baseInventory([coord()]),
      makeDelta([], false),
    );
    expect(incompleteDelta.status).toBe('inconclusive');
    expect(incompleteDelta.baseComplete).toBe(true);
    expect(incompleteDelta.deltaComplete).toBe(false);
    expect(incompleteDelta.summary.headCoordinateCount).toBeNull();
  });

  it('rejects mismatched revisions and impossible reconciliation errors', () => {
    const otherBinding: DependencyReviewBinding = {
      ...binding,
      headSha: 'c'.repeat(40),
    };

    expect(() =>
      analyzeDependencyVersionConvergence(
        binding,
        baseInventory([], true, otherBinding),
        makeDelta([]),
      ),
    ).toThrow(DependencyVersionCoexistenceError);

    expect(() =>
      analyzeDependencyVersionConvergence(
        binding,
        baseInventory([]),
        makeDelta([], true, otherBinding),
      ),
    ).toThrow(DependencyVersionCoexistenceError);

    expect(() =>
      analyzeDependencyVersionConvergence(
        binding,
        baseInventory([coord({ version: '1.0.0' })]),
        makeDelta([makeChange({ action: 'removed', version: '9.9.9' })]),
      ),
    ).toThrow('impossible removal');
  });

  it('produces identical deterministic output regardless of input ordering', () => {
    const baseItems = [
      coord({ packageName: 'zeta', manifest: 'z/package-lock.json', version: '2.0.0' }),
      coord({ packageName: 'zeta', manifest: 'a/package-lock.json', version: '1.0.0' }),
      coord({ packageName: 'alpha', manifest: 'b/package-lock.json', version: '2.0.0' }),
      coord({ packageName: 'alpha', manifest: 'a/package-lock.json', version: '1.0.0' }),
    ];
    const changes = [
      makeChange({
        packageName: 'zeta',
        manifest: 'a/package-lock.json',
        action: 'removed',
        version: '1.0.0',
      }),
      makeChange({
        packageName: 'zeta',
        manifest: 'm/package-lock.json',
        action: 'added',
        version: '2.0.0',
      }),
      makeChange({
        packageName: 'alpha',
        manifest: 'a/package-lock.json',
        action: 'removed',
        version: '1.0.0',
      }),
      makeChange({
        packageName: 'alpha',
        manifest: 'a/package-lock.json',
        action: 'added',
        version: '2.0.0',
      }),
    ];

    const forward = analyzeDependencyVersionConvergence(
      binding,
      baseInventory(baseItems),
      makeDelta(changes),
    );
    const reversed = analyzeDependencyVersionConvergence(
      binding,
      baseInventory([...baseItems].reverse()),
      makeDelta([...changes].reverse()),
    );

    expect(forward).toEqual(reversed);
  });

  it('ignores non-resolved packages (new splits, unchanged splits, and coordinated upgrades)', () => {
    const base = baseInventory([
      coord({ packageName: 'pkg-upgrade', manifest: 'a/package-lock.json', version: '1.0.0' }),
      coord({ packageName: 'pkg-upgrade', manifest: 'b/package-lock.json', version: '1.0.0' }),
      coord({ packageName: 'pkg-new-split', manifest: 'a/package-lock.json', version: '1.0.0' }),
      coord({ packageName: 'pkg-new-split', manifest: 'b/package-lock.json', version: '1.0.0' }),
      coord({ packageName: 'pkg-unchanged', manifest: 'a/package-lock.json', version: '1.0.0' }),
      coord({ packageName: 'pkg-unchanged', manifest: 'b/package-lock.json', version: '2.0.0' }),
    ]);
    const delta = makeDelta([
      makeChange({
        packageName: 'pkg-upgrade',
        manifest: 'a/package-lock.json',
        action: 'removed',
        version: '1.0.0',
      }),
      makeChange({
        packageName: 'pkg-upgrade',
        manifest: 'a/package-lock.json',
        action: 'added',
        version: '2.0.0',
      }),
      makeChange({
        packageName: 'pkg-upgrade',
        manifest: 'b/package-lock.json',
        action: 'removed',
        version: '1.0.0',
      }),
      makeChange({
        packageName: 'pkg-upgrade',
        manifest: 'b/package-lock.json',
        action: 'added',
        version: '2.0.0',
      }),
      makeChange({
        packageName: 'pkg-new-split',
        manifest: 'b/package-lock.json',
        action: 'removed',
        version: '1.0.0',
      }),
      makeChange({
        packageName: 'pkg-new-split',
        manifest: 'b/package-lock.json',
        action: 'added',
        version: '2.0.0',
      }),
    ]);

    const report = analyzeDependencyVersionConvergence(binding, base, delta);

    expect(report.status).toBe('complete');
    expect(report.resolutions).toEqual([]);
    expect(report.summary.resolvedSplitCount).toBe(0);
  });
});
