import { describe, expect, it } from 'vitest';
import {
  assessBrowserTargetFallbackChainLoss,
  BROWSER_TARGET_FALLBACK_CHAIN_LOSS_VERSION,
  type BrowserFallbackAlternative,
  type BrowserFallbackChain,
} from '../src/browser-target-fallback-chain-loss.js';

const source = (line: number, path = 'src/fallback.ts') => ({
  repository: 'synthetic-repo',
  revision: 'rev-1',
  path,
  line,
});

const usage = (feature: string, line: number, path = 'src/fallback.ts') => ({
  feature,
  source: source(line, path),
});

const alpha = { browser: 'alpha', version: '1' };
const beta = { browser: 'beta', version: '2' };
const gamma = { browser: 'gamma', version: '3' };

const entry = (
  feature: string,
  target: { browser: string; version: string },
  support: 'supported' | 'unsupported' | 'partial' | 'unknown',
  flags?: string[],
) => ({ feature, ...target, support, ...(flags ? { flags } : {}) });

const alt = (
  id: string,
  selectionTests: ReturnType<typeof usage>[],
  implementationRequirements: ReturnType<typeof usage>[],
  unconditional?: boolean,
): BrowserFallbackAlternative => ({
  id,
  selectionTests,
  implementationRequirements,
  ...(unconditional === undefined ? {} : { unconditional }),
});

const chain = (id: string, alternatives: BrowserFallbackAlternative[]): BrowserFallbackChain => ({
  id,
  alternatives,
});

const run = (value: unknown) => assessBrowserTargetFallbackChainLoss(value as never);

