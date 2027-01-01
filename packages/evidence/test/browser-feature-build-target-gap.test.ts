import { describe, expect, it } from 'vitest';
import {
  assessBrowserFeatureBuildTargetGap,
  BROWSER_FEATURE_BUILD_TARGET_GAP_VERSION,
  type BuildSnapshot,
} from '../src/browser-feature-build-target-gap.js';

const src = (path: string, line: number) => ({
  repository: 'org_app',
  revision: 'rev-1',
  path,
  line,
});

const legacyTarget = { browser: 'safari', version: '14' };
const modernTarget = { browser: 'chrome', version: '120' };

const baseTable = {
  revision: 'caniuse-2026-01',
  entries: [
    { feature: 'css.grid', ...legacyTarget, support: 'supported' as const },
    { feature: 'css.subgrid', ...legacyTarget, support: 'unsupported' as const },
    { feature: 'css.grid', ...modernTarget, support: 'supported' as const },
    { feature: 'css.subgrid', ...modernTarget, support: 'supported' as const },
  ],
};

const baseBundles = [
  {
    id: 'bundle-legacy',
    requiredFeatures: [{ feature: 'css.grid', source: src('src/legacy.css', 10) }],
  },
  {
    id: 'bundle-modern',
    requiredFeatures: [
      { feature: 'css.grid', source: src('src/modern.css', 5) },
      { feature: 'css.subgrid', source: src('src/modern.css', 12) },
    ],
  },
];

