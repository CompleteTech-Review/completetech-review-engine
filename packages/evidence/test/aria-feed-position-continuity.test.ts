import { describe, expect, it } from 'vitest';
import {
  evaluateAriaFeedPositionContinuity,
  type AriaFeedArticle,
  type AriaFeedSnapshot,
} from '../src/aria-feed-position-continuity.js';

function article(
  articleId: string,
  logicalOrder: number,
  position: number,
  overrides: Partial<AriaFeedArticle> = {},
): AriaFeedArticle {
  return {
    feedId: 'news',
    articleId,
    logicalOrder,
    position,
    setSize: 100,
    location: { path: 'src/news.tsx', line: logicalOrder },
    ...overrides,
  };
}

function snapshot(articles: readonly AriaFeedArticle[], complete = true): AriaFeedSnapshot {
  return { articles, complete };
}

const compare = (before: readonly AriaFeedArticle[], after: readonly AriaFeedArticle[]) =>
  evaluateAriaFeedPositionContinuity(snapshot(before), snapshot(after));

const baseline = [article('z', 1, 10), article('a', 2, 50)] as const;
const nested = (entry: AriaFeedArticle) => ({ ...entry, feedId: 'comments' });
const inverted = [article('z', 1, 50), article('a', 2, 10)] as const;

