import { describe, expect, it } from 'vitest';
import { reviewQueueRetentionCohortFit } from '../src/queue-retention-cohort-fit.js';

const base = {
  snapshot: {
    queue: { scope: 'billing', name: 'invoices' },
    revision: 'queue@head02',
    location: { file: 'queues.yaml', line: 12 },
    retentionMilliseconds: 10_000,
    fifo: true,
    ageInventory: 'complete',
    totalMessages: 10,
    cohorts: [
      { age: { kind: 'known', milliseconds: 8_000 }, count: 2 },
      { age: { kind: 'known', milliseconds: 2_000 }, count: 8 },
    ],
  },
  capacity: {
    queue: { scope: 'billing', name: 'invoices' },
    revision: 'queue@head02',
    netDrainThroughput: { kind: 'known', messagesPerSecond: 2 },
  },
};

const review = (
  snapshotOverrides: Record<string, unknown> = {},
  capacityOverrides: Record<string, unknown> = {},
) =>
  reviewQueueRetentionCohortFit({
    snapshot: { ...base.snapshot, ...snapshotOverrides },
    capacity: { ...base.capacity, ...capacityOverrides },
  });

describe('offline queue retention cohort fit', () => {
  it('accepts exact completion at each cohort deadline and groups equal ages', () => {
    expect(
      review({
        totalMessages: 6,
        cohorts: [
          { age: { kind: 'known', milliseconds: 8_000 }, count: 2 },
          { age: { kind: 'known', milliseconds: 8_000 }, count: 1 },
          { age: { kind: 'known', milliseconds: 7_000 }, count: 3 },
        ],
      }),
    ).toMatchObject({
      code: 'within-retention',
      cohorts: [
        {
          ageMilliseconds: 8_000,
          count: 3,
          cumulativeMessages: 3,
          projectedCompletionMilliseconds: '1500',
          status: 'within-retention',
        },
        {
          ageMilliseconds: 7_000,
          count: 3,
          cumulativeMessages: 6,
          projectedCompletionMilliseconds: '3000',
          status: 'within-retention',
        },
      ],
      evidenceLevel: 'model_inferred',
    });
  });

  it('lets an older small cohort fit before a larger young cohort', () => {
    expect(
      review(
        {
          retentionMilliseconds: 20_000,
          totalMessages: 101,
          cohorts: [
            { age: { kind: 'known', milliseconds: 19_000 }, count: 1 },
            { age: { kind: 'known', milliseconds: 0 }, count: 100 },
          ],
          // Cumulative completion is 10.1s, which fits the young cohort's 20s deadline.
        },
        { netDrainThroughput: { kind: 'known', messagesPerSecond: 10 } },
      ),
    ).toMatchObject({ code: 'within-retention' });
  });

  it('reports the first cohort whose cumulative completion misses its deadline', () => {
    expect(
      review(
        {
          totalMessages: 11,
          cohorts: [
            { age: { kind: 'known', milliseconds: 8_000 }, count: 1 },
            { age: { kind: 'known', milliseconds: 7_000 }, count: 10 },
          ],
        },
        { netDrainThroughput: { kind: 'known', messagesPerSecond: 1 } },
      ),
    ).toMatchObject({
      code: 'projected-shortfall',
      firstShortfallAgeMilliseconds: 7_000,
      cohorts: [
        {
          ageMilliseconds: 8_000,
          projectedCompletionMilliseconds: '1000',
          status: 'within-retention',
        },
        {
          ageMilliseconds: 7_000,
          projectedCompletionMilliseconds: '11000',
          shortfallMilliseconds: '8000',
          status: 'projected-shortfall',
        },
      ],
    });
  });

  it('preserves incomplete ages and missing capacity as unknown outcomes', () => {
    expect(
      review({
        ageInventory: 'partial',
        totalMessages: 5,
        cohorts: [
          { age: { kind: 'known', milliseconds: 1_000 }, count: 3 },
          { age: { kind: 'unknown' }, count: 2 },
        ],
      }),
    ).toMatchObject({ code: 'age-incomplete', unknownMessages: 2 });
    expect(review({}, { netDrainThroughput: { kind: 'missing' } })).toMatchObject({
      code: 'capacity-missing',
      cohorts: [{ status: 'capacity-missing' }, { status: 'capacity-missing' }],
    });
  });

  it('distinguishes expired cohorts and handles large products exactly', () => {
    expect(
      review({
        totalMessages: 1,
        cohorts: [{ age: { kind: 'known', milliseconds: 10_001 }, count: 1 }],
      }),
    ).toMatchObject({ code: 'already-expired', cohorts: [{ status: 'already-expired' }] });
    expect(
      review(
        {
          totalMessages: Number.MAX_SAFE_INTEGER,
          cohorts: [{ age: { kind: 'known', milliseconds: 0 }, count: Number.MAX_SAFE_INTEGER }],
          retentionMilliseconds: Number.MAX_SAFE_INTEGER,
        },
        { netDrainThroughput: { kind: 'known', messagesPerSecond: 1 } },
      ),
    ).toMatchObject({
      cohorts: [{ projectedCompletionMilliseconds: '9007199254740991000' }],
    });
  });

  it('rejects inconsistent totals, non-FIFO ordering and mismatched capacity', () => {
    expect(() => review({ totalMessages: 9 })).toThrow(/total/);
    expect(() => review({ fifo: false })).toThrow(/FIFO/);
    expect(() =>
      review({
        cohorts: [
          { age: { kind: 'known', milliseconds: 1_000 }, count: 5 },
          { age: { kind: 'known', milliseconds: 2_000 }, count: 5 },
        ],
      }),
    ).toThrow(/oldest-to-youngest/);
    expect(() => review({}, { revision: 'other' })).toThrow(/revision/);
  });
});
