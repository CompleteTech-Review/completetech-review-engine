import { describe, expect, it } from 'vitest';
import { compareLoopConnectionOccupancy } from '../src/loop-connection-occupancy.js';

const site = (
  functionIdentity: string,
  siteIdentity: string,
  line: number,
  loopBounds: readonly (number | null)[],
  parallelism: number,
  connectionsPerActiveIteration: number,
) => ({
  functionIdentity,
  siteIdentity,
  functionName: 'loadItems',
  file: 'src/items.ts',
  line,
  multiplicity: 'repeated' as const,
  loopBounds,
  callsPerIteration: 1 as const,
  parallelism,
  connectionsPerActiveIteration,
});
const snapshot = (
  poolIdentity: string,
  poolLimit: number | null,
  ...sites: ReturnType<typeof site>[]
) => ({
  complete: true,
  poolIdentity,
  poolLimit,
  sites,
});
const compare = (before: unknown, after: unknown) =>
  compareLoopConnectionOccupancy({ before: before as never, after: after as never });

describe('loop connection occupancy', () => {
  it('reports a new pool crossing using stable site identity and capped parallel iterations', () => {
    const result = compare(
      snapshot('pool-main', 8, site('fn-1', 'query-1', 12, [4], 2, 2)),
      snapshot('pool-main', 8, site('fn-1', 'query-1', 20, [8], 4, 3)),
    );
    expect(result).toMatchObject({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'pool-budget-crossing',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          before: { activeIterations: 2, connectionDemand: 4, poolLimit: 8 },
          after: { activeIterations: 4, connectionDemand: 12, poolLimit: 8 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('caps active iterations at loop bound and handles sequential and zero iteration loops', () => {
    const before = snapshot('pool-main', 2, site('fn-1', 'seq', 2, [9], 1, 2));
    expect(compare(before, before).diagnostics).toEqual([]);
    const zero = snapshot('pool-main', 2, site('fn-1', 'zero', 3, [0], 10, 5));
    expect(compare(zero, zero).diagnostics).toEqual([]);
    const capped = compare(
      snapshot('pool-main', 5, site('fn-1', 'cap', 3, [10], 2, 2)),
      snapshot('pool-main', 5, site('fn-1', 'cap', 4, [10], 2, 3)),
    );
    expect(capped.diagnostics).toMatchObject([
      {
        code: 'pool-budget-crossing',
        before: { activeIterations: 2 },
        after: { activeIterations: 2, connectionDemand: 6 },
      },
    ]);
  });

  it('reports demand increases separately when both sides exceed their pool limits', () => {
    expect(
      compare(
        snapshot('pool-main', 4, site('fn-1', 'query-1', 12, [5], 5, 2)),
        snapshot('pool-main', 4, site('fn-1', 'query-1', 20, [8], 8, 2)),
      ).diagnostics,
    ).toMatchObject([
      {
        code: 'above-budget-increase',
        before: { connectionDemand: 10 },
        after: { connectionDemand: 16 },
      },
    ]);
  });

  it('uses resized pool limits and makes missing or mismatched pool identity inconclusive', () => {
    expect(
      compare(
        snapshot('pool-main', 8, site('fn-1', 'query-1', 12, [4], 4, 2)),
        snapshot('pool-main', 4, site('fn-1', 'query-1', 20, [4], 4, 2)),
      ).diagnostics,
    ).toMatchObject([
      { code: 'pool-budget-crossing', before: { poolLimit: 8 }, after: { poolLimit: 4 } },
    ]);
    expect(compare(snapshot('pool-main', null), snapshot('pool-main', 4))).toMatchObject({
      status: 'inconclusive',
    });
    expect(compare(snapshot('pool-a', 4), snapshot('pool-b', 4))).toMatchObject({
      status: 'inconclusive',
    });
  });

  it('does not sum unrelated sites and rejects unsafe multiplication as inconclusive', () => {
    const unrelated = compare(
      snapshot(
        'pool-main',
        4,
        site('fn-a', 'one', 1, [2], 2, 2),
        site('fn-b', 'two', 2, [2], 2, 2),
      ),
      snapshot(
        'pool-main',
        4,
        site('fn-a', 'one', 1, [2], 2, 2),
        site('fn-b', 'two', 2, [2], 2, 2),
      ),
    );
    expect(unrelated.diagnostics).toEqual([]);
    expect(
      compare(
        snapshot(
          'pool-main',
          10,
          site('fn-1', 'query-1', 12, [Number.MAX_SAFE_INTEGER], Number.MAX_SAFE_INTEGER, 2),
        ),
        snapshot('pool-main', 10, site('fn-1', 'query-1', 20, [1], 1, 1)),
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });
});