describe('ARIA feed position continuity', () => {
  it('locates both sides of a unique, in-range inversion across moving windows', () => {
    const location = { path: 'src/moved.tsx', line: 8, column: 2, endLine: 9, endColumn: 1 };
    const raw = { ...location, path: './src/moved.tsx', extra: 'discard' };
    const before = [baseline[1], article('removed', 3, 70), baseline[0]];
    const after = [
      article('z', 4, 60),
      article('new', 1, 1),
      article('a', 5, 20, { location: raw }),
    ];
    const result = compare(before, after);
    expect(result).toMatchObject({
      validatorVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      complete: true,
      retained: 2,
      comparedPairs: 1,
      inversionCount: 1,
    });
    expect(result.diagnostics).toEqual([
      {
        rule: 'accessfirst/feed-position-continuity',
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
        earlier: { before: baseline[0], after: after[0] },
        later: { before: baseline[1], after: { ...after[2], location } },
      },
    ]);
    expect(raw.path).toBe('./src/moved.tsx');
  });

  it('allows a uniform prepend shift and unequal shifts across virtualized gaps', () => {
    const prepended = article('new', 1, 1);
    for (const last of [51, 78]) {
      expect(
        compare(baseline, [article('a', 3, last), prepended, article('z', 2, 11)]),
      ).toMatchObject({
        comparedPairs: 1,
        inversionCount: 0,
        diagnostics: [],
      });
    }
  });

  it('finds nonadjacent inversions with unknown totals and skips only reordered pairs', () => {
    const before = [...baseline, article('c', 3, 81)];
    const after = [
      article('a', 1, 39, { setSize: -1 }),
      article('z', 2, 55, { setSize: -1 }),
      article('c', 3, 12, { setSize: -1 }),
    ];
    const result = compare(before, after);
    expect(result).toMatchObject({ comparedPairs: 2, reorderedPairs: 1, inversionCount: 2 });
    expect(
      result.diagnostics.map(({ earlier, later }) => [
        earlier.after.articleId,
        later.after.articleId,
      ]),
    ).toEqual([
      ['z', 'c'],
      ['a', 'c'],
    ]);
    expect(compare(before.toReversed(), after.toReversed())).toEqual(result);
  });

  it('does not flag caller-declared reordering, persistent errors, or repairs', () => {
    expect(compare(baseline, [article('a', 1, 10), article('z', 2, 50)])).toMatchObject({
      reorderedPairs: 1,
      comparedPairs: 0,
      diagnostics: [],
    });
    expect(compare(inverted, inverted).diagnostics).toEqual([]);
    expect(compare(inverted, baseline).diagnostics).toEqual([]);
  });

  it('keeps nested feeds independent even with reused IDs and excludes moved articles', () => {
    const before = [...baseline, ...baseline.map(nested), article('moved', 3, 80)];
    const after = [...baseline, ...inverted.map(nested), nested(article('moved', 3, 1))];
    expect(compare(before, after)).toMatchObject({
      retained: 4,
      comparedPairs: 2,
      inversionCount: 1,
      diagnostics: [{ earlier: { after: { feedId: 'comments' } } }],
    });
  });

  it('orders diagnostics by feed and isolates an ambiguous pair from other comparisons', () => {
    const before = [...baseline, ...baseline.map(nested), article('unknown', 3, 70)];
    const after = [
      ...inverted,
      ...inverted.map(nested),
      article('unknown', 3, 1, { logicalOrder: null }),
    ];
    const result = compare(before, after);
    expect(result).toMatchObject({ comparedPairs: 2, inconclusivePairs: 2, inversionCount: 2 });
    expect(result.diagnostics.map(({ earlier }) => earlier.after.feedId)).toEqual([
      'comments',
      'news',
    ]);
    expect(compare(before.toReversed(), after.toReversed())).toEqual(result);
  });

  it('never derives membership from article IDs or matches additions to removals', () => {
    const ambiguous = inverted.map((entry) => ({ ...entry, feedId: null }));
    expect(compare(baseline, ambiguous)).toMatchObject({
      unresolvedMemberships: 2,
      retained: 0,
      diagnostics: [],
    });
    expect(compare([...baseline, ...ambiguous], inverted)).toMatchObject({
      unresolvedMemberships: 2,
      inversionCount: 1,
    });
    expect(compare(baseline, [article('new', 1, 80), inverted[1]])).toMatchObject({
      retained: 1,
      comparedPairs: 0,
      diagnostics: [],
    });
    expect(compare([], []).diagnostics).toEqual([]);
  });

  it('requires completeness on both sides', () => {
    for (const [left, right] of [
      [true, false],
      [false, true],
      [false, false],
    ]) {
      expect(
        evaluateAriaFeedPositionContinuity(snapshot(baseline, left), snapshot(inverted, right)),
      ).toMatchObject({
        complete: false,
        comparedPairs: 0,
        diagnostics: [],
      });
    }
  });

  it('does not infer a strict ordering from ties or missing values in either snapshot', () => {
    for (const overrides of [
      { logicalOrder: null },
      { logicalOrder: 1 },
      { position: null },
      { position: 10 },
    ]) {
      const uncertain = [baseline[0], article('a', 2, 50, overrides)];
      for (const result of [compare(uncertain, inverted), compare(baseline, uncertain)]) {
        expect(result).toMatchObject({ inconclusivePairs: 1, comparedPairs: 0, diagnostics: [] });
      }
    }
  });

  it('rejects duplicate scoped identities in either snapshot including identical rows', () => {
    for (const duplicate of [baseline[0], inverted[0]]) {
      expect(() => compare([...baseline, duplicate], inverted)).toThrow('invalid normalized input');
      expect(() => compare(baseline, [...inverted, duplicate])).toThrow('invalid normalized input');
    }
  });

  it('validates even unmatched rows and incomplete windows with a fixed error', () => {
    const entry = article('extra', 3, 70);
    const invalid = [
      null,
      { complete: 1, articles: [] },
      { complete: true, articles: {} },
      snapshot(new Array(1)),
      ...[
        { feedId: '' },
        { articleId: 'a'.repeat(129) },
        { logicalOrder: 0 },
        { position: 1.5 },
        { position: Number.MAX_SAFE_INTEGER + 1, setSize: -1 },
        { setSize: 0 },
        { setSize: -2 },
        { setSize: 69 },
        { location: { path: '../bad', line: 1 } },
        { location: { path: '/bad', line: 1 } },
        { location: { path: 'a'.repeat(513), line: 1 } },
        { location: { path: 'a', line: 0 } },
        { location: { path: 'a', line: 2, endLine: 1 } },
        { location: { path: 'a', line: 1, endColumn: 2 } },
        { location: { path: 'a', line: 1, column: 4, endLine: 1, endColumn: 3 } },
      ].map((override) => snapshot([...inverted, { ...entry, ...override }])),
    ];
    for (const input of invalid) {
      expect(() =>
        evaluateAriaFeedPositionContinuity(snapshot(baseline, false), input as AriaFeedSnapshot),
      ).toThrow(/^invalid normalized input$/);
    }
  });

  it('bounds input and diagnostic size while counting every inversion deterministically', () => {
    const rows = Array.from({ length: 1000 }, (_, i) =>
      article(String(i), i + 1, i + 1, { setSize: 1000 }),
    );
    const reversed = rows.map((row, i) => ({ ...row, position: 1000 - i }));
    const result = compare(rows, reversed);
    expect(result.inversionCount).toBe(499500);
    expect(result.diagnostics).toHaveLength(1000);
    expect(compare(rows.toReversed(), reversed.toReversed())).toEqual(result);
    expect(() => compare([...rows, article('more', 1001, 1)], [])).toThrow(
      'invalid normalized input',
    );
  });
});
