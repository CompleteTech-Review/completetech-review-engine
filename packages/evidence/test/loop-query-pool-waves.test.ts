import { describe, expect, it } from 'vitest';
import { assessLoopQueryPoolWaves } from '../src/loop-query-pool-waves.js';

const site = (
  functionIdentity: string,
  siteIdentity: string,
  callCount: number | null,
  poolIdentity: string | null,
  capacity: number | null,
) => ({
  functionIdentity,
  siteIdentity,
  callCount,
  pool: poolIdentity === null ? null : { poolIdentity, capacity },
});
const group = (groupIdentity: string, ...siteIds: string[]) => ({
  groupIdentity,
  sites: siteIds.map((siteIdentity) => ({ functionIdentity: 'fn', siteIdentity })),
});
const snapshot = (sites: ReturnType<typeof site>[], groups: ReturnType<typeof group>[]) => ({
  complete: true,
  sites,
  groups,
});
const assess = (before: unknown, after: unknown) =>
  assessLoopQueryPoolWaves({ before: before as never, after: after as never });

describe('loop query pool waves', () => {
  it('finds contention hidden by each site fitting the pool separately', () => {
    const result = assess(
      snapshot(
        [site('fn', 'a', 3, 'pool', 5), site('fn', 'b', 3, 'pool', 5)],
        [group('parallel', 'a', 'b')],
      ),
      snapshot(
        [site('fn', 'a', 3, 'pool', 5), site('fn', 'b', 3, 'pool', 5)],
        [group('parallel', 'a', 'b')],
      ),
    );
    expect(result.groups[0]).toMatchObject({
      groupIdentity: 'parallel',
      before: { minimumWaves: 2, largestPerSiteWaves: 1, contentionWaves: 1 },
      after: { minimumWaves: 2, largestPerSiteWaves: 1, contentionWaves: 1 },
    });
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('uses the maximum across isolated pools and preserves separate sequential groups', () => {
    const data = snapshot(
      [site('fn', 'a', 11, 'one', 5), site('fn', 'b', 6, 'two', 3), site('fn', 'c', 4, 'one', 5)],
      [group('first', 'a', 'b'), group('later', 'c')],
    );
    expect(assess(data, data).groups).toMatchObject([
      {
        groupIdentity: 'first',
        before: { minimumWaves: 3, largestPerSiteWaves: 3, contentionWaves: 0 },
      },
      {
        groupIdentity: 'later',
        before: { minimumWaves: 1, largestPerSiteWaves: 1, contentionWaves: 0 },
      },
    ]);
  });

  it('handles exact multiples and partial final waves', () => {
    const exact = snapshot(
      [site('fn', 'a', 10, 'p', 5), site('fn', 'b', 5, 'p', 5)],
      [group('g', 'a', 'b')],
    );
    const partial = snapshot(
      [site('fn', 'a', 6, 'p', 5), site('fn', 'b', 5, 'p', 5)],
      [group('g', 'a', 'b')],
    );
    expect(assess(exact, exact).groups[0]?.after.minimumWaves).toBe(3);
    expect(assess(partial, partial).groups[0]?.after.minimumWaves).toBe(3);
  });

  it('returns inconclusive when pool membership or call count is unknown', () => {
    const unknownPool = snapshot([site('fn', 'a', 2, null, null)], [group('g', 'a')]);
    const unknownCalls = snapshot([site('fn', 'a', null, 'p', 2)], [group('g', 'a')]);
    expect(assess(unknownPool, unknownPool)).toMatchObject({ status: 'inconclusive' });
    expect(assess(unknownCalls, unknownCalls)).toMatchObject({ status: 'inconclusive' });
  });

  it('rejects conflicting pool capacities, duplicate members, and arithmetic overflow', () => {
    const conflict = snapshot(
      [site('fn', 'a', 1, 'p', 2), site('fn', 'b', 1, 'p', 3)],
      [group('g', 'a', 'b')],
    );
    const duplicate = snapshot([site('fn', 'a', 1, 'p', 2)], [group('g', 'a', 'a')]);
    const overflow = snapshot(
      [site('fn', 'a', Number.MAX_SAFE_INTEGER, 'p', 1), site('fn', 'b', 1, 'p', 1)],
      [group('g', 'a', 'b')],
    );
    expect(() => assess(conflict, conflict)).toThrow();
    expect(() => assess(duplicate, duplicate)).toThrow();
    expect(assess(overflow, overflow)).toMatchObject({ status: 'inconclusive' });
  });
});
