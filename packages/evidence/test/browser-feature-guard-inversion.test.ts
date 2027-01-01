import { describe, expect, it } from 'vitest';
import {
  BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportSource,
} from '../src/browser-support-check.js';
import {
  BROWSER_FEATURE_GUARD_INVERSION_VERSION,
  findBrowserFeatureGuardInversions,
  type BrowserFeatureGuardInversionInput,
  type GuardedFeatureUsage,
} from '../src/browser-feature-guard-inversion.js';

const source = (revision: string, path: string, line: number): BrowserSupportSource => ({
  repository: 'org-app',
  revision,
  path,
  line,
});

const chrome90 = { browser: 'chrome', version: '90' };
const chrome97 = { browser: 'chrome', version: '97' };
const chrome98 = { browser: 'chrome', version: '98' };
const chrome98Dot0 = { browser: 'chrome', version: '98.0' };
const safari153 = { browser: 'safari', version: '15.3' };
const safari154 = { browser: 'safari', version: '15.4' };

const run = (value: unknown) =>
  findBrowserFeatureGuardInversions(value as BrowserFeatureGuardInversionInput);

describe('browser feature guard inversion', () => {
  it('identifies targets newly reaching an unsupported usage on opposite guard polarity', () => {
    const beforeUsage: GuardedFeatureUsage = {
      id: 'clone-call',
      feature: 'api.structuredClone',
      source: source('base123', 'src/clone.ts', 12),
      guard: { feature: 'api.structuredClone', polarity: 'positive', branch: 'then' },
    };
    const afterUsage: GuardedFeatureUsage = {
      id: 'clone-call',
      feature: 'api.structuredClone',
      source: source('head456', 'src/clone.ts', 12),
      guard: { feature: 'api.structuredClone', polarity: 'negative', branch: 'then' },
    };
    const input: BrowserFeatureGuardInversionInput = {
      before: [beforeUsage],
      after: [afterUsage],
      targets: [chrome90, chrome98],
      table: {
        revision: 'caniuse-2026-01',
        entries: [
          { feature: 'api.structuredClone', ...chrome90, support: 'unsupported' },
          { feature: 'api.structuredClone', ...chrome98, support: 'supported' },
        ],
      },
    };
    const snapshot = structuredClone(input);

    const result = findBrowserFeatureGuardInversions(input);

    expect(input).toEqual(snapshot);
    expect(result.provenance).toEqual({
      validatorVersion: BROWSER_FEATURE_GUARD_INVERSION_VERSION,
      checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
      tableRevision: 'caniuse-2026-01',
      tableRevisionMatches: true,
      evidenceLevel: 'static_tool',
    });
    expect(result.newlyReachedUnsupported).toEqual([
      {
        id: 'clone-call',
        feature: 'api.structuredClone',
        source: source('head456', 'src/clone.ts', 12),
        beforeSource: source('base123', 'src/clone.ts', 12),
        target: chrome90,
        tableRevision: 'caniuse-2026-01',
        usageStatus: 'unsupported',
        usageReason: 'table-unsupported',
        usageFlags: [],
        beforeGuard: {
          feature: 'api.structuredClone',
          polarity: 'positive',
          branch: 'then',
          status: 'unsupported',
          reason: 'table-unsupported',
          flags: [],
          reachability: 'unreachable',
        },
        afterGuard: {
          feature: 'api.structuredClone',
          polarity: 'negative',
          branch: 'then',
          status: 'unsupported',
          reason: 'table-unsupported',
          flags: [],
          reachability: 'reachable',
        },
        reason: 'table-unsupported',
      },
    ]);
    expect(result.unchangedUnsupported).toEqual([]);
    expect(result.indeterminate).toEqual([]);
    expect(result.unaffected).toMatchObject([
      {
        id: 'clone-call',
        target: chrome98,
        beforeGuard: { reachability: 'reachable' },
        afterGuard: { reachability: 'unreachable' },
      },
    ]);
  });

  it('detects inversion when a negative guard flips to positive for a usage in the else branch', () => {
    const result = findBrowserFeatureGuardInversions({
      before: [
        {
          id: 'clone-else',
          feature: 'api.structuredClone',
          source: source('base', 'src/clone.ts', 18),
          guard: { feature: 'api.structuredClone', polarity: 'negative', branch: 'else' },
        },
      ],
      after: [
        {
          id: 'clone-else',
          feature: 'api.structuredClone',
          source: source('head', 'src/clone.ts', 18),
          guard: { feature: 'api.structuredClone', polarity: 'positive', branch: 'else' },
        },
      ],
      targets: [safari153, safari154],
      table: {
        revision: 'caniuse-2026-02',
        entries: [
          { feature: 'api.structuredClone', ...safari153, support: 'unsupported' },
          { feature: 'api.structuredClone', ...safari154, support: 'supported' },
        ],
      },
    });

    expect(result.newlyReachedUnsupported).toMatchObject([
      {
        id: 'clone-else',
        target: safari153,
        tableRevision: 'caniuse-2026-02',
        beforeGuard: { polarity: 'negative', branch: 'else', reachability: 'unreachable' },
        afterGuard: { polarity: 'positive', branch: 'else', reachability: 'reachable' },
      },
    ]);
    expect(result.unaffected).toMatchObject([
      {
        id: 'clone-else',
        target: safari154,
        beforeGuard: { reachability: 'reachable' },
        afterGuard: { reachability: 'unreachable' },
      },
    ]);
  });

  it('detects branch swaps into and out of the else branch and treats double inversions as unaffected', () => {
    const result = findBrowserFeatureGuardInversions({
      before: [
        {
          id: 'swap-to-else',
          feature: 'api.popover',
          source: source('base', 'src/dialog.ts', 10),
          guard: { feature: 'api.popover', polarity: 'positive', branch: 'then' },
        },
        {
          id: 'swap-from-else',
          feature: 'api.popover',
          source: source('base', 'src/dialog.ts', 25),
          guard: { feature: 'api.popover', polarity: 'negative', branch: 'else' },
        },
        {
          id: 'double-inversion',
          feature: 'api.popover',
          source: source('base', 'src/dialog.ts', 40),
          guard: { feature: 'api.popover', polarity: 'positive', branch: 'then' },
        },
        {
          id: 'newly-guarded',
          feature: 'api.popover',
          source: source('base', 'src/dialog.ts', 55),
          guard: { feature: 'api.popover', polarity: 'positive', branch: 'else' },
        },
      ],
      after: [
        {
          id: 'swap-to-else',
          feature: 'api.popover',
          source: source('head', 'src/dialog.ts', 14),
          guard: { feature: 'api.popover', polarity: 'positive', branch: 'else' },
        },
        {
          id: 'swap-from-else',
          feature: 'api.popover',
          source: source('head', 'src/dialog.ts', 21),
          guard: { feature: 'api.popover', polarity: 'negative', branch: 'then' },
        },
        {
          id: 'double-inversion',
          feature: 'api.popover',
          source: source('head', 'src/dialog.ts', 42),
          guard: { feature: 'api.popover', polarity: 'negative', branch: 'else' },
        },
        {
          id: 'newly-guarded',
          feature: 'api.popover',
          source: source('head', 'src/dialog.ts', 51),
          guard: { feature: 'api.popover', polarity: 'positive', branch: 'then' },
        },
      ],
      targets: [chrome90],
      table: {
        revision: 'caniuse-2026-03',
        entries: [{ feature: 'api.popover', ...chrome90, support: 'unsupported' }],
      },
    });

    expect(result.newlyReachedUnsupported.map((entry) => entry.id)).toEqual([
      'swap-from-else',
      'swap-to-else',
    ]);
    expect(result.newlyReachedUnsupported[1]).toMatchObject({
      id: 'swap-to-else',
      source: source('head', 'src/dialog.ts', 14),
      beforeSource: source('base', 'src/dialog.ts', 10),
      beforeGuard: { branch: 'then', reachability: 'unreachable' },
      afterGuard: { branch: 'else', reachability: 'reachable' },
    });
    expect(result.unaffected.map((entry) => entry.id)).toEqual([
      'double-inversion',
      'newly-guarded',
    ]);
    expect(result.unchangedUnsupported).toEqual([]);
    expect(result.indeterminate).toEqual([]);
  });

  it('keeps unchanged supported and unsupported fallbacks out of newlyReachedUnsupported', () => {
    const result = findBrowserFeatureGuardInversions({
      before: [
        {
          id: 'supported-fallback-static',
          feature: 'api.legacyClone',
          source: source('base', 'src/clone.ts', 20),
          guard: { feature: 'api.structuredClone', polarity: 'positive', branch: 'else' },
        },
        {
          id: 'supported-fallback-rewritten',
          feature: 'api.legacyClone',
          source: source('base', 'src/clone.ts', 30),
          guard: { feature: 'api.structuredClone', polarity: 'positive', branch: 'else' },
        },
        {
          id: 'unsupported-fallback-unchanged',
          feature: 'api.oldPolyfill',
          source: source('base', 'src/clone.ts', 40),
          guard: { feature: 'api.structuredClone', polarity: 'positive', branch: 'else' },
        },
      ],
      after: [
        {
          id: 'supported-fallback-static',
          feature: 'api.legacyClone',
          source: source('head', 'src/clone.ts', 20),
          guard: { feature: 'api.structuredClone', polarity: 'positive', branch: 'else' },
        },
        {
          id: 'supported-fallback-rewritten',
          feature: 'api.legacyClone',
          source: source('head', 'src/clone.ts', 28),
          guard: { feature: 'api.structuredClone', polarity: 'negative', branch: 'then' },
        },
        {
          id: 'unsupported-fallback-unchanged',
          feature: 'api.oldPolyfill',
          source: source('head', 'src/clone.ts', 38),
          guard: { feature: 'api.structuredClone', polarity: 'negative', branch: 'then' },
        },
      ],
      targets: [chrome90, chrome98],
      table: {
        revision: 'caniuse-2026-04',
        entries: [
          { feature: 'api.structuredClone', ...chrome90, support: 'unsupported' },
          { feature: 'api.structuredClone', ...chrome98, support: 'supported' },
          { feature: 'api.legacyClone', ...chrome90, support: 'supported' },
          { feature: 'api.legacyClone', ...chrome98, support: 'supported' },
          { feature: 'api.oldPolyfill', ...chrome90, support: 'unsupported' },
          { feature: 'api.oldPolyfill', ...chrome98, support: 'supported' },
        ],
      },
    });

    expect(result.newlyReachedUnsupported).toEqual([]);
    expect(result.indeterminate).toEqual([]);
    expect(result.unchangedUnsupported).toMatchObject([
      {
        id: 'unsupported-fallback-unchanged',
        feature: 'api.oldPolyfill',
        target: chrome90,
        usageStatus: 'unsupported',
        beforeGuard: { reachability: 'reachable' },
        afterGuard: { reachability: 'reachable' },
      },
    ]);
    expect(result.unaffected.map((entry) => [entry.id, entry.target?.version])).toEqual([
      ['supported-fallback-rewritten', '90'],
      ['supported-fallback-rewritten', '98'],
      ['supported-fallback-static', '90'],
      ['supported-fallback-static', '98'],
      ['unsupported-fallback-unchanged', '98'],
    ]);
  });

  it('evaluates multiple target versions independently without numeric coercion and handles missing entries', () => {
    const result = findBrowserFeatureGuardInversions({
      before: [
        {
          id: 'u1',
          feature: 'api.structuredClone',
          source: source('base', 'src/clone.ts', 5),
          guard: { feature: 'api.structuredClone', polarity: 'positive', branch: 'then' },
        },
      ],
      after: [
        {
          id: 'u1',
          feature: 'api.structuredClone',
          source: source('head', 'src/clone.ts', 9),
          guard: { feature: 'api.structuredClone', polarity: 'positive', branch: 'else' },
        },
      ],
      targets: [chrome98Dot0, safari153, chrome98, chrome90, safari154, chrome90],
      table: {
        revision: 'caniuse-2026-05',
        entries: [
          { feature: 'api.structuredClone', ...chrome90, support: 'unsupported' },
          { feature: 'api.structuredClone', ...chrome98, support: 'supported' },
          { feature: 'api.structuredClone', ...safari153, support: 'unsupported' },
          { feature: 'api.structuredClone', ...safari154, support: 'supported' },
        ],
      },
    });

    expect(result.newlyReachedUnsupported.map((entry) => entry.target)).toEqual([
      chrome90,
      safari153,
    ]);
    expect(result.unaffected.map((entry) => entry.target)).toEqual([chrome98, safari154]);
    expect(result.indeterminate).toMatchObject([
      {
        id: 'u1',
        target: chrome98Dot0,
        reason: 'missing-entry',
        beforeGuard: { status: 'unknown', reason: 'missing-entry', reachability: 'indeterminate' },
        afterGuard: { status: 'unknown', reason: 'missing-entry', reachability: 'indeterminate' },
      },
    ]);
  });

  it('treats partial support and optional flag support as indeterminate rather than unconditional', () => {
    const result = findBrowserFeatureGuardInversions({
      before: [
        {
          id: 'partial-guard',
          feature: 'api.subgrid',
          source: source('base', 'src/grid.ts', 3),
          guard: { feature: 'api.subgrid', polarity: 'positive', branch: 'then' },
        },
        {
          id: 'flagged-guard',
          feature: 'api.webgpu',
          source: source('base', 'src/gpu.ts', 7),
          guard: { feature: 'api.webgpu', polarity: 'positive', branch: 'then' },
        },
        {
          id: 'flagged-usage-under-definite-guard',
          feature: 'api.webgpu',
          source: source('base', 'src/gpu.ts', 15),
          guard: { feature: 'api.definiteGuard', polarity: 'positive', branch: 'then' },
        },
      ],
      after: [
        {
          id: 'partial-guard',
          feature: 'api.subgrid',
          source: source('head', 'src/grid.ts', 3),
          guard: { feature: 'api.subgrid', polarity: 'negative', branch: 'then' },
        },
        {
          id: 'flagged-guard',
          feature: 'api.webgpu',
          source: source('head', 'src/gpu.ts', 7),
          guard: { feature: 'api.webgpu', polarity: 'negative', branch: 'then' },
        },
        {
          id: 'flagged-usage-under-definite-guard',
          feature: 'api.webgpu',
          source: source('head', 'src/gpu.ts', 19),
          guard: { feature: 'api.definiteGuard', polarity: 'positive', branch: 'else' },
        },
      ],
      targets: [chrome97],
      table: {
        revision: 'caniuse-2026-06',
        entries: [
          { feature: 'api.subgrid', ...chrome97, support: 'partial' },
          {
            feature: 'api.webgpu',
            ...chrome97,
            support: 'supported',
            flags: ['enable-unsafe-webgpu'],
          },
          { feature: 'api.definiteGuard', ...chrome97, support: 'unsupported' },
        ],
      },
    });

    expect(result.newlyReachedUnsupported).toEqual([]);
    expect(result.unchangedUnsupported).toEqual([]);
    expect(result.unaffected).toEqual([]);
    expect(result.indeterminate).toMatchObject([
      {
        id: 'flagged-guard',
        reason: 'support-flags',
        beforeGuard: {
          status: 'partial',
          reason: 'support-flags',
          flags: ['enable-unsafe-webgpu'],
          reachability: 'indeterminate',
        },
        afterGuard: {
          status: 'partial',
          reason: 'support-flags',
          flags: ['enable-unsafe-webgpu'],
          reachability: 'indeterminate',
        },
      },
      {
        id: 'flagged-usage-under-definite-guard',
        usageStatus: 'partial',
        usageReason: 'support-flags',
        usageFlags: ['enable-unsafe-webgpu'],
        beforeGuard: { reachability: 'unreachable' },
        afterGuard: { reachability: 'reachable' },
        reason: 'support-flags',
      },
      {
        id: 'partial-guard',
        reason: 'table-partial',
        beforeGuard: { status: 'partial', reason: 'table-partial', reachability: 'indeterminate' },
        afterGuard: { status: 'partial', reason: 'table-partial', reachability: 'indeterminate' },
      },
    ]);
  });

  it('keeps contradictory rows indeterminate while allowing identical duplicate rows', () => {
    const result = findBrowserFeatureGuardInversions({
      before: [
        {
          id: 'conflict-support',
          feature: 'api.a',
          source: source('base', 'src/a.ts', 1),
          guard: { feature: 'api.a', polarity: 'positive', branch: 'then' },
        },
        {
          id: 'conflict-flags',
          feature: 'api.b',
          source: source('base', 'src/b.ts', 1),
          guard: { feature: 'api.b', polarity: 'positive', branch: 'then' },
        },
        {
          id: 'conflict-usage-only',
          feature: 'api.c',
          source: source('base', 'src/c.ts', 1),
          guard: { feature: 'api.dup', polarity: 'positive', branch: 'then' },
        },
        {
          id: 'identical-duplicate',
          feature: 'api.dup',
          source: source('base', 'src/d.ts', 1),
          guard: { feature: 'api.dup', polarity: 'positive', branch: 'then' },
        },
      ],
      after: [
        {
          id: 'conflict-support',
          feature: 'api.a',
          source: source('head', 'src/a.ts', 1),
          guard: { feature: 'api.a', polarity: 'negative', branch: 'then' },
        },
        {
          id: 'conflict-flags',
          feature: 'api.b',
          source: source('head', 'src/b.ts', 1),
          guard: { feature: 'api.b', polarity: 'negative', branch: 'then' },
        },
        {
          id: 'conflict-usage-only',
          feature: 'api.c',
          source: source('head', 'src/c.ts', 5),
          guard: { feature: 'api.dup', polarity: 'positive', branch: 'else' },
        },
        {
          id: 'identical-duplicate',
          feature: 'api.dup',
          source: source('head', 'src/d.ts', 5),
          guard: { feature: 'api.dup', polarity: 'positive', branch: 'else' },
        },
      ],
      targets: [chrome90],
      table: {
        revision: 'caniuse-2026-07',
        entries: [
          { feature: 'api.a', ...chrome90, support: 'supported' },
          { feature: 'api.a', ...chrome90, support: 'unsupported' },
          { feature: 'api.b', ...chrome90, support: 'supported', flags: [] },
          { feature: 'api.b', ...chrome90, support: 'supported', flags: ['exp'] },
          { feature: 'api.c', ...chrome90, support: 'unsupported' },
          { feature: 'api.c', ...chrome90, support: 'partial' },
          { feature: 'api.dup', ...chrome90, support: 'unsupported' },
          { feature: 'api.dup', ...chrome90, support: 'unsupported' },
        ],
      },
    });

    expect(result.newlyReachedUnsupported.map((entry) => entry.id)).toEqual([
      'identical-duplicate',
    ]);
    expect(result.indeterminate).toMatchObject([
      { id: 'conflict-flags', reason: 'conflicting-entries' },
      { id: 'conflict-support', reason: 'conflicting-entries' },
      {
        id: 'conflict-usage-only',
        beforeGuard: { reachability: 'unreachable' },
        afterGuard: { reachability: 'reachable' },
        usageStatus: 'unknown',
        usageReason: 'conflicting-entries',
        reason: 'conflicting-entries',
      },
    ]);
  });

  it('handles missing targets, missing table, missing revision, and revision mismatch conservatively', () => {
    const basePair = {
      before: [
        {
          id: 'u1',
          feature: 'api.x',
          source: source('base', 'src/x.ts', 4),
          guard: { feature: 'api.x', polarity: 'positive' as const, branch: 'then' as const },
        },
      ],
      after: [
        {
          id: 'u1',
          feature: 'api.x',
          source: source('head', 'src/x.ts', 4),
          guard: { feature: 'api.x', polarity: 'negative' as const, branch: 'then' as const },
        },
      ],
    };

    const missingTargets = findBrowserFeatureGuardInversions({
      ...basePair,
      targets: [],
      table: {
        revision: 'rev-1',
        entries: [{ feature: 'api.x', ...chrome90, support: 'unsupported' }],
      },
    });
    expect(missingTargets.newlyReachedUnsupported).toEqual([]);
    expect(missingTargets.indeterminate).toMatchObject([
      { id: 'u1', target: null, reason: 'missing-targets', tableRevision: 'rev-1' },
    ]);

    const missingTable = findBrowserFeatureGuardInversions({
      ...basePair,
      targets: [chrome90],
    });
    expect(missingTable.provenance.tableRevision).toBeNull();
    expect(missingTable.indeterminate).toMatchObject([
      { id: 'u1', target: chrome90, reason: 'missing-table', tableRevision: null },
    ]);

    const missingRevision = findBrowserFeatureGuardInversions({
      ...basePair,
      targets: [chrome90],
      table: { entries: [{ feature: 'api.x', ...chrome90, support: 'unsupported' }] },
    });
    expect(missingRevision.provenance.tableRevision).toBeNull();
    expect(missingRevision.indeterminate).toMatchObject([
      { id: 'u1', target: chrome90, reason: 'missing-table-revision', tableRevision: null },
    ]);

    const revisionMismatch = findBrowserFeatureGuardInversions({
      ...basePair,
      targets: [chrome90],
      table: {
        revision: 'rev-1',
        entries: [{ feature: 'api.x', ...chrome90, support: 'unsupported' }],
      },
      expectedTableRevision: 'rev-2',
    });
    expect(revisionMismatch.provenance).toMatchObject({
      tableRevision: 'rev-1',
      tableRevisionMatches: false,
      evidenceLevel: 'static_tool',
    });
    expect(revisionMismatch.newlyReachedUnsupported).toEqual([]);
    expect(revisionMismatch.indeterminate).toMatchObject([
      {
        id: 'u1',
        target: chrome90,
        tableRevision: 'rev-1',
        usageStatus: 'unknown',
        usageReason: 'table-revision-mismatch',
        beforeGuard: { reachability: 'indeterminate', reason: 'table-revision-mismatch' },
        afterGuard: { reachability: 'indeterminate', reason: 'table-revision-mismatch' },
        reason: 'table-revision-mismatch',
      },
    ]);
  });

  it('ignores non-retained usages (added, removed, or same id with changed feature)', () => {
    const result = findBrowserFeatureGuardInversions({
      before: [
        {
          id: 'removed',
          feature: 'api.x',
          source: source('base', 'src/x.ts', 1),
          guard: { feature: 'api.x', polarity: 'positive', branch: 'then' },
        },
        {
          id: 'reused-id',
          feature: 'api.old',
          source: source('base', 'src/x.ts', 2),
          guard: { feature: 'api.old', polarity: 'positive', branch: 'then' },
        },
      ],
      after: [
        {
          id: 'added',
          feature: 'api.x',
          source: source('head', 'src/x.ts', 1),
          guard: { feature: 'api.x', polarity: 'negative', branch: 'then' },
        },
        {
          id: 'reused-id',
          feature: 'api.new',
          source: source('head', 'src/x.ts', 2),
          guard: { feature: 'api.new', polarity: 'negative', branch: 'then' },
        },
      ],
      targets: [chrome90],
      table: {
        revision: 'rev-1',
        entries: [
          { feature: 'api.x', ...chrome90, support: 'unsupported' },
          { feature: 'api.old', ...chrome90, support: 'unsupported' },
          { feature: 'api.new', ...chrome90, support: 'unsupported' },
        ],
      },
    });

    expect(result.newlyReachedUnsupported).toEqual([]);
    expect(result.unchangedUnsupported).toEqual([]);
    expect(result.indeterminate).toEqual([]);
    expect(result.unaffected).toEqual([]);
  });

  it('rejects malformed, duplicate, sparse, or out-of-bounds inputs and strips extra fields', () => {
    const validUsage: GuardedFeatureUsage = {
      id: 'u1',
      feature: 'api.x',
      source: source('base', 'src/x.ts', 1),
      guard: { feature: 'api.x', polarity: 'positive', branch: 'then' },
    };
    const validTable = {
      revision: 'rev-1',
      entries: [{ feature: 'api.x', ...chrome90, support: 'unsupported' as const }],
    };

    const sparseBefore = new Array<GuardedFeatureUsage>(1);
    const sparseTargets = new Array<{ browser: string; version: string }>(1);

    for (const badInput of [
      null,
      {
        before: [validUsage, validUsage],
        after: [validUsage],
        targets: [chrome90],
        table: validTable,
      },
      {
        before: [validUsage],
        after: [validUsage, validUsage],
        targets: [chrome90],
        table: validTable,
      },
      { before: sparseBefore, after: [], targets: [chrome90], table: validTable },
      { before: [], after: [], targets: sparseTargets, table: validTable },
      {
        before: [
          { ...validUsage, guard: { feature: 'api.x', polarity: 'truthy', branch: 'then' } },
        ],
        after: [],
        targets: [chrome90],
        table: validTable,
      },
      {
        before: [
          { ...validUsage, guard: { feature: 'api.x', polarity: 'positive', branch: 'other' } },
        ],
        after: [],
        targets: [chrome90],
        table: validTable,
      },
      {
        before: [{ ...validUsage, guard: undefined }],
        after: [],
        targets: [chrome90],
        table: validTable,
      },
      {
        before: [{ ...validUsage, source: { ...validUsage.source, path: '../secret.ts' } }],
        after: [],
        targets: [chrome90],
        table: validTable,
      },
      {
        before: [validUsage],
        after: [validUsage],
        targets: [chrome90],
        table: validTable,
        expectedTableRevision: 'bad revision!',
      },
      {
        before: Array.from({ length: 1001 }, (_, idx) => ({ ...validUsage, id: `u${idx}` })),
        after: [],
        targets: [chrome90],
        table: validTable,
      },
      {
        before: Array.from({ length: 101 }, (_, idx) => ({ ...validUsage, id: `u${idx}` })),
        after: [],
        targets: Array.from({ length: 100 }, (_, idx) => ({
          browser: 'chrome',
          version: `${idx}`,
        })),
        table: validTable,
      },
    ]) {
      expect(() => run(badInput)).toThrow('invalid normalized input');
    }

    const withExtras = run({
      before: [
        {
          ...validUsage,
          extraUsage: 'secret-before',
          source: { ...validUsage.source, extraSource: 'secret-source' },
          guard: { ...validUsage.guard, extraGuard: 'secret-guard' },
        },
      ],
      after: [
        {
          ...validUsage,
          source: source('head', 'src/x.ts', 2),
          guard: {
            feature: 'api.x',
            polarity: 'negative',
            branch: 'then',
            extraAfter: 'secret-after',
          },
        },
      ],
      targets: [{ ...chrome90, extraTarget: 'secret-target' }],
      table: validTable,
    });
    expect(withExtras.newlyReachedUnsupported).toHaveLength(1);
    expect(JSON.stringify(withExtras)).not.toContain('secret-');
  });

  it('handles guard feature changes, missing/unknown usage entries, and produces deterministic order', () => {
    const table = {
      revision: 'caniuse-2026-08',
      entries: [
        { feature: 'api.guardA', ...chrome90, support: 'unsupported' as const },
        { feature: 'api.guardB', ...chrome90, support: 'supported' as const },
        { feature: 'api.usedUnsupported', ...chrome90, support: 'unsupported' as const },
        { feature: 'api.usedUnknown', ...chrome90, support: 'unknown' as const },
      ],
    };

    const before: GuardedFeatureUsage[] = [
      {
        id: 'b-usage',
        feature: 'api.usedUnsupported',
        source: source('base', 'src/b.ts', 10),
        guard: { feature: 'api.guardA', polarity: 'positive', branch: 'then' },
      },
      {
        id: 'a-missing-usage',
        feature: 'api.missingFeature',
        source: source('base', 'src/a.ts', 10),
        guard: { feature: 'api.guardA', polarity: 'positive', branch: 'then' },
      },
      {
        id: 'c-unknown-usage',
        feature: 'api.usedUnknown',
        source: source('base', 'src/c.ts', 10),
        guard: { feature: 'api.guardA', polarity: 'positive', branch: 'then' },
      },
    ];
    const after: GuardedFeatureUsage[] = [
      {
        id: 'c-unknown-usage',
        feature: 'api.usedUnknown',
        source: source('head', 'src/c.ts', 12),
        guard: { feature: 'api.guardB', polarity: 'positive', branch: 'then' },
      },
      {
        id: 'a-missing-usage',
        feature: 'api.missingFeature',
        source: source('head', 'src/a.ts', 12),
        guard: { feature: 'api.guardB', polarity: 'positive', branch: 'then' },
      },
      {
        id: 'b-usage',
        feature: 'api.usedUnsupported',
        source: source('head', 'src/b.ts', 12),
        guard: { feature: 'api.guardB', polarity: 'positive', branch: 'then' },
      },
    ];

    const first = findBrowserFeatureGuardInversions({ before, after, targets: [chrome90], table });
    const reversed = findBrowserFeatureGuardInversions({
      before: [...before].reverse(),
      after: [...after].reverse(),
      targets: [chrome90],
      table,
    });

    expect(first).toEqual(reversed);
    expect(first.newlyReachedUnsupported).toMatchObject([
      {
        id: 'b-usage',
        beforeGuard: { feature: 'api.guardA', reachability: 'unreachable' },
        afterGuard: { feature: 'api.guardB', reachability: 'reachable' },
        usageStatus: 'unsupported',
      },
    ]);
    expect(first.indeterminate).toMatchObject([
      {
        id: 'a-missing-usage',
        beforeGuard: { reachability: 'unreachable' },
        afterGuard: { reachability: 'reachable' },
        usageStatus: 'unknown',
        usageReason: 'missing-entry',
        reason: 'missing-entry',
      },
      {
        id: 'c-unknown-usage',
        beforeGuard: { reachability: 'unreachable' },
        afterGuard: { reachability: 'reachable' },
        usageStatus: 'unknown',
        usageReason: 'table-unknown',
        reason: 'table-unknown',
      },
    ]);
  });
});