describe('browser-feature-build-target-gap', () => {
  it('detects a legacy browser shifted to the modern bundle and attributes it to routing', () => {
    const before: BuildSnapshot = {
      complete: true,
      versions: [legacyTarget, modernTarget],
      bundles: baseBundles,
      routes: [
        { bundleId: 'bundle-legacy', targets: [legacyTarget] },
        { bundleId: 'bundle-modern', targets: [modernTarget] },
      ],
      table: baseTable,
    };
    const after: BuildSnapshot = {
      ...before,
      routes: [{ bundleId: 'bundle-modern', targets: [legacyTarget, modernTarget] }],
    };

    const result = assessBrowserFeatureBuildTargetGap({ before, after });

    expect(result.provenance).toEqual({
      validatorVersion: BROWSER_FEATURE_BUILD_TARGET_GAP_VERSION,
      checkVersion: '1.0.0',
      tableRevision: { before: 'caniuse-2026-01', after: 'caniuse-2026-01' },
      evidenceLevel: 'static_tool',
    });
    expect(result.comparisonComplete).toBe(true);
    expect(result.absenceClaimAllowed).toBe(true);
    expect(result.regressions).toHaveLength(1);
    expect(result.regressions[0]).toMatchObject({
      target: legacyTarget,
      kind: 'regression',
      attributions: ['routing'],
      inconclusiveReasons: [],
      before: {
        present: true,
        routeOutcome: 'selected',
        bundleId: 'bundle-legacy',
        status: 'supported',
      },
      after: {
        present: true,
        routeOutcome: 'selected',
        bundleId: 'bundle-modern',
        status: 'unsupported',
      },
    });
    expect(result.regressions[0]!.after.lackingFeatures).toEqual([
      {
        feature: 'css.subgrid',
        source: src('src/modern.css', 12),
        target: legacyTarget,
        status: 'unsupported',
        reason: 'table-unsupported',
        flags: [],
      },
    ]);
  });

  it('reports unchanged compatible fallback with no regressions or attributions', () => {
    const snapshot: BuildSnapshot = {
      complete: true,
      versions: [legacyTarget, modernTarget],
      bundles: baseBundles,
      routes: [
        { bundleId: 'bundle-legacy', targets: [legacyTarget] },
        { bundleId: 'bundle-modern', targets: [modernTarget] },
      ],
      table: baseTable,
    };

    const result = assessBrowserFeatureBuildTargetGap({ before: snapshot, after: snapshot });

    expect(result.comparisonComplete).toBe(true);
    expect(result.absenceClaimAllowed).toBe(true);
    expect(result.regressions).toEqual([]);
    expect(result.partial).toEqual([]);
    expect(result.inconclusive).toEqual([]);
    expect(result.targets.map((entry) => ({ target: entry.target, kind: entry.kind }))).toEqual([
      { target: modernTarget, kind: 'unchanged-compatible' },
      { target: legacyTarget, kind: 'unchanged-compatible' },
    ]);
    expect(result.targets.every((entry) => entry.attributions.length === 0)).toBe(true);
  });

  it('makes a missing support row inconclusive and disallows absence claims', () => {
    const before: BuildSnapshot = {
      complete: true,
      versions: [legacyTarget],
      bundles: baseBundles,
      routes: [{ bundleId: 'bundle-legacy', targets: [legacyTarget] }],
      table: baseTable,
    };
    const after: BuildSnapshot = {
      ...before,
      routes: [{ bundleId: 'bundle-modern', targets: [legacyTarget] }],
      table: {
        revision: 'caniuse-2026-01',
        entries: [{ feature: 'css.grid', ...legacyTarget, support: 'supported' }],
      },
    };

    const result = assessBrowserFeatureBuildTargetGap({ before, after });

    expect(result.comparisonComplete).toBe(false);
    expect(result.absenceClaimAllowed).toBe(false);
    expect(result.regressions).toEqual([]);
    expect(result.inconclusive).toHaveLength(1);
    expect(result.inconclusive[0]).toMatchObject({
      target: legacyTarget,
      kind: 'inconclusive',
      inconclusiveReasons: ['missing-support-data'],
      after: {
        bundleId: 'bundle-modern',
        status: 'unknown',
      },
    });
    expect(result.inconclusive[0]!.after.unknownFeatures).toMatchObject([
      { feature: 'css.subgrid', status: 'unknown', reason: 'missing-entry' },
    ]);
  });

  it('marks overlapping routes without a selected winner as inconclusive', () => {
    const before: BuildSnapshot = {
      complete: true,
      versions: [legacyTarget],
      bundles: baseBundles,
      routes: [{ bundleId: 'bundle-legacy', targets: [legacyTarget] }],
      table: baseTable,
    };
    const after: BuildSnapshot = {
      ...before,
      routes: [
        { bundleId: 'bundle-modern', targets: [legacyTarget] },
        { bundleId: 'bundle-legacy', targets: [legacyTarget] },
      ],
    };

    const result = assessBrowserFeatureBuildTargetGap({ before, after });

    expect(result.comparisonComplete).toBe(false);
    expect(result.absenceClaimAllowed).toBe(false);
    expect(result.inconclusive).toHaveLength(1);
    expect(result.inconclusive[0]).toMatchObject({
      target: legacyTarget,
      kind: 'inconclusive',
      attributions: ['routing'],
      inconclusiveReasons: ['ambiguous-route'],
      after: {
        routeOutcome: 'ambiguous',
        bundleId: null,
        matchedBundleIds: ['bundle-legacy', 'bundle-modern'],
        status: null,
      },
    });
  });

  it('selects an explicit higher-priority winner for overlapping routes', () => {
    const before: BuildSnapshot = {
      complete: true,
      versions: [legacyTarget],
      bundles: baseBundles,
      routes: [{ bundleId: 'bundle-legacy', targets: [legacyTarget] }],
      table: baseTable,
    };
    const after: BuildSnapshot = {
      ...before,
      routes: [
        { bundleId: 'bundle-legacy', targets: [legacyTarget], priority: 10 },
        { bundleId: 'bundle-modern', targets: [legacyTarget], priority: 1 },
      ],
    };

    const result = assessBrowserFeatureBuildTargetGap({ before, after });
    expect(result.comparisonComplete).toBe(true);
    expect(result.targets[0]).toMatchObject({
      target: legacyTarget,
      kind: 'unchanged-compatible',
      after: { routeOutcome: 'selected', bundleId: 'bundle-legacy', status: 'supported' },
    });
  });

  it('keeps partial support and flagged entries separate from definite regressions', () => {
    const tableWithPartial = {
      revision: 'caniuse-2026-01',
      entries: [
        { feature: 'css.grid', ...legacyTarget, support: 'supported' as const },
        {
          feature: 'css.subgrid',
          ...legacyTarget,
          support: 'supported' as const,
          flags: ['experimental-flag'],
        },
      ],
    };
    const before: BuildSnapshot = {
      complete: true,
      versions: [legacyTarget],
      bundles: baseBundles,
      routes: [{ bundleId: 'bundle-legacy', targets: [legacyTarget] }],
      table: tableWithPartial,
    };
    const after: BuildSnapshot = {
      ...before,
      routes: [{ bundleId: 'bundle-modern', targets: [legacyTarget] }],
    };

    const result = assessBrowserFeatureBuildTargetGap({ before, after });

    expect(result.comparisonComplete).toBe(true);
    expect(result.regressions).toEqual([]);
    expect(result.partial).toHaveLength(1);
    expect(result.partial[0]).toMatchObject({
      target: legacyTarget,
      kind: 'partial',
      attributions: ['routing'],
      inconclusiveReasons: ['partial-support'],
      after: {
        bundleId: 'bundle-modern',
        status: 'partial',
      },
    });
    expect(result.partial[0]!.after.partialFeatures).toMatchObject([
      {
        feature: 'css.subgrid',
        status: 'partial',
        reason: 'support-flags',
        flags: ['experimental-flag'],
      },
    ]);
  });

  it('produces identical diagnostics for reordered and duplicated version inventories', () => {
    const beforeA: BuildSnapshot = {
      complete: true,
      versions: [legacyTarget, modernTarget],
      bundles: baseBundles,
      routes: [
        { bundleId: 'bundle-legacy', targets: [legacyTarget] },
        { bundleId: 'bundle-modern', targets: [modernTarget] },
      ],
      table: baseTable,
    };
    const afterA: BuildSnapshot = {
      ...beforeA,
      routes: [{ bundleId: 'bundle-modern', targets: [legacyTarget, modernTarget] }],
    };

    const beforeB: BuildSnapshot = {
      ...beforeA,
      versions: [modernTarget, legacyTarget, legacyTarget],
    };
    const afterB: BuildSnapshot = {
      ...afterA,
      versions: [modernTarget, modernTarget, legacyTarget],
    };

    expect(assessBrowserFeatureBuildTargetGap({ before: beforeB, after: afterB })).toEqual(
      assessBrowserFeatureBuildTargetGap({ before: beforeA, after: afterA }),
    );
  });

  it('attributes changes to requirements and support data when routing is unchanged', () => {
    const before: BuildSnapshot = {
      complete: true,
      versions: [legacyTarget],
      bundles: baseBundles,
      routes: [{ bundleId: 'bundle-legacy', targets: [legacyTarget] }],
      table: baseTable,
    };

    const requirementsAfter: BuildSnapshot = {
      ...before,
      bundles: [
        {
          id: 'bundle-legacy',
          requiredFeatures: [
            { feature: 'css.grid', source: src('src/legacy.css', 10) },
            { feature: 'css.subgrid', source: src('src/legacy.css', 18) },
          ],
        },
        baseBundles[1]!,
      ],
    };
    const reqResult = assessBrowserFeatureBuildTargetGap({ before, after: requirementsAfter });
    expect(reqResult.regressions[0]?.attributions).toEqual(['requirements']);

    const supportAfter: BuildSnapshot = {
      ...before,
      table: {
        revision: 'caniuse-2026-02',
        entries: [{ feature: 'css.grid', ...legacyTarget, support: 'unsupported' }],
      },
    };
    const supportResult = assessBrowserFeatureBuildTargetGap({ before, after: supportAfter });
    expect(supportResult.regressions[0]?.attributions).toEqual(['support-data']);
  });

  it('marks incomplete snapshots inconclusive and rejects invalid inputs', () => {
    const incomplete: BuildSnapshot = {
      complete: false,
      versions: [legacyTarget],
      bundles: baseBundles,
      routes: [{ bundleId: 'bundle-legacy', targets: [legacyTarget] }],
      table: baseTable,
    };
    const result = assessBrowserFeatureBuildTargetGap({ before: incomplete, after: incomplete });
    expect(result.comparisonComplete).toBe(false);
    expect(result.absenceClaimAllowed).toBe(false);
    expect(result.inconclusive[0]?.inconclusiveReasons).toEqual(['incomplete-snapshot']);

    expect(() =>
      assessBrowserFeatureBuildTargetGap({
        before: {
          ...incomplete,
          complete: true,
          routes: [{ bundleId: 'missing-bundle', targets: [legacyTarget] }],
        },
        after: { ...incomplete, complete: true },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      assessBrowserFeatureBuildTargetGap({
        before: {
          ...incomplete,
          complete: true,
          bundles: [baseBundles[0]!, baseBundles[0]!],
        },
        after: { ...incomplete, complete: true },
      }),
    ).toThrow('invalid normalized input');
  });
});
