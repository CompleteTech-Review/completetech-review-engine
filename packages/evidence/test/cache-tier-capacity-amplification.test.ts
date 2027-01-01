import { describe, expect, it } from 'vitest';
import { reviewCacheTierCapacityAmplification } from '../src/cache-tier-capacity-amplification.js';

const group = (
  scope: string,
  name: string,
  entrySizeBytes: unknown,
  entryCount: unknown,
  assignments?: unknown,
) => ({
  scope,
  name,
  entrySizeBytes,
  entryCount,
  ...(assignments === undefined ? {} : { assignments }),
});
const placement = (nodeId: string, copies: unknown) => ({ nodeId, copies });
const run = (nodes: unknown[], groups: unknown[]) =>
  reviewCacheTierCapacityAmplification({ nodes, groups });

describe('offline cache tier capacity amplification', () => {
  it('projects balanced shards exactly within per-node budgets', () => {
    const result = run(
      [
        { id: 'a', budgetBytes: 100 },
        { id: 'b', budgetBytes: 100 },
      ],
      [group('tenant', 'records', 10, 10, [placement('a', 1), placement('b', 1)])],
    );
    expect(result.nodes).toMatchObject([
      { nodeId: 'a', projectedBytes: '100', status: 'within-budget' },
      { nodeId: 'b', projectedBytes: '100', status: 'within-budget' },
    ]);
  });

  it('identifies a hot replica and its contributing group despite sufficient fleet capacity', () => {
    const result = run(
      [
        { id: 'a', budgetBytes: 100 },
        { id: 'b', budgetBytes: 100 },
      ],
      [group('cache', 'hot', 10, 6, [placement('a', 2), placement('b', 0)])],
    );
    expect(result.nodes).toMatchObject([
      {
        nodeId: 'a',
        budgetBytes: '100',
        projectedBytes: '120',
        status: 'overcommitted',
        contributingGroups: [{ scope: 'cache', name: 'hot' }],
      },
      { nodeId: 'b', projectedBytes: '0', status: 'within-budget' },
    ]);
  });

  it('keeps removed-node placements visible and active-node assignments inconclusive', () => {
    const result = run(
      [{ id: 'current', budgetBytes: 100 }],
      [group('cache', 'old', 10, 3, [placement('removed', 2)])],
    );
    expect(result.nodes[0]).toMatchObject({ status: 'inconclusive', projectedBytes: null });
    expect(result.removedNodeAssignments).toEqual([
      { nodeId: 'removed', scope: 'cache', name: 'old', copies: '2' },
    ]);
  });

  it('does not merge coincident group names across scopes', () => {
    const result = run(
      [{ id: 'a', budgetBytes: 100 }],
      [
        group('tenant-a', 'shared', 10, 6, [placement('a', 2)]),
        group('tenant-b', 'shared', 10, 2, [placement('a', 1)]),
      ],
    );
    expect(result.nodes[0]).toMatchObject({
      projectedBytes: '140',
      status: 'overcommitted',
      contributingGroups: [
        { scope: 'tenant-a', name: 'shared' },
        { scope: 'tenant-b', name: 'shared' },
      ],
    });
  });

  it('handles exact fit and products beyond safe integer precision exactly', () => {
    const exact = run([{ id: 'a', budgetBytes: 42 }], [group('s', 'g', 7, 3, [placement('a', 2)])]);
    expect(exact.nodes[0]).toMatchObject({ projectedBytes: '42', status: 'within-budget' });

    const largeProduct = run(
      [{ id: 'a', budgetBytes: '9007199254740992' }],
      [group('s', 'g', 9007199254740991, 2, [placement('a', 1)])],
    );
    expect(largeProduct.nodes[0]).toMatchObject({
      projectedBytes: '18014398509481982',
      status: 'overcommitted',
    });
  });

  it('keeps omitted group assignments inconclusive and rejects duplicate placements', () => {
    expect(run([{ id: 'a', budgetBytes: 1 }], [group('s', 'g', 1, 1)]).nodes[0]).toMatchObject({
      status: 'inconclusive',
      projectedBytes: null,
      unspecifiedGroups: [{ scope: 's', name: 'g' }],
    });
    expect(() =>
      run(
        [{ id: 'a', budgetBytes: 1 }],
        [group('s', 'g', 1, 1, [placement('a', 1), placement('a', 2)])],
      ),
    ).toThrow();
  });

  it('rejects duplicate nodes, duplicate scoped groups, and unbounded or invalid input', () => {
    expect(() =>
      run(
        [
          { id: 'a', budgetBytes: 1 },
          { id: 'a', budgetBytes: 2 },
        ],
        [],
      ),
    ).toThrow();
    expect(() =>
      run([{ id: 'a', budgetBytes: 1 }], [group('s', 'g', 1, 1, []), group('s', 'g', 1, 1, [])]),
    ).toThrow();
    expect(() => run([{ id: 'a', budgetBytes: -1 }], [])).toThrow();
    expect(() => run([{ id: 'a', budgetBytes: 1 }], [group('s', 'g', 1.5, 1, [])])).toThrow();
    expect(() =>
      run([{ id: 'a', budgetBytes: 1 }], [group('s', 'g', '1'.repeat(101), 1, [])]),
    ).toThrow();
  });
});
