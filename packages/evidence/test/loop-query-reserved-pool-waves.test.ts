import { describe, expect, it } from 'vitest';
import { assessLoopQueryReservedPoolWaves } from '../src/loop-query-reserved-pool-waves.js';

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

const reservation = (poolIdentity: string, reservedConnections: number | null) => ({
  poolIdentity,
  reservedConnections,
});

const snapshot = (
  sites: ReturnType<typeof site>[],
  groups: ReturnType<typeof group>[],
  reservations: ReturnType<typeof reservation>[],
  complete = true,
) => ({
  complete,
  sites,
  groups,
  reservations,
});

const assess = (before: unknown, after: unknown) =>
  assessLoopQueryReservedPoolWaves({ before: before as never, after: after as never });

describe('loop query reserved pool waves', () => {
  it('isolates regressions hidden by unchanged nominal capacity', () => {
    const before = snapshot(
      [site('fn', 'a', 4, 'primary', 6), site('fn', 'b', 2, 'primary', 6)],
      [group('parallel', 'a', 'b')],
      [reservation('primary', 0)],
    );
    const after = snapshot(
      [site('fn', 'a', 4, 'primary', 6), site('fn', 'b', 2, 'primary', 6)],
      [group('parallel', 'a', 'b')],
      [reservation('primary', 3)],
    );

    const result = assess(before, after);
    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({
      groupIdentity: 'parallel',
      nominalWavesDelta: 0,
      usableWavesDelta: 1,
      usableRegression: true,
      hiddenRegression: true,
      limitingPoolIdentities: ['primary'],
      before: {
        nominalMinimumWaves: 1,
        nominalLimitingPoolIdentities: ['primary'],
        nominalLargestPerSiteWaves: 1,
        nominalContentionWaves: 0,
        usable: {
          status: 'finite',
          minimumWaves: 1,
          limitingPoolIdentities: ['primary'],
          largestPerSiteWaves: 1,
          contentionWaves: 0,
        },
      },
      after: {
        nominalMinimumWaves: 1,
        nominalLimitingPoolIdentities: ['primary'],
        nominalLargestPerSiteWaves: 1,
        nominalContentionWaves: 0,
        usable: {
          status: 'finite',
          minimumWaves: 2,
          limitingPoolIdentities: ['primary'],
          largestPerSiteWaves: 2,
          contentionWaves: 0,
        },
      },
    });
  });

  it('captures contention across simultaneous sites sharing reserved pool capacity', () => {
    const before = snapshot(
      [site('fn', 'a', 2, 'shared', 5), site('fn', 'b', 2, 'shared', 5)],
      [group('g', 'a', 'b')],
      [reservation('shared', 1)],
    );
    const after = snapshot(
      [site('fn', 'a', 2, 'shared', 5), site('fn', 'b', 2, 'shared', 5)],
      [group('g', 'a', 'b')],
      [reservation('shared', 2)],
    );

    const result = assess(before, after);
    expect(result.groups[0]).toMatchObject({
      nominalWavesDelta: 0,
      usableWavesDelta: 1,
      hiddenRegression: true,
      limitingPoolIdentities: ['shared'],
      after: {
        usable: {
          status: 'finite',
          minimumWaves: 2,
          largestPerSiteWaves: 1,
          contentionWaves: 1,
        },
      },
    });
  });

  it('evaluates independent pools separately and reports all tied limiting pools', () => {
    const before = snapshot(
      [site('fn', 'a', 6, 'alpha', 6), site('fn', 'b', 6, 'beta', 6)],
      [group('g', 'a', 'b')],
      [reservation('alpha', 0), reservation('beta', 0)],
    );
    const after = snapshot(
      [site('fn', 'a', 6, 'alpha', 6), site('fn', 'b', 6, 'beta', 6)],
      [group('g', 'a', 'b')],
      [reservation('alpha', 3), reservation('beta', 4)],
    );

    const result = assess(before, after);
    expect(result.groups[0]).toMatchObject({
      nominalWavesDelta: 0,
      usableWavesDelta: 2,
      hiddenRegression: true,
      limitingPoolIdentities: ['beta'],
      after: {
        usable: {
          status: 'finite',
          minimumWaves: 3,
          limitingPoolIdentities: ['beta'],
        },
        pools: [
          {
            poolIdentity: 'alpha',
            callCount: 6,
            nominalCapacity: 6,
            reservedConnections: 3,
            usableCapacity: 3,
            nominalWaves: 1,
            usableStatus: 'finite',
            usableWaves: 2,
          },
          {
            poolIdentity: 'beta',
            callCount: 6,
            nominalCapacity: 6,
            reservedConnections: 4,
            usableCapacity: 2,
            nominalWaves: 1,
            usableStatus: 'finite',
            usableWaves: 3,
          },
        ],
      },
    });

    const tied = snapshot(
      [site('fn', 'a', 6, 'beta', 6), site('fn', 'b', 6, 'alpha', 6)],
      [group('g', 'a', 'b')],
      [reservation('beta', 4), reservation('alpha', 4)],
    );
    expect(assess(before, tied).groups[0]?.limitingPoolIdentities).toEqual(['alpha', 'beta']);
  });

  it('handles zero calls as zero finite waves even when all connections are reserved', () => {
    const data = snapshot(
      [site('fn', 'a', 0, 'pool', 4), site('fn', 'b', 0, 'pool', 4)],
      [group('idle', 'a', 'b')],
      [reservation('pool', 4)],
    );

    const result = assess(data, data);
    expect(result.status).toBe('complete');
    expect(result.groups[0]).toMatchObject({
      nominalWavesDelta: 0,
      usableWavesDelta: 0,
      usableRegression: false,
      hiddenRegression: false,
      limitingPoolIdentities: [],
      after: {
        nominalMinimumWaves: 0,
        nominalLimitingPoolIdentities: [],
        usable: {
          status: 'finite',
          minimumWaves: 0,
          limitingPoolIdentities: [],
          largestPerSiteWaves: 0,
          contentionWaves: 0,
        },
      },
    });
  });

  it('treats all connections reserved with pending work as blocked rather than finite delay', () => {
    const before = snapshot(
      [site('fn', 'a', 2, 'pool', 4), site('fn', 'b', 3, 'other', 5)],
      [group('g', 'a', 'b')],
      [reservation('pool', 2), reservation('other', 0)],
    );
    const after = snapshot(
      [site('fn', 'a', 2, 'pool', 4), site('fn', 'b', 3, 'other', 5)],
      [group('g', 'a', 'b')],
      [reservation('pool', 4), reservation('other', 0)],
    );

    const result = assess(before, after);
    expect(result.status).toBe('complete');
    expect(result.groups[0]).toMatchObject({
      nominalWavesDelta: 0,
      usableWavesDelta: null,
      usableRegression: true,
      hiddenRegression: true,
      limitingPoolIdentities: ['pool'],
      before: {
        usable: { status: 'finite', minimumWaves: 1 },
      },
      after: {
        nominalMinimumWaves: 1,
        usable: {
          status: 'blocked',
          blockedPoolIdentities: ['pool'],
        },
        pools: [
          {
            poolIdentity: 'other',
            usableCapacity: 5,
            usableStatus: 'finite',
            usableWaves: 1,
          },
          {
            poolIdentity: 'pool',
            usableCapacity: 0,
            usableStatus: 'blocked',
            usableWaves: null,
          },
        ],
      },
    });
  });

  it('handles exact division and partial final waves against usable capacity', () => {
    const exact = snapshot(
      [site('fn', 'a', 4, 'p', 6), site('fn', 'b', 2, 'p', 6)],
      [group('g', 'a', 'b')],
      [reservation('p', 3)],
    );
    const partial = snapshot(
      [site('fn', 'a', 5, 'p', 6), site('fn', 'b', 2, 'p', 6)],
      [group('g', 'a', 'b')],
      [reservation('p', 3)],
    );

    expect(assess(exact, exact).groups[0]?.after.usable).toMatchObject({
      status: 'finite',
      minimumWaves: 2,
    });
    expect(assess(partial, partial).groups[0]?.after.usable).toMatchObject({
      status: 'finite',
      minimumWaves: 3,
    });
  });

  it('does not mark regression as hidden when nominal minimum waves also increased', () => {
    const before = snapshot([site('fn', 'a', 3, 'p', 6)], [group('g', 'a')], [reservation('p', 2)]);
    const after = snapshot([site('fn', 'a', 7, 'p', 6)], [group('g', 'a')], [reservation('p', 2)]);

    expect(assess(before, after).groups[0]).toMatchObject({
      nominalWavesDelta: 1,
      usableWavesDelta: 1,
      usableRegression: true,
      hiddenRegression: false,
    });
  });

  it('rejects inconsistent or malformed reservations', () => {
    const exceedsCapacity = snapshot(
      [site('fn', 'a', 1, 'p', 4)],
      [group('g', 'a')],
      [reservation('p', 5)],
    );
    const duplicate = snapshot(
      [site('fn', 'a', 1, 'p', 4)],
      [group('g', 'a')],
      [reservation('p', 1), reservation('p', 1)],
    );
    const negative = snapshot(
      [site('fn', 'a', 1, 'p', 4)],
      [group('g', 'a')],
      [reservation('p', -1)],
    );
    const nonInteger = snapshot(
      [site('fn', 'a', 1, 'p', 4)],
      [group('g', 'a')],
      [reservation('p', 1.5)],
    );
    const unknownPool = snapshot(
      [site('fn', 'a', 1, 'p', 4)],
      [group('g', 'a')],
      [reservation('p', 1), reservation('other', 0)],
    );
    const badText = snapshot(
      [site('fn', 'a', 1, 'p', 4)],
      [group('g', 'a')],
      [reservation(' p ', 0)],
    );
    const missingArray = {
      complete: true,
      sites: [site('fn', 'a', 1, 'p', 4)],
      groups: [group('g', 'a')],
    };

    expect(() => assess(exceedsCapacity, exceedsCapacity)).toThrow();
    expect(() => assess(duplicate, duplicate)).toThrow();
    expect(() => assess(negative, negative)).toThrow();
    expect(() => assess(nonInteger, nonInteger)).toThrow();
    expect(() => assess(unknownPool, unknownPool)).toThrow();
    expect(() => assess(badText, badText)).toThrow();
    expect(() => assess(missingArray, missingArray)).toThrow();
  });

  it('returns inconclusive for unknown membership, unknown reservations, incomplete snapshots, and overflow', () => {
    const unknownPool = snapshot([site('fn', 'a', 2, null, null)], [group('g', 'a')], []);
    const unknownCalls = snapshot(
      [site('fn', 'a', null, 'p', 4)],
      [group('g', 'a')],
      [reservation('p', 1)],
    );
    const unknownReservation = snapshot(
      [site('fn', 'a', 2, 'p', 4)],
      [group('g', 'a')],
      [reservation('p', null)],
    );
    const missingReservation = snapshot([site('fn', 'a', 2, 'p', 4)], [group('g', 'a')], []);
    const incomplete = snapshot(
      [site('fn', 'a', 2, 'p', 4)],
      [group('g', 'a')],
      [reservation('p', 1)],
      false,
    );
    const overflow = snapshot(
      [site('fn', 'a', Number.MAX_SAFE_INTEGER, 'p', 2), site('fn', 'b', 1, 'p', 2)],
      [group('g', 'a', 'b')],
      [reservation('p', 1)],
    );

    expect(assess(unknownPool, unknownPool)).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      groups: [],
    });
    expect(assess(unknownCalls, unknownCalls)).toMatchObject({ status: 'inconclusive' });
    expect(assess(unknownReservation, unknownReservation)).toMatchObject({
      status: 'inconclusive',
    });
    expect(assess(missingReservation, missingReservation)).toMatchObject({
      status: 'inconclusive',
    });
    expect(assess(incomplete, incomplete)).toMatchObject({ status: 'inconclusive' });
    expect(assess(overflow, overflow)).toMatchObject({ status: 'inconclusive' });
  });
});
