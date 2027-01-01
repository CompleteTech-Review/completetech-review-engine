import { describe, expect, it } from 'vitest';
import { assessLoopQueryPartitionedPoolWaves } from '../src/loop-query-pool-waves.js';

const shard = (shardIdentity: string, capacity = 2, poolIdentity = 'pool') => ({
  poolIdentity,
  shardIdentity,
  capacity,
});
const site = (
  siteIdentity: string,
  requestsByShard: { shardIdentity: string; requestCount: number }[] | null,
  poolIdentity: string | null = 'pool',
) => ({
  functionIdentity: 'fn',
  siteIdentity,
  pool: poolIdentity === null ? null : { poolIdentity },
  requestsByShard,
});
const group = (...siteIdentities: string[]) => ({
  groupIdentity: 'dispatch',
  sites: siteIdentities.map((siteIdentity) => ({ functionIdentity: 'fn', siteIdentity })),
});
const snapshot = (
  sites: ReturnType<typeof site>[],
  groups = [group(...sites.map((entry) => entry.siteIdentity))],
  shards = [shard('a'), shard('b')],
) => ({ complete: true, shards, sites, groups });
const assess = (before: unknown, after: unknown) =>
  assessLoopQueryPartitionedPoolWaves({ before: before as never, after: after as never });

describe('loop query partitioned pool waves', () => {
  it('reports balanced per-shard waves and all tied limiting shards', () => {
    const data = snapshot([
      site('read', [
        { shardIdentity: 'a', requestCount: 4 },
        { shardIdentity: 'b', requestCount: 4 },
      ]),
    ]);
    expect(assess(data, data).groups[0]).toMatchObject({
      before: {
        minimumWaves: 2,
        limitingShards: [
          { poolIdentity: 'pool', shardIdentity: 'a' },
          { poolIdentity: 'pool', shardIdentity: 'b' },
        ],
      },
      minimumWavesIncreased: false,
    });
  });

  it('catches skew redistribution with unchanged total requests and shard capacity', () => {
    const before = snapshot([
      site('read', [
        { shardIdentity: 'a', requestCount: 4 },
        { shardIdentity: 'b', requestCount: 4 },
      ]),
    ]);
    const after = snapshot([
      site('read', [
        { shardIdentity: 'a', requestCount: 7 },
        { shardIdentity: 'b', requestCount: 1 },
      ]),
    ]);
    expect(assess(before, after).groups[0]).toMatchObject({
      before: { minimumWaves: 2 },
      after: { minimumWaves: 4, limitingShards: [{ poolIdentity: 'pool', shardIdentity: 'a' }] },
      minimumWavesIncreased: true,
    });
  });

  it('aggregates sites sharing shards and takes the maximum across pools', () => {
    const data = snapshot(
      [
        site('one', [{ shardIdentity: 'a', requestCount: 3 }]),
        site('two', [{ shardIdentity: 'a', requestCount: 2 }]),
        site('other', [{ shardIdentity: 'x', requestCount: 12 }], 'other-pool'),
      ],
      [group('one', 'two', 'other')],
      [shard('a'), shard('x', 3, 'other-pool')],
    );
    expect(assess(data, data).groups[0]?.after).toEqual({
      minimumWaves: 4,
      limitingShards: [{ poolIdentity: 'other-pool', shardIdentity: 'x' }],
    });
  });

  it('handles zero request routes with zero waves and no limiting shard', () => {
    const data = snapshot([
      site('read', [
        { shardIdentity: 'a', requestCount: 0 },
        { shardIdentity: 'b', requestCount: 0 },
      ]),
    ]);
    expect(assess(data, data).groups[0]?.after).toEqual({ minimumWaves: 0, limitingShards: [] });
  });

  it('returns inconclusive for unknown routing and rejects duplicate or unknown assignments', () => {
    const unknown = snapshot([site('read', null)]);
    expect(assess(unknown, unknown)).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
    });
    const duplicate = snapshot([
      site('read', [
        { shardIdentity: 'a', requestCount: 1 },
        { shardIdentity: 'a', requestCount: 1 },
      ]),
    ]);
    const unroutable = snapshot([site('read', [{ shardIdentity: 'missing', requestCount: 1 }])]);
    expect(() => assess(duplicate, duplicate)).toThrow();
    expect(() => assess(unroutable, unroutable)).toThrow();
  });

  it('rejects unsafe counts and returns inconclusive on unsafe aggregate counts', () => {
    const unsafe = snapshot([
      site('read', [{ shardIdentity: 'a', requestCount: Number.MAX_SAFE_INTEGER + 1 }]),
    ]);
    expect(() => assess(unsafe, unsafe)).toThrow();
    const overflow = snapshot([
      site('one', [{ shardIdentity: 'a', requestCount: Number.MAX_SAFE_INTEGER }]),
      site('two', [{ shardIdentity: 'a', requestCount: 1 }]),
    ]);
    expect(assess(overflow, overflow)).toMatchObject({ status: 'inconclusive' });
  });
});
