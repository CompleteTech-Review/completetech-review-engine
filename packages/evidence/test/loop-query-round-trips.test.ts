import { describe, expect, it } from 'vitest';
import { compareLoopQueryRoundTrips } from '../src/loop-query-round-trips.js';

const site = (
  functionIdentity: string,
  siteIdentity: string,
  functionName: string,
  file: string,
  line: number,
  loopBounds: readonly (number | null)[],
  callsPerIteration: number | null = 1,
  multiplicity: 'unknown' | 'single' | 'repeated' = 'repeated',
) => ({
  functionIdentity,
  siteIdentity,
  functionName,
  file,
  line,
  multiplicity,
  loopBounds,
  callsPerIteration,
});
const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });
const compare = (before: unknown, after: unknown) =>
  compareLoopQueryRoundTrips({ before: before as never, after: after as never });

describe('loop query round trips', () => {
  it('reports an increase when a repeated query gains an enclosing bounded loop', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 12, [4])),
      snapshot(site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 20, [3, 4])),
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
          before: { file: 'src/items.ts', line: 12, upperBound: 4 },
          after: { file: 'src/items.ts', line: 20, upperBound: 12 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('compares total products when a lower inner bound offsets the outer increase', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 12, [8])),
      snapshot(site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 20, [4, 2])),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('includes explicit calls per innermost iteration in each upper bound', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 12, [2], 3)),
      snapshot(site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 20, [2, 2], 3)),
    );
    expect(result.diagnostics).toMatchObject([
      { before: { upperBound: 6 }, after: { upperBound: 12 } },
    ]);
  });

  it('matches renamed functions by stable identities and preserves both locations', () => {
    const result = compare(
      snapshot(site('fn-stable', 'query-stable', 'loadOld', 'src/old.ts', 7, [2])),
      snapshot(site('fn-stable', 'query-stable', 'loadNew', 'src/new.ts', 19, [2, 2])),
    );
    expect(result.diagnostics).toMatchObject([
      {
        code: 'upper-bound-increased',
        functionIdentity: 'fn-stable',
        siteIdentity: 'query-stable',
        functionName: 'loadNew',
        before: { file: 'src/old.ts', line: 7, upperBound: 2 },
        after: { file: 'src/new.ts', line: 19, upperBound: 4 },
      },
    ]);
  });

  it('ignores unrelated and non-repeated sites', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 12, [2])),
      snapshot(
        site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 20, [4], 1, 'single'),
        site('fn-2', 'query-2', 'loadOther', 'src/other.ts', 8, [10]),
      ),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('treats a known empty outer loop as zero even with unknown or overflowing factors', () => {
    for (const bounds of [
      [0, null],
      [Number.MAX_SAFE_INTEGER, 2, 0],
    ]) {
      const result = compare(
        snapshot(site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 12, bounds)),
        snapshot(site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 20, [1])),
      );
      expect(result.diagnostics).toMatchObject([
        { code: 'upper-bound-increased', before: { upperBound: 0 }, after: { upperBound: 1 } },
      ]);
    }
  });

  it('returns inconclusive for incomplete inventories or unknown estimates', () => {
    const known = snapshot(site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 12, [2]));
    expect(compare(known, { complete: false, sites: known.sites })).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(
      compare(known, snapshot(site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 20, [null]))),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
    expect(
      compare(known, snapshot(site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 20, [2], null))),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });

  it('returns inconclusive when a product exceeds the safe integer range', () => {
    const result = compare(
      snapshot(site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 12, [2])),
      snapshot(
        site('fn-1', 'query-1', 'loadItems', 'src/items.ts', 20, [Number.MAX_SAFE_INTEGER, 2]),
      ),
    );
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
