import { describe, expect, it } from 'vitest';
import {
  normalizeDependencyReviewDelta,
  type DependencyReviewBinding,
  type DependencyReviewChange,
  type NormalizedDependencyReviewDelta,
} from '../src/dependency-review-delta.js';
import {
  analyzeDependencyVersionCoexistence,
  DEPENDENCY_VERSION_COEXISTENCE_VERSION,
  DependencyVersionCoexistenceError,
  type DependencyBaseInventory,
  type DependencyCoordinate,
} from '../src/dependency-version-coexistence.js';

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

describe('analyzeDependencyVersionCoexistence', () => {
  it('does not flag a coordinated upgrade across all manifests as a split', () => {
    const base = baseInventory([
      coord({ manifest: 'apps/web/package-lock.json', version: '1.0.0' }),
      coord({ manifest: 'apps/api/package-lock.json', version: '1.0.0' }),
    ]);
    const delta = makeDelta([
      makeChange({ manifest: 'apps/web/package-lock.json', action: 'removed', version: '1.0.0' }),
      makeChange({ manifest: 'apps/web/package-lock.json', action: 'added', version: '2.0.0' }),
      makeChange({ manifest: 'apps/api/package-lock.json', action: 'removed', version: '1.0.0' }),
      makeChange({ manifest: 'apps/api/package-lock.json', action: 'added', version: '2.0.0' }),
    ]);

    const report = analyzeDependencyVersionCoexistence(binding, base, delta);

    expect(report.analyzerVersion).toBe(DEPENDENCY_VERSION_COEXISTENCE_VERSION);
    expect(report.evidenceLevel).toBe('static_tool');
    expect(report.status).toBe('complete');
    expect(report.newSplits).toEqual([]);
    expect(report.resolvedSplits).toEqual([]);
    expect(report.unchangedSplits).toEqual([]);
    expect(report.summary).toEqual({
      baseCoordinateCount: 2,
      headCoordinateCount: 2,
      deltaChangeCount: 4,
      newSplitCount: 0,
      resolvedSplitCount: 0,
      unchangedSplitCount: 0,
    });
    expect(report.disclaimers.length).toBeGreaterThan(0);
    expect(Object.isFrozen(report)).toBe(true);
  });

  it('reports a new split when one manifest lags behind an upgrade', () => {
    const base = baseInventory([
      coord({ manifest: 'apps/web/package-lock.json', version: '1.0.0', source: 'syft' }),
      coord({ manifest: 'apps/api/package-lock.json', version: '1.0.0', source: 'trivy-fs' }),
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

    const report = analyzeDependencyVersionCoexistence(binding, base, delta);

    expect(report.status).toBe('complete');
    expect(report.resolvedSplits).toEqual([]);
    expect(report.unchangedSplits).toEqual([]);
    expect(report.newSplits).toEqual([
      {
        ecosystem: 'npm',
        packageName: 'left-pad',
        status: 'new_split',
        baseVersions: ['1.0.0'],
        headVersions: ['1.0.0', '2.0.0'],
        baseOccurrences: [
          { version: '1.0.0', manifest: 'apps/api/package-lock.json', source: 'trivy-fs' },
          { version: '1.0.0', manifest: 'apps/web/package-lock.json', source: 'syft' },
        ],
        headOccurrences: [
          { version: '1.0.0', manifest: 'apps/api/package-lock.json', source: 'trivy-fs' },
          { version: '2.0.0', manifest: 'apps/web/package-lock.json', source: 'dependency-review' },
        ],
      },
    ]);
  });

  it('reports resolved splits and unchanged splits separately from new splits', () => {
    const base = baseInventory([
      // Resolved split: converging from 1.0.0 + 2.0.0 to 2.0.0
      coord({ packageName: 'pkg-resolved', manifest: 'a/package-lock.json', version: '1.0.0' }),
      coord({ packageName: 'pkg-resolved', manifest: 'b/package-lock.json', version: '2.0.0' }),
      // Unchanged split: stays at 1.0.0 + 2.0.0
      coord({ packageName: 'pkg-unchanged', manifest: 'a/package-lock.json', version: '1.0.0' }),
      coord({ packageName: 'pkg-unchanged', manifest: 'b/package-lock.json', version: '2.0.0' }),
      // New split: single 1.0.0 adds a second manifest at 2.0.0
      coord({ packageName: 'pkg-new', manifest: 'a/package-lock.json', version: '1.0.0' }),
    ]);
    const delta = makeDelta([
      makeChange({
        packageName: 'pkg-resolved',
        manifest: 'a/package-lock.json',
        action: 'removed',
        version: '1.0.0',
      }),
      makeChange({
        packageName: 'pkg-resolved',
        manifest: 'a/package-lock.json',
        action: 'added',
        version: '2.0.0',
      }),
      makeChange({
        packageName: 'pkg-new',
        manifest: 'b/package-lock.json',
        action: 'added',
        version: '2.0.0',
      }),
    ]);

    const report = analyzeDependencyVersionCoexistence(binding, base, delta);

    expect(report.newSplits.map((e) => e.packageName)).toEqual(['pkg-new']);
    expect(report.resolvedSplits.map((e) => e.packageName)).toEqual(['pkg-resolved']);
    expect(report.unchangedSplits.map((e) => e.packageName)).toEqual(['pkg-unchanged']);
    expect(report.summary).toMatchObject({
      newSplitCount: 1,
      resolvedSplitCount: 1,
      unchangedSplitCount: 1,
    });
  });

  it('tracks scoped package names accurately', () => {
    const base = baseInventory([
      coord({ packageName: '@acme/sdk', manifest: 'apps/web/package-lock.json', version: '1.2.0' }),
      coord({ packageName: '@acme/sdk', manifest: 'apps/api/package-lock.json', version: '1.2.0' }),
    ]);
    const delta = makeDelta([
      makeChange({
        packageName: '@acme/sdk',
        manifest: 'apps/api/package-lock.json',
        action: 'removed',
        version: '1.2.0',
      }),
      makeChange({
        packageName: '@acme/sdk',
        manifest: 'apps/api/package-lock.json',
        action: 'added',
        version: '1.3.0',
      }),
    ]);

    const report = analyzeDependencyVersionCoexistence(binding, base, delta);

    expect(report.newSplits).toHaveLength(1);
    expect(report.newSplits[0]?.packageName).toBe('@acme/sdk');
    expect(report.newSplits[0]?.headVersions).toEqual(['1.2.0', '1.3.0']);
  });

  it('keeps equal package names in different ecosystems distinct', () => {
    const base = baseInventory([
      coord({
        ecosystem: 'npm',
        packageName: 'requests',
        manifest: 'web/package-lock.json',
        version: '1.0.0',
      }),
      coord({
        ecosystem: 'pip',
        packageName: 'requests',
        manifest: 'service/requirements.txt',
        version: '2.31.0',
      }),
    ]);
    const delta = makeDelta([]);

    const report = analyzeDependencyVersionCoexistence(binding, base, delta);

    expect(report.newSplits).toEqual([]);
    expect(report.resolvedSplits).toEqual([]);
    expect(report.unchangedSplits).toEqual([]);
  });

  it('compares exact version strings without inferring compatibility', () => {
    const base = baseInventory([
      coord({ manifest: 'a/package-lock.json', version: '1.0.0' }),
      coord({ manifest: 'b/package-lock.json', version: '1.0.0' }),
    ]);
    const delta = makeDelta([
      makeChange({ manifest: 'b/package-lock.json', action: 'removed', version: '1.0.0' }),
      makeChange({ manifest: 'b/package-lock.json', action: 'added', version: '1.0.0-rc.1' }),
    ]);

    const report = analyzeDependencyVersionCoexistence(binding, base, delta);

    expect(report.newSplits).toHaveLength(1);
    expect(report.newSplits[0]?.headVersions).toEqual(['1.0.0', '1.0.0-rc.1']);
  });

  it('retains source attribution across multiple sources and collapses exact duplicates', () => {
    const base = baseInventory([
      coord({ manifest: 'a/package-lock.json', version: '1.0.0', source: 'osv-scanner' }),
      coord({ manifest: 'a/package-lock.json', version: '1.0.0', source: 'osv-scanner' }),
      coord({ manifest: 'b/package-lock.json', version: '2.0.0', source: 'trivy-fs' }),
    ]);
    const delta = makeDelta([
      makeChange({
        manifest: 'c/package-lock.json',
        action: 'added',
        version: '3.0.0',
        source: 'dependency-review',
      }),
    ]);

    const report = analyzeDependencyVersionCoexistence(binding, base, delta);

    expect(report.summary.baseCoordinateCount).toBe(2);
    expect(report.summary.headCoordinateCount).toBe(3);
    expect(report.unchangedSplits[0]?.headOccurrences).toEqual([
      { version: '1.0.0', manifest: 'a/package-lock.json', source: 'osv-scanner' },
      { version: '2.0.0', manifest: 'b/package-lock.json', source: 'trivy-fs' },
      { version: '3.0.0', manifest: 'c/package-lock.json', source: 'dependency-review' },
    ]);
  });

  it('produces identical output for reordered base inventory and delta changes', () => {
    const baseItems = [
      coord({ manifest: 'a/package-lock.json', version: '1.0.0', source: 'syft' }),
      coord({ manifest: 'b/package-lock.json', version: '1.0.0', source: 'trivy-fs' }),
      coord({ packageName: '@scope/z', manifest: 'c/package-lock.json', version: '4.0.0' }),
    ];
    const changes = [
      makeChange({ manifest: 'a/package-lock.json', action: 'removed', version: '1.0.0' }),
      makeChange({ manifest: 'a/package-lock.json', action: 'added', version: '2.0.0' }),
      makeChange({
        packageName: '@scope/z',
        manifest: 'd/package-lock.json',
        action: 'added',
        version: '5.0.0',
      }),
    ];

    const forward = analyzeDependencyVersionCoexistence(
      binding,
      baseInventory(baseItems),
      makeDelta(changes),
    );
    const reversed = analyzeDependencyVersionCoexistence(
      binding,
      baseInventory([...baseItems].reverse()),
      makeDelta([...changes].reverse()),
    );

    expect(forward).toEqual(reversed);
  });

  it('marks incomplete base inventory or delta as inconclusive without false split claims', () => {
    const base = baseInventory([coord()], false);
    const delta = makeDelta([
      makeChange({ manifest: 'missing/package-lock.json', action: 'removed', version: '9.9.9' }),
    ]);

    const incompleteBaseReport = analyzeDependencyVersionCoexistence(binding, base, delta);
    expect(incompleteBaseReport.status).toBe('inconclusive');
    expect(incompleteBaseReport.baseComplete).toBe(false);
    expect(incompleteBaseReport.deltaComplete).toBe(true);
    expect(incompleteBaseReport.newSplits).toEqual([]);
    expect(incompleteBaseReport.resolvedSplits).toEqual([]);
    expect(incompleteBaseReport.unchangedSplits).toEqual([]);
    expect(incompleteBaseReport.summary.headCoordinateCount).toBeNull();

    const incompleteDeltaReport = analyzeDependencyVersionCoexistence(
      binding,
      baseInventory([coord()]),
      makeDelta([], false),
    );
    expect(incompleteDeltaReport.status).toBe('inconclusive');
    expect(incompleteDeltaReport.baseComplete).toBe(true);
    expect(incompleteDeltaReport.deltaComplete).toBe(false);
    expect(incompleteDeltaReport.summary.headCoordinateCount).toBeNull();
  });

  it('rejects impossible removals and conflicting additions', () => {
    const base = baseInventory([coord({ version: '1.0.0' })]);

    // Missing coordinate
    expect(() =>
      analyzeDependencyVersionCoexistence(
        binding,
        base,
        makeDelta([
          makeChange({ manifest: 'other/package-lock.json', action: 'removed', version: '1.0.0' }),
        ]),
      ),
    ).toThrow(DependencyVersionCoexistenceError);

    // Wrong version
    expect(() =>
      analyzeDependencyVersionCoexistence(
        binding,
        base,
        makeDelta([makeChange({ action: 'removed', version: '9.9.9' })]),
      ),
    ).toThrow('impossible removal');

    // Addition without removing existing coordinate at same manifest
    expect(() =>
      analyzeDependencyVersionCoexistence(
        binding,
        base,
        makeDelta([makeChange({ action: 'added', version: '2.0.0' })]),
      ),
    ).toThrow('impossible addition');
  });

  it('rejects ambiguous duplicate base coordinates and conflicting delta entries', () => {
    // Different version for same manifest coordinate
    expect(() =>
      analyzeDependencyVersionCoexistence(
        binding,
        baseInventory([coord({ version: '1.0.0' }), coord({ version: '2.0.0' })]),
        makeDelta([]),
      ),
    ).toThrow('ambiguous duplicate');

    // Different source for same manifest coordinate
    expect(() =>
      analyzeDependencyVersionCoexistence(
        binding,
        baseInventory([coord({ source: 'syft' }), coord({ source: 'trivy-fs' })]),
        makeDelta([]),
      ),
    ).toThrow('ambiguous duplicate');

    // Hand-crafted conflicting delta bypassing normalizer
    const conflictingDelta: NormalizedDependencyReviewDelta = {
      validatorVersion: '1.0.0',
      binding,
      complete: true,
      changes: [
        {
          packageName: 'left-pad',
          ecosystem: 'npm',
          manifest: 'apps/web/package-lock.json',
          action: 'added',
          version: '2.0.0',
          source: 'dependency-review',
        },
        {
          packageName: 'left-pad',
          ecosystem: 'npm',
          manifest: 'apps/web/package-lock.json',
          action: 'added',
          version: '3.0.0',
          source: 'dependency-review',
        },
      ],
    };

    expect(() =>
      analyzeDependencyVersionCoexistence(binding, baseInventory([]), conflictingDelta),
    ).toThrow('ambiguous duplicate');
  });

  it('rejects mismatched bindings, unsafe manifest paths, and oversized inputs', () => {
    const staleBinding = { ...binding, headSha: 'c'.repeat(40) };

    expect(() =>
      analyzeDependencyVersionCoexistence(
        binding,
        baseInventory([], true, staleBinding),
        makeDelta([]),
      ),
    ).toThrow(DependencyVersionCoexistenceError);

    expect(() =>
      analyzeDependencyVersionCoexistence(
        binding,
        baseInventory([]),
        makeDelta([], true, staleBinding),
      ),
    ).toThrow(DependencyVersionCoexistenceError);

    for (const badManifest of [
      '../package-lock.json',
      '/abs/package-lock.json',
      'a\\b/package-lock.json',
    ]) {
      expect(() =>
        analyzeDependencyVersionCoexistence(
          binding,
          baseInventory([coord({ manifest: badManifest })]),
          makeDelta([]),
        ),
      ).toThrow(DependencyVersionCoexistenceError);
    }

    expect(() =>
      analyzeDependencyVersionCoexistence(
        binding,
        baseInventory(Array(10_001).fill(coord())),
        makeDelta([]),
      ),
    ).toThrow(DependencyVersionCoexistenceError);
  });
});
