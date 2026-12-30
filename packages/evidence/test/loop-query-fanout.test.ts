import { describe, expect, it } from 'vitest';
import { compareLoopQueryFanout } from '../src/loop-query-fanout.js';

const site = (
  functionIdentity: string,
  siteIdentity: string,
  functionName: string,
  line: number,
  loopBounds: readonly (number | null)[],
  callsPerIteration: 1 | 'unknown' = 1,
  multiplicity: 'unknown' | 'single' | 'repeated' = 'repeated',
) => ({
  functionIdentity,
  siteIdentity,
  functionName,
  file: 'src/items.ts',
  line,
  multiplicity,
  loopBounds,
  callsPerIteration,
});
const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });
const compare = (before: unknown, after: unknown) =>
  compareLoopQueryFanout({ before: before as never, after: after as never });

describe('loop query fanout', () => {
  it('reports nested product growth for a stable repeated call site with both locations', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 12, [2, 3])),
      snapshot(site('fn-1', 'query-1', 'loadItems', 24, [4, 3])),
    );
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'upper-bound-increased',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          functionName: 'loadItems',
          before: { file: 'src/items.ts', line: 12, upperBound: 6 },
          after: { file: 'src/items.ts', line: 24, upperBound: 12 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('treats an empty enclosing loop as a zero upper bound', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 12, [3])),
      snapshot(site('fn-1', 'query-1', 'loadItems', 20, [0, 8])),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.status).toBe('complete');
  });

  it('finds zero products regardless of whether zero comes after overflowing factors', () => {
    const after = snapshot(site('fn-1', 'query-1', 'loadItems', 20, [1]));
    for (const bounds of [
      [Number.MAX_SAFE_INTEGER, 2, 0],
      [0, Number.MAX_SAFE_INTEGER, 2],
    ]) {
      expect(
        compare(snapshot(site('fn-1', 'query-1', 'loadItems', 12, bounds)), after),
      ).toMatchObject({
        status: 'complete',
        diagnostics: [
          {
            code: 'upper-bound-increased',
            before: { upperBound: 0 },
            after: { upperBound: 1 },
          },
        ],
      });
    }
  });

  it('ignores loop reordering and unchanged products', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 12, [2, 6])),
      snapshot(site('fn-1', 'query-1', 'loadItems', 20, [3, 4])),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('does not compare moved or non-repeated call sites', () => {
    expect(
      compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 12, [2])),
        snapshot(site('fn-1', 'query-2', 'loadItems', 20, [5])),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 12, [2])),
        snapshot(site('fn-1', 'query-1', 'loadItems', 20, [5], 1, 'single')),
      ).diagnostics,
    ).toEqual([]);
  });

  it('keeps unknown bounds, non-unit calls, incomplete control flow and overflow inconclusive', () => {
    const known = snapshot(site('fn-1', 'query-1', 'loadItems', 12, [2]));
    expect(
      compare(known, snapshot(site('fn-1', 'query-1', 'loadItems', 20, [null]))),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
    expect(
      compare(known, snapshot(site('fn-1', 'query-1', 'loadItems', 20, [2], 'unknown'))),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
    expect(compare(known, { complete: false, sites: known.sites })).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(
      compare(
        known,
        snapshot(site('fn-1', 'query-1', 'loadItems', 20, [Number.MAX_SAFE_INTEGER, 2])),
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });
});
