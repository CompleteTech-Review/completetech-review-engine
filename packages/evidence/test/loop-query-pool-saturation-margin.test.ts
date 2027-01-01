import { describe, expect, it } from 'vitest';
import {
  LOOP_QUERY_POOL_SATURATION_MARGIN_VERSION,
  assessLoopQueryPoolSaturationMargin,
} from '../src/loop-query-pool-saturation-margin.js';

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

const snapshot = (
  sites: ReturnType<typeof site>[],
  groups: ReturnType<typeof group>[],
  complete = true,
) => ({
  complete,
  sites,
  groups,
});

const assess = (before: unknown, after: unknown, additionalCalls = 0) =>
  assessLoopQueryPoolSaturationMargin({
    before: before as never,
    after: after as never,
    additionalCalls,
  });

describe('loop query pool saturation margin', () => {
  it('computes exact headroom and trigger for exact multiples and partial waves', () => {
    const exact = snapshot(
      [site('fn', 'a', 10, 'p', 5), site('fn', 'b', 5, 'p', 5)],
      [group('g', 'a', 'b')],
    );
    const partial = snapshot(
      [site('fn', 'a', 6, 'p', 5), site('fn', 'b', 5, 'p', 5)],
      [group('g', 'a', 'b')],
    );
    const result = assess(exact, partial, 1);

    expect(result.status).toBe('complete');
    expect(result.validatorVersion).toBe(LOOP_QUERY_POOL_SATURATION_MARGIN_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    if (result.status !== 'complete') return;

    expect(result.groups[0]).toMatchObject({
      groupIdentity: 'g',
      before: {
        minimumWaves: 3,
        pools: [
          {
            poolIdentity: 'p',
            capacity: 5,
            callCount: 15,
            minimumWaves: 3,
            poolHeadroom: 0,
            groupHeadroom: 0,
            groupWaveTrigger: 1,
            isBottleneck: true,
            projectedCallCount: 16,
            projectedPoolWaves: 4,
            projectedGroupWaves: 4,
            localWavesIncreased: true,
            groupWavesIncreased: true,
            localWaveHiddenBySibling: false,
          },
        ],
      },
      after: {
        minimumWaves: 3,
        pools: [
          {
            poolIdentity: 'p',
            capacity: 5,
            callCount: 11,
            minimumWaves: 3,
            poolHeadroom: 4,
            groupHeadroom: 4,
            groupWaveTrigger: 5,
            isBottleneck: true,
            projectedCallCount: 12,
            projectedPoolWaves: 3,
            projectedGroupWaves: 3,
            localWavesIncreased: false,
            groupWavesIncreased: false,
            localWaveHiddenBySibling: false,
          },
        ],
      },
    });
  });

  it('handles empty work with zero headroom and trigger of one', () => {
    const empty = snapshot(
      [site('fn', 'a', 0, 'p1', 4), site('fn', 'b', 0, 'p2', 3)],
      [group('g', 'a', 'b')],
    );
    const result = assess(empty, empty, 1);

    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;

    expect(result.groups[0]?.after).toEqual({
      minimumWaves: 0,
      pools: [
        {
          poolIdentity: 'p1',
          capacity: 4,
          callCount: 0,
          minimumWaves: 0,
          poolHeadroom: 0,
          groupHeadroom: 0,
          groupWaveTrigger: 1,
          isBottleneck: true,
          projectedCallCount: 1,
          projectedPoolWaves: 1,
          projectedGroupWaves: 1,
          localWavesIncreased: true,
          groupWavesIncreased: true,
          localWaveHiddenBySibling: false,
        },
        {
          poolIdentity: 'p2',
          capacity: 3,
          callCount: 0,
          minimumWaves: 0,
          poolHeadroom: 0,
          groupHeadroom: 0,
          groupWaveTrigger: 1,
          isBottleneck: true,
          projectedCallCount: 1,
          projectedPoolWaves: 1,
          projectedGroupWaves: 1,
          localWavesIncreased: true,
          groupWavesIncreased: true,
          localWaveHiddenBySibling: false,
        },
      ],
    });
  });

  it('marks tied bottleneck pools consistently', () => {
    const tied = snapshot(
      [site('fn', 'a', 10, 'alpha', 5), site('fn', 'b', 6, 'beta', 3)],
      [group('g', 'a', 'b')],
    );
    const result = assess(tied, tied, 0);

    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;

    expect(result.groups[0]?.before.minimumWaves).toBe(2);
    expect(result.groups[0]?.before.pools).toMatchObject([
      {
        poolIdentity: 'alpha',
        minimumWaves: 2,
        poolHeadroom: 0,
        groupHeadroom: 0,
        groupWaveTrigger: 1,
        isBottleneck: true,
        localWavesIncreased: false,
        groupWavesIncreased: false,
      },
      {
        poolIdentity: 'beta',
        minimumWaves: 2,
        poolHeadroom: 0,
        groupHeadroom: 0,
        groupWaveTrigger: 1,
        isBottleneck: true,
        localWavesIncreased: false,
        groupWavesIncreased: false,
      },
    ]);
  });

  it('identifies a local extra wave hidden by a slower sibling pool', () => {
    const data = snapshot(
      [site('fn', 'a', 11, 'slow', 5), site('fn', 'b', 5, 'fast', 5)],
      [group('g', 'a', 'b')],
    );
    const hidden = assess(data, data, 1);
    expect(hidden.status).toBe('complete');
    if (hidden.status !== 'complete') return;

    expect(hidden.groups[0]?.after.pools).toMatchObject([
      {
        poolIdentity: 'fast',
        minimumWaves: 1,
        poolHeadroom: 0,
        groupHeadroom: 10,
        groupWaveTrigger: 11,
        isBottleneck: false,
        projectedCallCount: 6,
        projectedPoolWaves: 2,
        projectedGroupWaves: 3,
        localWavesIncreased: true,
        groupWavesIncreased: false,
        localWaveHiddenBySibling: true,
      },
      {
        poolIdentity: 'slow',
        minimumWaves: 3,
        poolHeadroom: 4,
        groupHeadroom: 4,
        groupWaveTrigger: 5,
        isBottleneck: true,
        projectedCallCount: 12,
        projectedPoolWaves: 3,
        projectedGroupWaves: 3,
        localWavesIncreased: false,
        groupWavesIncreased: false,
        localWaveHiddenBySibling: false,
      },
    ]);

    const exposed = assess(data, data, 11);
    expect(exposed.status).toBe('complete');
    if (exposed.status !== 'complete') return;
    expect(exposed.groups[0]?.after.pools[0]).toMatchObject({
      poolIdentity: 'fast',
      projectedPoolWaves: 4,
      projectedGroupWaves: 4,
      localWavesIncreased: true,
      groupWavesIncreased: true,
      localWaveHiddenBySibling: false,
    });
  });

  it('returns inconclusive when group membership changes or snapshots are incomplete', () => {
    const before = snapshot(
      [site('fn', 'a', 2, 'p', 2), site('fn', 'b', 2, 'p', 2)],
      [group('g', 'a', 'b')],
    );
    const changed = snapshot([site('fn', 'a', 2, 'p', 2)], [group('g', 'a')]);
    const incomplete = snapshot([site('fn', 'a', 2, 'p', 2)], [group('g', 'a')], false);

    expect(assess(before, changed, 1)).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      groups: [],
    });
    expect(assess(incomplete, incomplete, 1)).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      groups: [],
    });
  });

  it('preserves unknown pool capacities and call counts as inconclusive', () => {
    const unknownPool = snapshot([site('fn', 'a', 2, null, null)], [group('g', 'a')]);
    const unknownCalls = snapshot([site('fn', 'a', null, 'p', 2)], [group('g', 'a')]);

    expect(assess(unknownPool, unknownPool, 1)).toMatchObject({ status: 'inconclusive' });
    expect(assess(unknownCalls, unknownCalls, 1)).toMatchObject({ status: 'inconclusive' });
  });

  it('handles arithmetic limits safely and rejects invalid inputs', () => {
    const sumOverflow = snapshot(
      [site('fn', 'a', Number.MAX_SAFE_INTEGER, 'p', 1), site('fn', 'b', 1, 'p', 1)],
      [group('g', 'a', 'b')],
    );
    const atMaxCount = snapshot(
      [site('fn', 'a', Number.MAX_SAFE_INTEGER, 'p', 1)],
      [group('g', 'a')],
    );
    const siblingOverflow = snapshot(
      [site('fn', 'a', Number.MAX_SAFE_INTEGER, 'slow', 1), site('fn', 'b', 0, 'fast', 2)],
      [group('g', 'a', 'b')],
    );
    const projectedOverflow = snapshot(
      [site('fn', 'a', Number.MAX_SAFE_INTEGER - 2, 'p', 2)],
      [group('g', 'a')],
    );

    expect(assess(sumOverflow, sumOverflow, 0)).toMatchObject({ status: 'inconclusive' });
    expect(assess(atMaxCount, atMaxCount, 0)).toMatchObject({
      status: 'complete',
      groups: [
        {
          before: {
            pools: [{ poolHeadroom: 0, groupHeadroom: 0, groupWaveTrigger: 1 }],
          },
        },
      ],
    });
    expect(assess(atMaxCount, atMaxCount, 1)).toMatchObject({ status: 'inconclusive' });
    expect(assess(siblingOverflow, siblingOverflow, 0)).toMatchObject({ status: 'inconclusive' });
    expect(assess(projectedOverflow, projectedOverflow, 3)).toMatchObject({
      status: 'inconclusive',
    });

    const valid = snapshot([site('fn', 'a', 2, 'p', 2)], [group('g', 'a')]);
    const conflict = snapshot(
      [site('fn', 'a', 1, 'p', 2), site('fn', 'b', 1, 'p', 3)],
      [group('g', 'a', 'b')],
    );
    expect(() => assess(valid, valid, -1)).toThrow();
    expect(() => assess(valid, valid, 1.5)).toThrow();
    expect(() => assess(valid, valid, Number.NaN)).toThrow();
    expect(() => assess(conflict, conflict, 0)).toThrow();
  });
});
