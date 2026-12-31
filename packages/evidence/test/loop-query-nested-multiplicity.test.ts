import { describe, expect, it } from 'vitest';
import { compareLoopQueryNestedMultiplicity } from '../src/loop-query-nested-multiplicity.js';

const site = (
  queryIdentity: string,
  loopAncestry: readonly { loopIdentity: string; iterationCount: number | null }[],
  callsPerIteration: number | null = 1,
  dataSourceIdentity = 'db:orders',
) => ({
  functionIdentity: 'fn:load',
  queryIdentity,
  dataSourceIdentity,
  functionName: 'loadOrders',
  file: 'src/orders.ts',
  line: 8,
  loopAncestry,
  callsPerIteration,
});
const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });
const compare = (before: unknown, after: unknown) =>
  compareLoopQueryNestedMultiplicity({ before: before as never, after: after as never });

describe('loop query nested multiplicity', () => {
  it('reports an added inner loop with totals and both loop ancestries', () => {
    expect(
      compare(
        snapshot(site('query:orders', [{ loopIdentity: 'outer', iterationCount: 3 }])),
        snapshot(
          site('query:orders', [
            { loopIdentity: 'outer', iterationCount: 3 },
            { loopIdentity: 'inner', iterationCount: 4 },
          ]),
        ),
      ),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'estimated-query-calls-increased',
          functionIdentity: 'fn:load',
          queryIdentity: 'query:orders',
          dataSourceIdentity: 'db:orders',
          before: { totalCalls: 3, loopAncestry: [{ loopIdentity: 'outer', iterationCount: 3 }] },
          after: {
            totalCalls: 12,
            loopAncestry: [
              { loopIdentity: 'outer', iterationCount: 3 },
              { loopIdentity: 'inner', iterationCount: 4 },
            ],
          },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('does not report nesting changes when the bounded product is unchanged', () => {
    expect(
      compare(
        snapshot(site('query:orders', [{ loopIdentity: 'old', iterationCount: 12 }])),
        snapshot(
          site('query:orders', [
            { loopIdentity: 'outer', iterationCount: 3 },
            { loopIdentity: 'inner', iterationCount: 4 },
          ]),
        ),
      ).diagnostics,
    ).toEqual([]);
  });

  it('preserves a known zero ancestor and distinguishes missing bounds', () => {
    expect(
      compare(
        snapshot(site('query:orders', [{ loopIdentity: 'outer', iterationCount: 0 }])),
        snapshot(site('query:orders', [{ loopIdentity: 'outer', iterationCount: 4 }])),
      ),
    ).toMatchObject({ diagnostics: [{ before: { totalCalls: 0 }, after: { totalCalls: 4 } }] });
    expect(
      compare(
        snapshot(site('query:orders', [{ loopIdentity: 'outer', iterationCount: null }])),
        snapshot(site('query:orders', [{ loopIdentity: 'outer', iterationCount: 4 }])),
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });

  it('does not multiply sibling loops into one another', () => {
    const result = compare(
      snapshot(
        site('query:a', [{ loopIdentity: 'left', iterationCount: 2 }]),
        site('query:b', [{ loopIdentity: 'right', iterationCount: 3 }]),
      ),
      snapshot(
        site('query:a', [{ loopIdentity: 'left', iterationCount: 2 }]),
        site('query:b', [{ loopIdentity: 'right', iterationCount: 3 }]),
      ),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('uses stable function, query and data source identities and ignores input ordering', () => {
    const a = site('query:a', [{ loopIdentity: 'loop:a', iterationCount: 2 }]);
    const b = site('query:b', [{ loopIdentity: 'loop:b', iterationCount: 3 }]);
    expect(compare(snapshot(a, b), snapshot(b, a)).diagnostics).toEqual([]);
    const movedSource = site(
      'query:a',
      [{ loopIdentity: 'loop:a', iterationCount: 9 }],
      1,
      'db:other',
    );
    expect(compare(snapshot(a), snapshot(movedSource)).diagnostics).toEqual([]);
  });

  it('accounts for supplied calls per iteration', () => {
    expect(
      compare(
        snapshot(site('query:orders', [{ loopIdentity: 'outer', iterationCount: 2 }], 2)),
        snapshot(site('query:orders', [{ loopIdentity: 'outer', iterationCount: 2 }], 3)),
      ),
    ).toMatchObject({ diagnostics: [{ before: { totalCalls: 4 }, after: { totalCalls: 6 } }] });
  });

  it('returns inconclusive for incomplete inventories and overflow', () => {
    const known = snapshot(site('query:orders', [{ loopIdentity: 'outer', iterationCount: 2 }]));
    expect(compare(known, { complete: false, sites: known.sites })).toMatchObject({
      status: 'inconclusive',
    });
    expect(
      compare(
        known,
        snapshot(
          site('query:orders', [
            { loopIdentity: 'huge-a', iterationCount: Number.MAX_SAFE_INTEGER },
            { loopIdentity: 'huge-b', iterationCount: 2 },
          ]),
        ),
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });

  it('rejects malformed, duplicate and unsafe facts', () => {
    expect(() => compare(null, snapshot())).toThrow();
    expect(() =>
      compare(snapshot(site('q', [{ loopIdentity: 'x', iterationCount: -1 }])), snapshot()),
    ).toThrow();
    expect(() =>
      compare(
        snapshot(
          site('q', [
            { loopIdentity: 'x', iterationCount: 1 },
            { loopIdentity: 'x', iterationCount: 2 },
          ]),
        ),
        snapshot(),
      ),
    ).toThrow();
    expect(() =>
      compare(snapshot(site('q', [], Number.MAX_SAFE_INTEGER + 1)), snapshot()),
    ).toThrow();
  });
});
