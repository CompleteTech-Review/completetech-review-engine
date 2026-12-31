import { describe, expect, it } from 'vitest';
import { reviewQueueRetentionDrainFit } from '../src/queue-retention-drain-fit.js';

const base = {
  snapshot: {
    queue: { scope: 'billing', name: 'invoices' },
    revision: 'queue@head02',
    location: { file: 'queues.yaml', line: 12 },
    retentionMilliseconds: 10_000,
    oldestAge: { kind: 'known', milliseconds: 2_000 },
    backlogMessages: 5,
  },
  capacity: {
    queue: { scope: 'billing', name: 'invoices' },
    revision: 'queue@head02',
    netDrainThroughput: { kind: 'known', messagesPerSecond: 1 },
  },
};

const review = (
  snapshotOverrides: Record<string, unknown> = {},
  capacityOverrides: Record<string, unknown> = {},
) =>
  reviewQueueRetentionDrainFit({
    snapshot: { ...base.snapshot, ...snapshotOverrides },
    capacity: { ...base.capacity, ...capacityOverrides },
  });

describe('offline queue retention drain fit', () => {
  it('rounds projected drain time up to the next millisecond', () => {
    expect(
      review(
        { backlogMessages: 1 },
        { netDrainThroughput: { kind: 'known', messagesPerSecond: 3 } },
      ),
    ).toMatchObject({
      code: 'within-retention',
      projectedDrainMilliseconds: '334',
      remainingLifetimeMilliseconds: '8000',
    });
  });

  it('accepts an exact fit without reporting a shortfall', () => {
    expect(review({ retentionMilliseconds: 7_000, backlogMessages: 5 })).toMatchObject({
      code: 'within-retention',
      projectedDrainMilliseconds: '5000',
      remainingLifetimeMilliseconds: '5000',
      shortfallMilliseconds: '0',
    });
  });

  it('reports only a projected budget shortfall, not guaranteed message loss', () => {
    expect(review({ backlogMessages: 9 })).toMatchObject({
      code: 'projected-shortfall',
      projectedDrainMilliseconds: '9000',
      remainingLifetimeMilliseconds: '8000',
      shortfallMilliseconds: '1000',
      evidenceLevel: 'model_inferred',
    });
  });

  it('distinguishes already expired messages', () => {
    expect(review({ oldestAge: { kind: 'known', milliseconds: 10_001 } })).toMatchObject({
      code: 'already-expired',
      remainingLifetimeMilliseconds: '0',
    });
  });

  it('returns empty queues without requiring age or throughput', () => {
    expect(
      review(
        {
          backlogMessages: 0,
          oldestAge: { kind: 'unknown' },
        },
        { netDrainThroughput: { kind: 'missing' } },
      ),
    ).toMatchObject({ code: 'empty-queue' });
  });

  it('reports unknown age separately from missing throughput', () => {
    expect(review({ oldestAge: { kind: 'unknown' } })).toMatchObject({ code: 'age-unknown' });
    expect(review({}, { netDrainThroughput: { kind: 'missing' } })).toMatchObject({
      code: 'capacity-missing',
    });
  });

  it('rejects mismatched or malformed queue snapshots and unsafe arithmetic inputs', () => {
    expect(() => review({}, { queue: { scope: 'billing', name: 'other' } })).toThrow(
      /queue identity/,
    );
    expect(() => review({}, { revision: 'queue@other' })).toThrow(/revision/);
    expect(() => review({ backlogMessages: Number.MAX_SAFE_INTEGER + 1 })).toThrow();
    expect(() => review({ retentionMilliseconds: -1 })).toThrow();
    expect(() =>
      review({}, { netDrainThroughput: { kind: 'known', messagesPerSecond: 0 } }),
    ).toThrow();
    expect(() =>
      review({}, { netDrainThroughput: { kind: 'known', messagesPerSecond: 1.5 } }),
    ).toThrow();
  });
});
