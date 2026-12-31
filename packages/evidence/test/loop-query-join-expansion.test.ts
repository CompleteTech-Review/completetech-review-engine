import { describe, expect, it } from 'vitest';
import { compareLoopQueryJoinExpansion } from '../src/loop-query-join-expansion.js';

const join = (
  joinIdentity: string,
  cardinalities: readonly number[],
  correlation: 'independent' | 'unknown' = 'independent',
  relationship: 'one-to-many' | 'one-to-one' = 'one-to-many',
) => ({ joinIdentity, kind: 'left' as const, relationship, correlation, cardinalities });
const site = (siteIdentity: string, joins: ReturnType<typeof join>[]) => ({
  functionIdentity: 'fn-load',
  siteIdentity,
  functionName: 'loadParents',
  file: 'src/parents.ts',
  line: 10,
  joins,
});
const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });
const compare = (before: unknown, after: unknown, parentCount = 3) =>
  compareLoopQueryJoinExpansion({
    before: before as never,
    after: after as never,
    parentCount,
  });

describe('loop query join expansion', () => {
  it('sums per-parent products and contrasts them with each collection total', () => {
    const before = snapshot(site('query', [join('a', [1, 2, 0]), join('b', [1, 1, 1])]));
    const after = snapshot(site('query', [join('a', [1, 2, 0]), join('b', [2, 3, 1])]));
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'join-expansion-increased',
          functionIdentity: 'fn-load',
          siteIdentity: 'query',
          before: {
            joinedRows: 4,
            collectionRows: [
              { joinIdentity: 'a', rows: 3 },
              { joinIdentity: 'b', rows: 3 },
            ],
          },
          after: {
            joinedRows: 9,
            collectionRows: [
              { joinIdentity: 'a', rows: 3 },
              { joinIdentity: 'b', rows: 6 },
            ],
          },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('retains a row for empty left sides and supports one-to-one siblings', () => {
    const result = compare(
      snapshot(
        site('query', [join('a', [0, 1, 0]), join('b', [1, 1, 1], 'independent', 'one-to-one')]),
      ),
      snapshot(
        site('query', [join('a', [0, 1, 0]), join('b', [1, 1, 1], 'independent', 'one-to-one')]),
      ),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('makes unknown correlations inconclusive', () => {
    expect(
      compare(
        snapshot(site('query', [join('a', [1, 2, 3]), join('b', [1, 1, 1], 'unknown')])),
        snapshot(site('query', [join('a', [1, 2, 3]), join('b', [2, 2, 2], 'unknown')])),
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });

  it('rejects unsafe products and invalid one-to-one cardinalities', () => {
    expect(() =>
      compare(
        snapshot(site('query', [join('a', [Number.MAX_SAFE_INTEGER, 1, 1]), join('b', [2, 1, 1])])),
        snapshot(site('query', [join('a', [1, 1, 1]), join('b', [1, 1, 1])])),
      ),
    ).toThrow();
    expect(() =>
      compare(
        snapshot(
          site('query', [join('a', [0, 0, 0]), join('b', [1, 1, 1], 'independent', 'one-to-one')]),
        ),
        snapshot(
          site('query', [join('a', [0, 0, 0]), join('b', [1, 1, 1], 'independent', 'one-to-one')]),
        ),
      ),
    ).not.toThrow();
    expect(() =>
      compare(
        snapshot(
          site('query', [join('a', [0, 0, 0]), join('b', [2, 1, 1], 'independent', 'one-to-one')]),
        ),
        snapshot(
          site('query', [join('a', [0, 0, 0]), join('b', [1, 1, 1], 'independent', 'one-to-one')]),
        ),
      ),
    ).toThrow();
  });

  it('does not compare changed site identities', () => {
    expect(
      compare(
        snapshot(site('old-query', [join('a', [1, 1, 1]), join('b', [1, 1, 1])])),
        snapshot(site('new-query', [join('a', [2, 2, 2]), join('b', [2, 2, 2])])),
      ).diagnostics,
    ).toEqual([]);
  });
});
