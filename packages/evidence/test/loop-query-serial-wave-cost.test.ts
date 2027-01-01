import { describe, expect, it } from 'vitest';
import {
  LOOP_QUERY_SERIAL_WAVE_COST_ENTRY_LIMIT,
  LOOP_QUERY_SERIAL_WAVE_COST_VERSION,
  assessLoopQuerySerialWaveCost,
} from '../src/loop-query-serial-wave-cost.js';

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
  pool: poolIdentity === null || capacity === null ? null : { poolIdentity, capacity },
});

const group = (groupIdentity: string, ...siteIds: string[]) => ({
  groupIdentity,
  sites: siteIds.map((siteIdentity) => ({ functionIdentity: 'fn', siteIdentity })),
});

const revision = (
  sites: ReturnType<typeof site>[],
  groups: ReturnType<typeof group>[],
  phaseOrder: string[],
  options?: { complete?: boolean; snapshotComplete?: boolean },
) => ({
  complete: options?.complete ?? true,
  snapshot: {
    complete: options?.snapshotComplete ?? true,
    sites,
    groups,
  },
  phaseOrder,
});

describe('loop query serial wave cost', () => {
  it('identifies newly increased depth when unchanged total calls split across more serial phases', () => {
    // Before: one parallel phase on pool p (cap 5): 2 + 2 = 4 calls -> ceil(4/5) = 1 wave.
    const before = revision(
      [site('fn', 'a', 2, 'p', 5), site('fn', 'b', 2, 'p', 5)],
      [group('combined', 'a', 'b')],
      ['combined'],
    );
    // After: two serial phases on pool p (cap 5): phase 1 = ceil(2/5) = 1, phase 2 = ceil(2/5) = 1 -> total 2 waves.
    const after = revision(
      [site('fn', 'a', 2, 'p', 5), site('fn', 'b', 2, 'p', 5)],
      [group('first', 'a'), group('second', 'b')],
      ['first', 'second'],
    );

    const result = assessLoopQuerySerialWaveCost({ before, after });
    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_SERIAL_WAVE_COST_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      before: {
        totalMinimumWaves: 1,
        totalCalls: 4,
        phaseCount: 1,
        phases: [
          {
            groupIdentity: 'combined',
            minimumWaves: 1,
            largestPerSiteWaves: 1,
            contentionWaves: 0,
            totalCalls: 4,
          },
        ],
      },
      after: {
        totalMinimumWaves: 2,
        totalCalls: 4,
        phaseCount: 2,
        phases: [
          {
            groupIdentity: 'first',
            minimumWaves: 1,
            largestPerSiteWaves: 1,
            contentionWaves: 0,
            totalCalls: 2,
          },
          {
            groupIdentity: 'second',
            minimumWaves: 1,
            largestPerSiteWaves: 1,
            contentionWaves: 0,
            totalCalls: 2,
          },
        ],
      },
      minimumWavesIncreased: true,
      serialSplitIncreasedDepth: true,
    });
  });

  it('handles a phase split with unchanged total depth', () => {
    // Before: one phase, a=3 and b=3 on pool p (cap 5): ceil(6/5) = 2 waves (1 contention wave).
    const before = revision(
      [site('fn', 'a', 3, 'p', 5), site('fn', 'b', 3, 'p', 5)],
      [group('combined', 'a', 'b')],
      ['combined'],
    );
    // After: two serial phases, a=3 -> ceil(3/5) = 1 wave, b=3 -> ceil(3/5) = 1 wave; sum = 2 waves.
    const after = revision(
      [site('fn', 'a', 3, 'p', 5), site('fn', 'b', 3, 'p', 5)],
      [group('first', 'a'), group('second', 'b')],
      ['first', 'second'],
    );

    const result = assessLoopQuerySerialWaveCost({ before, after });
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.before.totalMinimumWaves).toBe(2);
    expect(result.before.phases[0]).toMatchObject({
      groupIdentity: 'combined',
      minimumWaves: 2,
      largestPerSiteWaves: 1,
      contentionWaves: 1,
      totalCalls: 6,
    });
    expect(result.after.totalMinimumWaves).toBe(2);
    expect(result.after.phaseCount).toBe(2);
    expect(result.minimumWavesIncreased).toBe(false);
    expect(result.serialSplitIncreasedDepth).toBe(false);
  });

  it('keeps parallel sites in two independent pools inside their phase minimum', () => {
    // Phase 1: poolA (11 calls, cap 5 -> 3 waves) and poolB (6 calls, cap 3 -> 2 waves) => max(3, 2) = 3 waves.
    // Phase 2: poolA (4 calls, cap 5 -> 1 wave) and poolB (5 calls, cap 3 -> 2 waves) => max(1, 2) = 2 waves.
    // Total sequential minimum = 3 + 2 = 5 waves, total calls = 11 + 6 + 4 + 5 = 26.
    const snap = revision(
      [
        site('fn', 'a1', 11, 'poolA', 5),
        site('fn', 'b1', 6, 'poolB', 3),
        site('fn', 'a2', 4, 'poolA', 5),
        site('fn', 'b2', 5, 'poolB', 3),
      ],
      [group('p2', 'a2', 'b2'), group('p1', 'a1', 'b1')],
      ['p1', 'p2'],
    );

    const result = assessLoopQuerySerialWaveCost({ before: snap, after: snap });
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.before).toEqual({
      totalMinimumWaves: 5,
      totalCalls: 26,
      phaseCount: 2,
      phases: [
        {
          groupIdentity: 'p1',
          minimumWaves: 3,
          largestPerSiteWaves: 3,
          contentionWaves: 0,
          totalCalls: 17,
        },
        {
          groupIdentity: 'p2',
          minimumWaves: 2,
          largestPerSiteWaves: 2,
          contentionWaves: 0,
          totalCalls: 9,
        },
      ],
    });
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.minimumWavesIncreased).toBe(false);
    expect(result.serialSplitIncreasedDepth).toBe(false);
  });

  it('detects increased depth from a pool capacity change without calling it a serial split', () => {
    // Same phase structure and call count, but pool capacity drops from 5 to 2:
    // Before: ceil(4/5) = 1 wave. After: ceil(4/2) = 2 waves.
    const before = revision([site('fn', 'a', 4, 'p', 5)], [group('only', 'a')], ['only']);
    const after = revision([site('fn', 'a', 4, 'p', 2)], [group('only', 'a')], ['only']);

    const result = assessLoopQuerySerialWaveCost({ before, after });
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.before.totalMinimumWaves).toBe(1);
    expect(result.after.totalMinimumWaves).toBe(2);
    expect(result.minimumWavesIncreased).toBe(true);
    expect(result.serialSplitIncreasedDepth).toBe(false);
  });

  it('accepts an empty group list with empty phaseOrder and rejects empty group membership', () => {
    const empty = revision([], [], []);
    const result = assessLoopQuerySerialWaveCost({ before: empty, after: empty });
    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_SERIAL_WAVE_COST_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      before: { totalMinimumWaves: 0, totalCalls: 0, phaseCount: 0, phases: [] },
      after: { totalMinimumWaves: 0, totalCalls: 0, phaseCount: 0, phases: [] },
      minimumWavesIncreased: false,
      serialSplitIncreasedDepth: false,
    });

    const emptyGroup = revision([site('fn', 'a', 1, 'p', 1)], [group('empty')], ['empty']);
    expect(() =>
      assessLoopQuerySerialWaveCost({ before: emptyGroup, after: emptyGroup }),
    ).toThrow();
  });

  it('rejects ambiguous site membership across phases and duplicate or unknown phase identities', () => {
    const ambiguousSite = revision(
      [site('fn', 'a', 2, 'p', 2), site('fn', 'b', 2, 'p', 2)],
      [group('p1', 'a'), group('p2', 'a', 'b')],
      ['p1', 'p2'],
    );
    expect(() =>
      assessLoopQuerySerialWaveCost({ before: ambiguousSite, after: ambiguousSite }),
    ).toThrow(/ambiguous/);

    const duplicatePhase = revision([site('fn', 'a', 2, 'p', 2)], [group('p1', 'a')], ['p1', 'p1']);
    expect(() =>
      assessLoopQuerySerialWaveCost({ before: duplicatePhase, after: duplicatePhase }),
    ).toThrow(/duplicate/);

    const unknownPhase = revision([site('fn', 'a', 2, 'p', 2)], [group('p1', 'a')], ['missing']);
    expect(() =>
      assessLoopQuerySerialWaveCost({ before: unknownPhase, after: unknownPhase }),
    ).toThrow(/unknown/);
  });

  it('returns inconclusive for incomplete sequences, unknown inputs, and unsafe totals', () => {
    const incompleteOrder = revision(
      [site('fn', 'a', 1, 'p', 2), site('fn', 'b', 1, 'p', 2)],
      [group('p1', 'a'), group('p2', 'b')],
      ['p1'],
    );
    expect(
      assessLoopQuerySerialWaveCost({ before: incompleteOrder, after: incompleteOrder }),
    ).toEqual({
      validatorVersion: LOOP_QUERY_SERIAL_WAVE_COST_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      before: null,
      after: null,
      minimumWavesIncreased: false,
      serialSplitIncreasedDepth: false,
    });

    const incompleteFlag = revision([site('fn', 'a', 1, 'p', 2)], [group('p1', 'a')], ['p1'], {
      complete: false,
    });
    expect(
      assessLoopQuerySerialWaveCost({ before: incompleteFlag, after: incompleteFlag }).status,
    ).toBe('inconclusive');

    const unsafeWaves = revision(
      [site('fn', 'a', Number.MAX_SAFE_INTEGER, 'p', 1), site('fn', 'b', 1, 'p', 1)],
      [group('p1', 'a'), group('p2', 'b')],
      ['p1', 'p2'],
    );
    expect(assessLoopQuerySerialWaveCost({ before: unsafeWaves, after: unsafeWaves }).status).toBe(
      'inconclusive',
    );
  });

  it('rejects oversized phaseOrder and malformed input objects', () => {
    const oversized = {
      complete: true,
      snapshot: { complete: true, sites: [], groups: [] },
      phaseOrder: Array.from(
        { length: LOOP_QUERY_SERIAL_WAVE_COST_ENTRY_LIMIT + 1 },
        (_, i) => `p${i}`,
      ),
    };
    expect(() => assessLoopQuerySerialWaveCost({ before: oversized, after: oversized })).toThrow();
    expect(() => assessLoopQuerySerialWaveCost(null as never)).toThrow();
  });
});