describe('browser target fallback chain loss', () => {
  it('detects reordered fallback shadowing a working alternative and reports the shadowing selector', () => {
    const safeAlt = alt('safe-canvas', [usage('feat.canvas2d', 10)], [usage('feat.canvas2d', 11)]);
    const brokenAlt = alt(
      'broken-offscreen',
      [usage('feat.offscreen', 20)],
      [usage('feat.offscreen', 21), usage('feat.bitmap.transfer', 22)],
    );
    const table = {
      revision: 'synthetic-1',
      entries: [
        entry('feat.canvas2d', alpha, 'supported'),
        entry('feat.offscreen', alpha, 'supported'),
        entry('feat.bitmap.transfer', alpha, 'unsupported'),
        entry('feat.canvas2d', beta, 'supported'),
        entry('feat.offscreen', beta, 'supported'),
        entry('feat.bitmap.transfer', beta, 'supported'),
        entry('feat.canvas2d', gamma, 'supported'),
        entry('feat.offscreen', gamma, 'supported'),
        entry('feat.bitmap.transfer', gamma, 'unsupported'),
      ],
    };

    const result = run({
      before: {
        chains: [chain('render', [safeAlt, brokenAlt])],
        targets: [beta, alpha, alpha],
        table,
      },
      after: {
        chains: [chain('render', [brokenAlt, safeAlt])],
        targets: [gamma, alpha, beta],
        table,
      },
    });

    expect(result.retainedTargets).toEqual([alpha, beta]);
    expect(result.losses).toHaveLength(1);
    expect(result.losses[0]).toMatchObject({
      chainId: 'render',
      target: alpha,
      status: 'fallback-chain-loss',
      reason: null,
      shadowingSelector: {
        alternativeId: 'broken-offscreen',
        alternativeIndex: 0,
        unconditional: false,
        selectionTests: [usage('feat.offscreen', 20)],
      },
      missingCompanionRequirements: [
        {
          feature: 'feat.bitmap.transfer',
          source: source(22),
          target: alpha,
          status: 'unsupported',
          reason: 'table-unsupported',
          flags: [],
          tableRevision: 'synthetic-1',
        },
      ],
      firstUsableAfter: {
        id: 'safe-canvas',
        index: 1,
        usable: true,
      },
    });
    expect(result.losses[0]!.laterUsableAlternatives.map((item) => item.id)).toEqual([
      'safe-canvas',
    ]);
    expect(result.losses[0]!.before?.selectedAlternative?.id).toBe('safe-canvas');
    expect(result.losses[0]!.after.selectedAlternative?.id).toBe('broken-offscreen');

    // Beta supports the companion feature too, so switching to brokenAlt stays usable.
    expect(result.usable).toHaveLength(1);
    expect(result.usable[0]).toMatchObject({
      chainId: 'render',
      target: beta,
      status: 'switched-usable',
    });
    // Gamma is newly added (not retained) so it does not produce a loss.
    expect(result.losses.some((item) => item.target.browser === 'gamma')).toBe(false);
    expect(result.provenance).toEqual({
      validatorVersion: BROWSER_TARGET_FALLBACK_CHAIN_LOSS_VERSION,
      compoundCheckVersion: '1.0.0',
      checkVersion: '1.0.0',
      beforeTableRevision: 'synthetic-1',
      afterTableRevision: 'synthetic-1',
      beforeTableRevisionMatches: true,
      afterTableRevisionMatches: true,
      evidenceLevel: 'static_tool',
    });
  });

  it('ignores reordering after an already selected usable alternative and preserves exact target versions', () => {
    const primary = alt('primary', [usage('feat.primary', 1)], [usage('feat.primary', 2)]);
    const broken = alt(
      'broken',
      [usage('feat.mid', 3)],
      [usage('feat.mid', 4), usage('feat.missingComp', 5)],
    );
    const fallback = alt('fallback', [], [usage('feat.legacy', 6)], true);
    const alphaOneZero = { browser: 'alpha', version: '1.0' };
    const table = {
      revision: 'synthetic-2',
      entries: [
        entry('feat.primary', alpha, 'supported'),
        entry('feat.mid', alpha, 'supported'),
        entry('feat.missingComp', alpha, 'unsupported'),
        entry('feat.legacy', alpha, 'supported'),
        entry('feat.primary', alphaOneZero, 'unsupported'),
        entry('feat.mid', alphaOneZero, 'supported'),
        entry('feat.missingComp', alphaOneZero, 'unsupported'),
        entry('feat.legacy', alphaOneZero, 'supported'),
      ],
    };

    const result = run({
      before: {
        chains: [chain('draw', [primary, fallback, broken])],
        targets: [alpha, alphaOneZero],
        table,
      },
      after: {
        chains: [chain('draw', [primary, broken, fallback])],
        targets: [alpha],
        table,
      },
    });

    // '1' and '1.0' are distinct opaque version strings; only '1' is retained.
    expect(result.retainedTargets).toEqual([alpha]);
    expect(result.losses).toEqual([]);
    expect(result.usable).toHaveLength(1);
    expect(result.usable[0]).toMatchObject({
      chainId: 'draw',
      target: alpha,
      status: 'unchanged-usable',
    });
  });

  it('handles unsupported primary implementations falling through to a newly selected broken fallback', () => {
    const primary = alt('primary', [usage('feat.modern', 1)], [usage('feat.modern', 2)]);
    const midBroken = alt(
      'mid-broken',
      [usage('feat.mid.detect', 5)],
      [usage('feat.mid.detect', 6), usage('feat.mid.companion', 7)],
    );
    const safeElse = alt('safe-else', [], [usage('feat.legacy', 10)], true);

    const beforeTable = {
      revision: 'synthetic-before',
      entries: [
        entry('feat.modern', alpha, 'supported'),
        entry('feat.mid.detect', alpha, 'supported'),
        entry('feat.mid.companion', alpha, 'unsupported'),
        entry('feat.legacy', alpha, 'supported'),
      ],
    };
    const afterTable = {
      revision: 'synthetic-after',
      entries: [
        entry('feat.modern', alpha, 'unsupported'),
        entry('feat.mid.detect', alpha, 'supported'),
        entry('feat.mid.companion', alpha, 'unsupported'),
        entry('feat.legacy', alpha, 'supported'),
      ],
    };

    const tableRegression = run({
      before: {
        chains: [chain('share', [primary, midBroken, safeElse])],
        targets: [alpha],
        table: beforeTable,
      },
      after: {
        chains: [chain('share', [primary, midBroken, safeElse])],
        targets: [alpha],
        table: afterTable,
      },
    });

    expect(tableRegression.losses).toHaveLength(1);
    expect(tableRegression.losses[0]).toMatchObject({
      chainId: 'share',
      target: alpha,
      shadowingSelector: {
        alternativeId: 'mid-broken',
        alternativeIndex: 1,
        unconditional: false,
        selectionTests: [usage('feat.mid.detect', 5)],
      },
      firstUsableAfter: { id: 'safe-else', index: 2, unconditional: true },
    });

    // Also cover a primary whose selector still passes while its own implementation becomes unsupported.
    const primaryBefore = alt('primary', [usage('feat.guard', 1)], [usage('feat.primary.impl', 2)]);
    const primaryAfter = alt(
      'primary',
      [usage('feat.guard', 1)],
      [usage('feat.primary.impl', 2), usage('feat.primary.v2', 3)],
    );
    const implTable = {
      revision: 'synthetic-impl',
      entries: [
        entry('feat.guard', alpha, 'supported'),
        entry('feat.primary.impl', alpha, 'supported'),
        entry('feat.primary.v2', alpha, 'unsupported'),
        entry('feat.legacy', alpha, 'supported'),
      ],
    };

    const primaryImplLoss = run({
      before: {
        chains: [chain('encode', [primaryBefore, safeElse])],
        targets: [alpha],
        table: implTable,
      },
      after: {
        chains: [chain('encode', [primaryAfter, safeElse])],
        targets: [alpha],
        table: implTable,
      },
    });

    expect(primaryImplLoss.losses).toHaveLength(1);
    expect(primaryImplLoss.losses[0]).toMatchObject({
      chainId: 'encode',
      shadowingSelector: {
        alternativeId: 'primary',
        alternativeIndex: 0,
        selectionTests: [usage('feat.guard', 1)],
      },
      missingCompanionRequirements: [{ feature: 'feat.primary.v2', status: 'unsupported' }],
      firstUsableAfter: { id: 'safe-else', index: 1 },
    });
  });

  it('distinguishes selection tests from implementation requirements and reports multiple companion features per target', () => {
    // Alternative 0 has supported implementation requirements, but its selection test is unsupported -> skipped.
    const unselectable = alt(
      'unselectable',
      [usage('feat.detect.v3', 1)],
      [usage('feat.safe.impl', 2)],
    );
    // Alternative 1 has a supported selection test, but requires multiple companion features.
    const multiCompanion = alt(
      'multi-companion',
      [usage('feat.detect.v2', 10)],
      [
        usage('feat.detect.v2', 11),
        usage('feat.comp.one', 12),
        usage('feat.comp.two', 13),
        usage('feat.comp.three', 14),
      ],
    );
    const working = alt('working', [usage('feat.detect.v1', 20)], [usage('feat.safe.impl', 21)]);

    // Disjoint support across alpha and beta: comp.one supported only on alpha, comp.two only on beta.
    const table = {
      revision: 'synthetic-multi',
      entries: [
        entry('feat.detect.v3', alpha, 'unsupported'),
        entry('feat.detect.v2', alpha, 'supported'),
        entry('feat.detect.v1', alpha, 'supported'),
        entry('feat.safe.impl', alpha, 'supported'),
        entry('feat.comp.one', alpha, 'supported'),
        entry('feat.comp.two', alpha, 'unsupported'),
        entry('feat.comp.three', alpha, 'supported', ['experimental-flag']),

        entry('feat.detect.v3', beta, 'unsupported'),
        entry('feat.detect.v2', beta, 'supported'),
        entry('feat.detect.v1', beta, 'supported'),
        entry('feat.safe.impl', beta, 'supported'),
        entry('feat.comp.one', beta, 'unsupported'),
        entry('feat.comp.two', beta, 'supported'),
        entry('feat.comp.three', beta, 'unsupported'),
      ],
    };

    const result = run({
      before: {
        chains: [chain('media', [unselectable, working])],
        targets: [alpha, beta],
        table,
      },
      after: {
        chains: [chain('media', [unselectable, multiCompanion, working])],
        targets: [alpha, beta],
        table,
      },
    });

    expect(result.losses).toHaveLength(2);
    expect(result.losses[0]).toMatchObject({
      target: alpha,
      shadowingSelector: {
        alternativeId: 'multi-companion',
        alternativeIndex: 1,
        selectionTests: [usage('feat.detect.v2', 10)],
      },
      missingCompanionRequirements: [
        {
          feature: 'feat.comp.two',
          source: source(13),
          status: 'unsupported',
          reason: 'table-unsupported',
        },
        {
          feature: 'feat.comp.three',
          source: source(14),
          status: 'partial',
          reason: 'support-flags',
          flags: ['experimental-flag'],
        },
      ],
      firstUsableAfter: { id: 'working', index: 2 },
    });
    expect(result.losses[1]).toMatchObject({
      target: beta,
      missingCompanionRequirements: [
        { feature: 'feat.comp.one', source: source(12), status: 'unsupported' },
        { feature: 'feat.comp.three', source: source(14), status: 'unsupported' },
      ],
      firstUsableAfter: { id: 'working', index: 2 },
    });
  });

  it('keeps unknown selection results, partial/missing companion implementations, and revision mismatches unresolved', () => {
    const unknownSelector = alt(
      'unknown-selector',
      [usage('feat.missing.guard', 1)],
      [usage('feat.safe', 2)],
    );
    const flaggedSelector = alt(
      'flagged-selector',
      [usage('feat.flagged.guard', 3)],
      [usage('feat.safe', 4)],
    );
    const conflictingSelector = alt(
      'conflicting-selector',
      [usage('feat.conflict.guard', 5)],
      [usage('feat.safe', 6)],
    );
    const emptySelectorNotUnconditional = alt('empty-selector', [], [usage('feat.safe', 7)]);
    const partialCompanion = alt(
      'partial-companion',
      [usage('feat.safe', 8)],
      [usage('feat.safe', 9), usage('feat.partial.comp', 10)],
    );
    const safe = alt('safe', [usage('feat.safe', 20)], [usage('feat.safe', 21)]);

    const table = {
      revision: 'synthetic-unk',
      entries: [
        entry('feat.safe', alpha, 'supported'),
        entry('feat.flagged.guard', alpha, 'supported', ['flag-x']),
        entry('feat.conflict.guard', alpha, 'supported'),
        entry('feat.conflict.guard', alpha, 'unsupported'),
        entry('feat.partial.comp', alpha, 'partial'),
      ],
    };

    const result = run({
      before: {
        chains: [
          chain('c-missing', [safe]),
          chain('c-flagged', [safe]),
          chain('c-conflict', [safe]),
          chain('c-empty-sel', [safe]),
          chain('c-partial-comp', [safe]),
          chain('c-later-unknown', [safe, unknownSelector]),
        ],
        targets: [alpha],
        table,
      },
      after: {
        chains: [
          chain('c-missing', [unknownSelector, safe]),
          chain('c-flagged', [flaggedSelector, safe]),
          chain('c-conflict', [conflictingSelector, safe]),
          chain('c-empty-sel', [emptySelectorNotUnconditional, safe]),
          chain('c-partial-comp', [partialCompanion, safe]),
          chain('c-later-unknown', [safe, unknownSelector]),
        ],
        targets: [alpha],
        table,
      },
    });

    expect(result.losses).toEqual([]);
    // Unknown selector AFTER a selected usable alternative does not block usability.
    expect(result.usable).toHaveLength(1);
    expect(result.usable[0]).toMatchObject({
      chainId: 'c-later-unknown',
      status: 'unchanged-usable',
    });

    expect(result.unresolved.map((item) => [item.chainId, item.reason])).toEqual([
      ['c-conflict', 'unknown-selection'],
      ['c-empty-sel', 'unknown-selection'],
      ['c-flagged', 'unknown-selection'],
      ['c-missing', 'unknown-selection'],
      ['c-partial-comp', 'unresolved-implementation'],
    ]);
    expect(
      result.unresolved.find((item) => item.chainId === 'c-missing')?.after
        .unknownSelectionAlternative,
    ).toMatchObject({
      id: 'unknown-selector',
      selectionStatus: 'unknown',
      selectionBlockingPrerequisites: [{ feature: 'feat.missing.guard', reason: 'missing-entry' }],
    });

    // Unknown before selection prevents claiming a newly selected fallback in after.
    const broken = alt(
      'broken',
      [usage('feat.safe', 30)],
      [usage('feat.safe', 31), usage('feat.unsupported', 32)],
    );
    const tableWithUnsupported = {
      revision: 'synthetic-unk-2',
      entries: [...table.entries, entry('feat.unsupported', alpha, 'unsupported')],
    };
    const unresolvedBefore = run({
      before: {
        chains: [chain('before-unk', [unknownSelector, safe])],
        targets: [alpha],
        table: tableWithUnsupported,
      },
      after: {
        chains: [chain('before-unk', [broken, safe])],
        targets: [alpha],
        table: tableWithUnsupported,
      },
    });
    expect(unresolvedBefore.losses).toEqual([]);
    expect(unresolvedBefore.unresolved).toHaveLength(1);
    expect(unresolvedBefore.unresolved[0]).toMatchObject({
      chainId: 'before-unk',
      reason: 'unresolved-before',
      shadowingSelector: { alternativeId: 'broken', alternativeIndex: 0 },
    });

    // Selected broken alternative followed only by an unknown-selection alternative stays unresolved.
    const unresolvedLater = run({
      before: {
        chains: [chain('later-unk', [safe])],
        targets: [alpha],
        table: tableWithUnsupported,
      },
      after: {
        chains: [chain('later-unk', [broken, unknownSelector])],
        targets: [alpha],
        table: tableWithUnsupported,
      },
    });
    expect(unresolvedLater.losses).toEqual([]);
    expect(unresolvedLater.unresolved[0]).toMatchObject({
      chainId: 'later-unk',
      reason: 'unresolved-later-alternative',
    });

    // Mismatched expectedTableRevision keeps results unresolved.
    const mismatch = run({
      before: {
        chains: [chain('rev', [safe])],
        targets: [alpha],
        table: tableWithUnsupported,
        expectedTableRevision: 'synthetic-unk-2',
      },
      after: {
        chains: [chain('rev', [broken, safe])],
        targets: [alpha],
        table: tableWithUnsupported,
        expectedTableRevision: 'synthetic-expected-other',
      },
    });
    expect(mismatch.provenance.beforeTableRevisionMatches).toBe(true);
    expect(mismatch.provenance.afterTableRevisionMatches).toBe(false);
    expect(mismatch.losses).toEqual([]);
    expect(mismatch.unresolved[0]).toMatchObject({
      chainId: 'rev',
      reason: 'table-revision-mismatch',
    });
  });

  it('matches nested feature identities strictly without inheriting parent or case-variant support', () => {
    const parentSelectedNestedUnsupported = alt(
      'clipboard-modern',
      [usage('api.ClipboardItem', 10)],
      [
        usage('api.ClipboardItem', 11),
        usage('api.ClipboardItem.supports', 12),
        usage('api.ClipboardItem.supports.svg', 13),
      ],
    );
    const parentSelectedNestedMissing = alt(
      'clipboard-missing-child',
      [usage('api.ClipboardItem', 15)],
      [usage('api.ClipboardItem.presentationStyle', 16)],
    );
    const caseVariantSelector = alt(
      'case-variant',
      [usage('api.clipboardItem', 18)],
      [usage('api.ClipboardItem', 19)],
    );
    const safeLegacy = alt(
      'legacy-copy',
      [usage('api:legacy.copy.text', 25)],
      [usage('api:legacy.copy.text', 26)],
    );

    const table = {
      revision: 'synthetic-nested',
      entries: [
        entry('api.ClipboardItem', alpha, 'supported'),
        entry('api.ClipboardItem.supports', alpha, 'unsupported'),
        entry('api.ClipboardItem.supports.svg', alpha, 'unsupported'),
        entry('api:legacy.copy.text', alpha, 'supported'),
      ],
    };

    const result = run({
      before: {
        chains: [
          chain('copy-svg', [safeLegacy]),
          chain('copy-style', [safeLegacy]),
          chain('copy-case', [safeLegacy]),
        ],
        targets: [alpha],
        table,
      },
      after: {
        chains: [
          chain('copy-svg', [parentSelectedNestedUnsupported, safeLegacy]),
          chain('copy-style', [parentSelectedNestedMissing, safeLegacy]),
          chain('copy-case', [caseVariantSelector, safeLegacy]),
        ],
        targets: [alpha],
        table,
      },
    });

    // Parent api.ClipboardItem support does NOT satisfy nested child features.
    expect(result.losses).toHaveLength(1);
    expect(result.losses[0]).toMatchObject({
      chainId: 'copy-svg',
      shadowingSelector: {
        alternativeId: 'clipboard-modern',
        selectionTests: [usage('api.ClipboardItem', 10)],
      },
      missingCompanionRequirements: [
        { feature: 'api.ClipboardItem.supports', status: 'unsupported' },
        { feature: 'api.ClipboardItem.supports.svg', status: 'unsupported' },
      ],
      firstUsableAfter: { id: 'legacy-copy' },
    });

    // Missing nested child and case-variant selector stay unresolved rather than inheriting parent support.
    expect(result.unresolved.map((item) => [item.chainId, item.reason])).toEqual([
      ['copy-case', 'unknown-selection'],
      ['copy-style', 'unresolved-implementation'],
    ]);
  });

  it('recognizes equivalent alternatives across renames, line moves, and reordered requirements', () => {
    const table = {
      revision: 'synthetic-equiv',
      entries: [
        entry('feat.a', alpha, 'supported'),
        entry('feat.b', alpha, 'supported'),
        entry('feat.c', alpha, 'supported'),
        entry('feat.bad', alpha, 'unsupported'),
        entry('feat.other.sel', alpha, 'supported'),
        entry('feat.other.bad', alpha, 'unsupported'),
      ],
    };

    const usableBefore = alt(
      'usable-v1',
      [usage('feat.a', 1), usage('feat.b', 2)],
      [usage('feat.a', 3), usage('feat.b', 4), usage('feat.c', 5)],
    );
    const usableEquivAfter = alt(
      'usable-v2',
      [usage('feat.b', 40), usage('feat.a', 41)],
      [usage('feat.c', 42), usage('feat.a', 43), usage('feat.b', 44), usage('feat.a', 45)],
    );

    const brokenBefore = alt(
      'broken-v1',
      [usage('feat.a', 10)],
      [usage('feat.a', 11), usage('feat.bad', 12)],
    );
    const brokenEquivAfter = alt(
      'broken-v2',
      [usage('feat.a', 50)],
      [usage('feat.bad', 51), usage('feat.a', 52)],
    );
    const brokenDistinct = alt(
      'broken-new',
      [usage('feat.other.sel', 60)],
      [usage('feat.other.sel', 61), usage('feat.other.bad', 62)],
    );

    const result = run({
      before: {
        chains: [
          chain('equiv-usable', [usableBefore]),
          chain('equiv-preexisting-broken', [brokenBefore, usableBefore]),
          chain('distinct-new-broken', [brokenBefore, usableBefore]),
          chain('shadowed-equiv-safe', [usableBefore]),
          chain('recovered', [brokenBefore, usableBefore]),
        ],
        targets: [alpha],
        table,
      },
      after: {
        chains: [
          chain('equiv-usable', [usableEquivAfter]),
          chain('equiv-preexisting-broken', [brokenEquivAfter, usableEquivAfter]),
          chain('distinct-new-broken', [brokenDistinct, brokenBefore, usableBefore]),
          chain('shadowed-equiv-safe', [brokenDistinct, usableEquivAfter]),
          chain('recovered', [usableEquivAfter]),
        ],
        targets: [alpha],
        table,
      },
    });

    expect(result.usable.map((item) => [item.chainId, item.status])).toEqual([
      ['equiv-usable', 'equivalent-usable'],
      ['recovered', 'recovered-usable'],
    ]);
    expect(result.unchangedShadowed.map((item) => [item.chainId, item.status])).toEqual([
      ['equiv-preexisting-broken', 'unchanged-shadowed'],
    ]);
    expect(
      result.losses.map((item) => [item.chainId, item.shadowingSelector.alternativeId]),
    ).toEqual([
      ['distinct-new-broken', 'broken-new'],
      ['shadowed-equiv-safe', 'broken-new'],
    ]);
    expect(result.losses[1]!.firstUsableAfter.id).toBe('usable-v2');
  });

  it('separates unusable chains without fallback, unmatched after chains, and empty chains', () => {
    const safe = alt('safe', [usage('feat.ok', 1)], [usage('feat.ok', 2)]);
    const exhausted = alt('nope', [usage('feat.no', 3)], [usage('feat.no', 4)]);
    const brokenNoFallback = alt(
      'broken-only',
      [usage('feat.ok', 5)],
      [usage('feat.ok', 6), usage('feat.no', 7)],
    );
    const table = {
      revision: 'synthetic-edge',
      entries: [entry('feat.ok', alpha, 'supported'), entry('feat.no', alpha, 'unsupported')],
    };

    const result = run({
      before: {
        chains: [
          chain('exhausted-chain', [safe]),
          chain('broken-no-fallback', [safe]),
          chain('empty-chain', [safe]),
          chain('removed-chain', [safe]),
        ],
        targets: [alpha],
        table,
      },
      after: {
        chains: [
          chain('exhausted-chain', [exhausted]),
          chain('broken-no-fallback', [brokenNoFallback]),
          chain('empty-chain', []),
          chain('unmatched-new-chain', [brokenNoFallback, safe]),
        ],
        targets: [alpha],
        table,
      },
    });

    expect(result.losses).toEqual([]);
    expect(result.unusableWithoutFallback.map((item) => [item.chainId, item.after.status])).toEqual(
      [
        ['broken-no-fallback', 'incompatible-no-usable-fallback'],
        ['exhausted-chain', 'exhausted'],
      ],
    );
    expect(result.unresolved.map((item) => [item.chainId, item.reason])).toEqual([
      ['empty-chain', 'empty-alternatives'],
      ['unmatched-new-chain', 'unmatched-before-chain'],
    ]);

    // Disjoint target sets produce empty retainedTargets with intact provenance.
    const disjoint = run({
      before: { chains: [chain('x', [safe])], targets: [alpha], table },
      after: { chains: [chain('x', [brokenNoFallback, safe])], targets: [beta], table },
    });
    expect(disjoint.retainedTargets).toEqual([]);
    expect(disjoint.losses).toEqual([]);
    expect(disjoint.unresolved).toEqual([]);
    expect(disjoint.provenance).toMatchObject({
      beforeTableRevision: 'synthetic-edge',
      afterTableRevision: 'synthetic-edge',
      evidenceLevel: 'static_tool',
    });
  });

  it('supports compound selection tests, unconditional shadowing, and missing table/revision states', () => {
    const compoundSkipped = alt(
      'compound-skipped',
      [usage('feat.sel.a', 1), usage('feat.sel.b', 2)],
      [usage('feat.safe', 3)],
    );
    const compoundBroken = alt(
      'compound-broken',
      [usage('feat.sel.a', 10), usage('feat.sel.c', 11)],
      [usage('feat.sel.a', 12), usage('feat.comp.missing', 13)],
    );
    const unconditionalBroken = alt(
      'else-broken',
      [],
      [usage('feat.safe', 20), usage('feat.comp.missing', 21)],
      true,
    );
    const safe = alt('safe', [usage('feat.safe', 30)], [usage('feat.safe', 31)]);

    const table = {
      revision: 'synthetic-compound',
      entries: [
        entry('feat.sel.a', alpha, 'supported'),
        entry('feat.sel.b', alpha, 'unsupported'),
        entry('feat.sel.c', alpha, 'supported'),
        entry('feat.comp.missing', alpha, 'unsupported'),
        entry('feat.safe', alpha, 'supported'),
      ],
    };

    const result = run({
      before: {
        chains: [chain('compound-sel', [compoundSkipped, safe]), chain('uncond-shadow', [safe])],
        targets: [alpha],
        table,
      },
      after: {
        chains: [
          chain('compound-sel', [compoundSkipped, compoundBroken, safe]),
          chain('uncond-shadow', [unconditionalBroken, safe]),
        ],
        targets: [alpha],
        table,
      },
    });

    expect(result.losses).toHaveLength(2);
    expect(result.losses[0]).toMatchObject({
      chainId: 'compound-sel',
      shadowingSelector: {
        alternativeId: 'compound-broken',
        alternativeIndex: 1,
        unconditional: false,
        selectionTests: [usage('feat.sel.a', 10), usage('feat.sel.c', 11)],
      },
      firstUsableAfter: { id: 'safe', index: 2 },
    });
    expect(result.losses[1]).toMatchObject({
      chainId: 'uncond-shadow',
      shadowingSelector: {
        alternativeId: 'else-broken',
        alternativeIndex: 0,
        unconditional: true,
        selectionTests: [],
      },
      firstUsableAfter: { id: 'safe', index: 1 },
    });

    // Missing table and missing table revision keep evaluations unresolved.
    const noTable = run({
      before: { chains: [chain('no-table', [safe])], targets: [alpha] },
      after: {
        chains: [chain('no-table', [unconditionalBroken, safe])],
        targets: [alpha],
      },
    });
    expect(noTable.losses).toEqual([]);
    expect(noTable.provenance.afterTableRevision).toBeNull();
    expect(noTable.unresolved[0]).toMatchObject({
      chainId: 'no-table',
      reason: 'unresolved-implementation',
    });

    const noRevision = run({
      before: {
        chains: [chain('no-rev', [safe])],
        targets: [alpha],
        table: { entries: table.entries },
      },
      after: {
        chains: [chain('no-rev', [compoundBroken, safe])],
        targets: [alpha],
        table: { entries: table.entries },
      },
    });
    expect(noRevision.losses).toEqual([]);
    expect(noRevision.provenance.afterTableRevision).toBeNull();
    expect(noRevision.unresolved[0]).toMatchObject({
      chainId: 'no-rev',
      reason: 'unknown-selection',
    });
  });

  it('strips extra fields, preserves immutability, and rejects malformed or out-of-bounds inputs', () => {
    const table = {
      revision: 'synthetic-clean',
      entries: [entry('feat.ok', alpha, 'supported'), entry('feat.bad', alpha, 'unsupported')],
    };
    const extraTarget = { browser: 'alpha', version: '1', extra: 'drop-me' };
    const extraUsage = {
      feature: 'feat.ok',
      source: { ...source(1), extraSource: 'drop-me' },
      extraUsage: 'drop-me',
    };
    const extraBadUsage = {
      feature: 'feat.bad',
      source: { ...source(2), extraSource: 'drop-me' },
      extraUsage: 'drop-me',
    };

    const result = run({
      before: {
        chains: [
          {
            id: 'clean',
            extraChain: true,
            alternatives: [
              {
                id: 'safe',
                extraAlt: true,
                selectionTests: [extraUsage],
                implementationRequirements: [extraUsage],
              },
            ],
          },
        ],
        targets: [extraTarget],
        table,
      },
      after: {
        chains: [
          {
            id: 'clean',
            alternatives: [
              {
                id: 'broken',
                selectionTests: [extraUsage],
                implementationRequirements: [extraUsage, extraBadUsage],
              },
              {
                id: 'safe',
                selectionTests: [extraUsage],
                implementationRequirements: [extraUsage],
              },
            ],
          },
        ],
        targets: [extraTarget],
        table,
      },
    });

    expect(Object.keys(result.retainedTargets[0]!)).toEqual(['browser', 'version']);
    expect(Object.keys(result.losses[0]!.shadowingSelector.selectionTests[0]!)).toEqual([
      'feature',
      'source',
    ]);
    expect(Object.keys(result.losses[0]!.shadowingSelector.selectionTests[0]!.source)).toEqual([
      'repository',
      'revision',
      'path',
      'line',
    ]);
    // Mutating returned objects must not alias caller inputs.
    (result.retainedTargets[0] as { version: string }).version = 'mutated';
    (result.losses[0]!.shadowingSelector.selectionTests[0]!.source as { line: number }).line = 999;
    expect(extraTarget.version).toBe('1');
    expect(extraUsage.source.line).toBe(1);

    const sparse = new Array(1);
    const validSnap = { chains: [], targets: [alpha], table };
    const badInputs: unknown[] = [
      null,
      { before: null, after: validSnap },
      { before: { ...validSnap, chains: sparse }, after: validSnap },
      {
        before: { ...validSnap, table: { revision: 'r1', entries: sparse } },
        after: validSnap,
      },
      {
        before: {
          ...validSnap,
          table: {
            revision: 'r1',
            entries: [{ feature: 'feat.ok', ...alpha, support: 'supported', flags: sparse }],
          },
        },
        after: validSnap,
      },
      {
        before: {
          chains: [
            {
              id: 'c',
              alternatives: [
                {
                  id: 'a',
                  unconditional: 'yes',
                  selectionTests: [],
                  implementationRequirements: [usage('feat.ok', 1)],
                },
              ],
            },
          ],
          targets: [alpha],
          table,
        },
        after: validSnap,
      },
      {
        before: { ...validSnap, targets: [{ browser: 'bad/name', version: '1' }] },
        after: validSnap,
      },
      // Malformed non-retained target must still be rejected.
      {
        before: { chains: [], targets: [alpha, { browser: 'bad space', version: '1' }], table },
        after: { chains: [], targets: [beta], table },
      },
      // Malformed table must still be rejected even when retainedTargets is empty.
      {
        before: { chains: [], targets: [alpha], table: { revision: 'bad rev', entries: [] } },
        after: { chains: [], targets: [beta], table },
      },
      // Duplicate chain ID.
      {
        before: { chains: [chain('dup', []), chain('dup', [])], targets: [alpha], table },
        after: validSnap,
      },
      // Duplicate alternative ID within a chain.
      {
        before: {
          chains: [
            chain('c', [
              alt('same', [usage('feat.ok', 1)], [usage('feat.ok', 2)]),
              alt('same', [usage('feat.ok', 3)], [usage('feat.ok', 4)]),
            ]),
          ],
          targets: [alpha],
          table,
        },
        after: validSnap,
      },
      // Contradictory unconditional: true with non-empty selectionTests.
      {
        before: {
          chains: [chain('c', [alt('bad', [usage('feat.ok', 1)], [usage('feat.ok', 2)], true)])],
          targets: [alpha],
          table,
        },
        after: validSnap,
      },
      // Path traversal in source.
      {
        before: {
          chains: [
            chain('c', [
              alt('bad-path', [usage('feat.ok', 1, '../outside.ts')], [usage('feat.ok', 2)]),
            ]),
          ],
          targets: [alpha],
          table,
        },
        after: validSnap,
      },
      // Non-positive line number.
      {
        before: {
          chains: [chain('c', [alt('bad-line', [usage('feat.ok', 0)], [usage('feat.ok', 2)])])],
          targets: [alpha],
          table,
        },
        after: validSnap,
      },
      // Exceeding 1,000 targets bound.
      {
        before: { chains: [], targets: Array(1001).fill(alpha), table },
        after: validSnap,
      },
      // Exceeding 10,000 requirement-target product bound.
      {
        before: {
          chains: [
            chain('huge', [
              alt(
                'a',
                Array.from({ length: 100 }, (_, i) => usage('feat.ok', i + 1)),
                Array.from({ length: 100 }, (_, i) => usage('feat.ok', i + 200)),
              ),
            ]),
          ],
          targets: Array.from({ length: 51 }, (_, i) => ({
            browser: 'alpha',
            version: String(i + 1),
          })),
          table,
        },
        after: validSnap,
      },
    ];

    for (const bad of badInputs) {
      expect(() => run(bad)).toThrow('invalid normalized input');
    }
  });
});
