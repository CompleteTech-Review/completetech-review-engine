import { describe, expect, it } from 'vitest';
import { reviewQueuePauseDrainFit } from '../src/queue-pause-drain-fit.js';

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
  pause: {
    queue: { scope: 'billing', name: 'invoices' },
    revision: 'queue@head02',
    durationMilliseconds: 1_000,
    arrivalRateMessagesPerSecond: 1,
    postResumeServiceRateMessagesPerSecond: 3,
  },
};

const review = (overrides: Record<string, unknown> = {}) =>
  reviewQueuePauseDrainFit({ ...base, ...overrides });

describe('offline queue pause drain fit', () => {
  it('preserves the immediate baseline when the declared pause is zero', () => {
    expect(review({ pause: { ...base.pause, durationMilliseconds: 0 } })).toMatchObject({
      code: 'within-retention',
      baselineCode: 'within-retention',
      projectedDrainMilliseconds: '5000',
      pauseIntroducedShortfallMilliseconds: '0',
    });
  });

  it('accounts for pause aging and arrivals rounded up to a whole message', () => {
    expect(
      review({
        pause: {
          ...base.pause,
          durationMilliseconds: 1,
          arrivalRateMessagesPerSecond: 1,
          postResumeServiceRateMessagesPerSecond: 3,
        },
      }),
    ).toMatchObject({
      arrivalsDuringPauseMessages: '1',
      backlogAfterPauseMessages: '6',
      projectedDrainMilliseconds: '3000',
      remainingLifetimeMilliseconds: '7999',
      code: 'within-retention',
    });
  });

  it('reports a pause introduced shortfall against a fitting immediate baseline', () => {
    expect(
      review({
        snapshot: {
          ...base.snapshot,
          retentionMilliseconds: 5_000,
          oldestAge: { kind: 'known', milliseconds: 0 },
        },
        pause: {
          ...base.pause,
          durationMilliseconds: 1_000,
          arrivalRateMessagesPerSecond: 1,
          postResumeServiceRateMessagesPerSecond: 2,
        },
      }),
    ).toMatchObject({
      baselineCode: 'within-retention',
      code: 'projected-shortfall',
      projectedDrainMilliseconds: '6000',
      pauseIntroducedShortfallMilliseconds: '2000',
    });
  });

  it('distinguishes equal and insufficient service rates as no positive drain', () => {
    for (const serviceRate of [1, 0]) {
      expect(
        review({
          pause: {
            ...base.pause,
            arrivalRateMessagesPerSecond: 1,
            postResumeServiceRateMessagesPerSecond: serviceRate,
          },
        }),
      ).toMatchObject({ code: 'projected-shortfall', baselineCode: 'within-retention' });
    }
  });

  it('keeps missing age and already expired age distinct', () => {
    expect(
      review({ snapshot: { ...base.snapshot, oldestAge: { kind: 'unknown' } } }),
    ).toMatchObject({ code: 'age-unknown', baselineCode: 'age-unknown' });
    expect(
      review({
        snapshot: { ...base.snapshot, oldestAge: { kind: 'known', milliseconds: 10_001 } },
      }),
    ).toMatchObject({ code: 'already-expired', baselineCode: 'already-expired' });
  });

  it('uses exact arithmetic for large safe inputs', () => {
    const result = review({
      snapshot: { ...base.snapshot, backlogMessages: Number.MAX_SAFE_INTEGER },
      capacity: { ...base.capacity, netDrainThroughput: { kind: 'known', messagesPerSecond: 1 } },
      pause: {
        ...base.pause,
        durationMilliseconds: 0,
        arrivalRateMessagesPerSecond: 0,
        postResumeServiceRateMessagesPerSecond: 2,
      },
    });
    expect(result.projectedDrainMilliseconds).toBe('9007199254740991000');
  });

  it('rejects queue or revision mismatches and malformed rates', () => {
    expect(() =>
      review({ pause: { ...base.pause, queue: { scope: 'other', name: 'invoices' } } }),
    ).toThrow(/queue identity/);
    expect(() => review({ pause: { ...base.pause, revision: 'queue@other' } })).toThrow(/revision/);
    expect(() => review({ pause: { ...base.pause, arrivalRateMessagesPerSecond: 1.5 } })).toThrow();
  });
});
