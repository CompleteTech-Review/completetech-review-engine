import { describe, expect, it } from 'vitest';
import {
  compareRetryJitterDeadlineCrossings,
  type RetryJitterSchedule,
  type RetryJitterSnapshot,
} from '../src/retry-jitter-deadline-crossing.js';

const schedule = (revision: string, values: Record<string, unknown> = {}): RetryJitterSchedule =>
  ({
    operationId: 'charge',
    source: { repository: 'acme.payments', revision, path: 'src/charge.ts', line: 8 },
    attemptDurationsMs: [10, 10, 10],
    retryWaitBoundsMs: [
      { min: 2, max: 2 },
      { min: 3, max: 3 },
    ],
    deadlineMs: 25,
    deadlineRule: 'inclusive',
    ...values,
  }) as RetryJitterSchedule;
const snapshots = (
  beforeValues: Record<string, unknown> = {},
  afterValues: Record<string, unknown> = {},
): { before: RetryJitterSnapshot; after: RetryJitterSnapshot } => ({
  before: {
    repository: 'acme.payments',
    revision: 'base1',
    complete: true,
    schedules: [schedule('base1', beforeValues)],
  },
  after: {
    repository: 'acme.payments',
    revision: 'head1',
    complete: true,
    schedules: [schedule('head1', afterValues)],
  },
});
const compare = (
  beforeValues: Record<string, unknown> = {},
  afterValues: Record<string, unknown> = {},
) => compareRetryJitterDeadlineCrossings({ ...snapshots(beforeValues, afterValues) });

describe('retry jitter deadline crossings', () => {
  it('uses exact bounded offsets and permits equality only for inclusive deadlines', () => {
    expect(compare().after[0]?.retries).toEqual([
      { retry: 1, earliestStartMs: 12, latestStartMs: 12, classification: 'admissible' },
      { retry: 2, earliestStartMs: 25, latestStartMs: 25, classification: 'admissible' },
    ]);
    expect(
      compare({ deadlineRule: 'exclusive' }, { deadlineRule: 'exclusive' }).after[0]?.retries[1],
    ).toMatchObject({ classification: 'never-admissible' });
  });

  it('distinguishes jitter-dependent admission from a guaranteed miss and reports first new retry', () => {
    const result = compare(
      {
        retryWaitBoundsMs: [
          { min: 1, max: 1 },
          { min: 2, max: 2 },
        ],
      },
      {
        retryWaitBoundsMs: [
          { min: 1, max: 20 },
          { min: 2, max: 2 },
        ],
      },
    );
    expect(result.newlyAffected).toMatchObject([
      {
        operationId: 'charge',
        retry: 1,
        before: 'admissible',
        after: 'jitter-dependent',
        contributingDelayBoundsMs: [{ retry: 1, min: 1, max: 20 }],
      },
    ]);
    expect(
      compare(
        {},
        {
          retryWaitBoundsMs: [
            { min: 40, max: 50 },
            { min: 2, max: 2 },
          ],
        },
      ).after[0]?.retries[0]?.classification,
    ).toBe('never-admissible');
  });

  it('supports zero jitter and deterministic attempt durations', () => {
    expect(
      compare(
        { attemptDurationsMs: [5, 7], retryWaitBoundsMs: [{ min: 0, max: 0 }], deadlineMs: 12 },
        { attemptDurationsMs: [5, 7], retryWaitBoundsMs: [{ min: 0, max: 0 }], deadlineMs: 12 },
      ).after[0]?.retries[0],
    ).toMatchObject({ earliestStartMs: 5, latestStartMs: 5, classification: 'admissible' });
  });

  it('matches operations by identity independent of input order', () => {
    const sample = snapshots();
    const before = {
      ...sample.before,
      schedules: [schedule('base1'), { ...schedule('base1'), operationId: 'refund' }],
    };
    const after = {
      ...sample.after,
      schedules: [{ ...schedule('head1'), operationId: 'refund' }, schedule('head1')],
    };
    expect(
      compareRetryJitterDeadlineCrossings({ before, after }).after.map((item) => item.operationId),
    ).toEqual(['charge', 'refund']);
  });

  it('marks added or removed retries unassessable instead of silently skipping them', () => {
    const result = compare(
      {
        attemptDurationsMs: [10, 10],
        retryWaitBoundsMs: [{ min: 1, max: 1 }],
        deadlineMs: 100,
      },
      {
        attemptDurationsMs: [10, 10, 10],
        retryWaitBoundsMs: [
          { min: 1, max: 1 },
          { min: 90, max: 90 },
        ],
        deadlineMs: 100,
      },
    );

    expect(result.after[0]?.retries[1]).toMatchObject({
      retry: 2,
      earliestStartMs: 111,
      latestStartMs: 111,
      classification: 'never-admissible',
    });
    expect(result).toMatchObject({
      status: 'inconclusive',
      newlyAffected: [],
      unassessable: [{ operationId: 'charge', reason: 'inconsistent-attempt-count' }],
    });
  });

  it('rejects reversed bounds and marks unsafe arithmetic inconclusive', () => {
    expect(() =>
      compare(
        {},
        {
          retryWaitBoundsMs: [
            { min: 9, max: 2 },
            { min: 3, max: 3 },
          ],
        },
      ),
    ).toThrow('invalid normalized input');
    const overflow = compare(
      { attemptDurationsMs: [Number.MAX_SAFE_INTEGER, 0], retryWaitBoundsMs: [{ min: 0, max: 0 }] },
      { attemptDurationsMs: [Number.MAX_SAFE_INTEGER, 0], retryWaitBoundsMs: [{ min: 0, max: 1 }] },
    );
    expect(overflow.status).toBe('inconclusive');
    expect(overflow.unassessable[0]?.reason).toBe('unsafe-arithmetic');
  });
});
