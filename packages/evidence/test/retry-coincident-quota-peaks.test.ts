import { describe, expect, it } from 'vitest';
import {
  assessRetryCoincidentQuotaPeaks,
  RETRY_COINCIDENT_QUOTA_PEAKS_VERSION,
  type RetryCoincidentQuotaPeaksInput,
} from '../src/retry-coincident-quota-peaks.js';

const source = { repository: 'repo', revision: 'abc123', path: 'src/retry.ts', line: 12 };
const otherSource = { ...source, line: 28 };

const run = (input: unknown) =>
  assessRetryCoincidentQuotaPeaks(input as RetryCoincidentQuotaPeaksInput);

describe('retry coincident quota peaks', () => {
  it('detects a burst straddling a fixed bucket boundary', () => {
    const result = run({
      quotas: [{ quotaId: 'shared', limit: 3, windowDuration: 10, scheduleIds: ['a', 'b'] }],
      schedules: [
        { scheduleId: 'a', quotaId: 'shared', retryTimestamps: [8, 9], source },
        { scheduleId: 'b', quotaId: 'shared', retryTimestamps: [10, 11], source: otherSource },
      ],
    });
    expect(result).toMatchObject({
      validatorVersion: RETRY_COINCIDENT_QUOTA_PEAKS_VERSION,
      checks: [
        {
          quotaId: 'shared',
          limit: 3,
          windowDuration: 10,
          status: 'exceeds',
          peakCount: 4,
          excess: 1,
          evidenceLevel: 'static_tool',
          validatorVersion: RETRY_COINCIDENT_QUOTA_PEAKS_VERSION,
          peakWitness: {
            windowStartExclusive: 1,
            windowEndInclusive: 11,
            count: 4,
            events: [
              { scheduleId: 'a', at: 8, source },
              { scheduleId: 'a', at: 9, source },
              { scheduleId: 'b', at: 10, source: otherSource },
              { scheduleId: 'b', at: 11, source: otherSource },
            ],
          },
        },
      ],
    });
  });

  it('excludes attempts at exact window expiry and counts simultaneous attempts together', () => {
    const exactExpiry = run({
      quotas: [{ quotaId: 'shared', limit: 2, windowDuration: 10, scheduleIds: ['a', 'b'] }],
      schedules: [
        { scheduleId: 'a', quotaId: 'shared', retryTimestamps: [0, 10], source },
        { scheduleId: 'b', quotaId: 'shared', retryTimestamps: [5], source: otherSource },
      ],
    });
    expect(exactExpiry.checks[0]).toMatchObject({
      status: 'fits',
      peakCount: 2,
      excess: 0,
      peakWitness: {
        windowStartExclusive: -5,
        windowEndInclusive: 5,
        count: 2,
      },
    });

    const simultaneous = run({
      quotas: [{ quotaId: 'shared', limit: 2, windowDuration: 10, scheduleIds: ['a', 'b'] }],
      schedules: [
        { scheduleId: 'a', quotaId: 'shared', retryTimestamps: [5], source },
        { scheduleId: 'b', quotaId: 'shared', retryTimestamps: [5, 5], source: otherSource },
      ],
    });
    expect(simultaneous.checks[0]).toMatchObject({
      status: 'exceeds',
      peakCount: 3,
      excess: 1,
      peakWitness: {
        windowStartExclusive: -5,
        windowEndInclusive: 5,
        count: 3,
        events: [
          { scheduleId: 'a', at: 5, source },
          { scheduleId: 'b', at: 5, source: otherSource },
          { scheduleId: 'b', at: 5, source: otherSource },
        ],
      },
    });
  });

  it('evaluates separate quotas independently', () => {
    const result = run({
      quotas: [
        { quotaId: 'quota-b', limit: 2, windowDuration: 10, scheduleIds: ['b1', 'b2'] },
        { quotaId: 'quota-a', limit: 2, windowDuration: 10, scheduleIds: ['a1', 'a2'] },
      ],
      schedules: [
        { scheduleId: 'a1', quotaId: 'quota-a', retryTimestamps: [1, 2], source },
        { scheduleId: 'a2', quotaId: 'quota-a', retryTimestamps: [3], source: otherSource },
        { scheduleId: 'b1', quotaId: 'quota-b', retryTimestamps: [1, 2], source },
        { scheduleId: 'b2', quotaId: 'quota-b', retryTimestamps: [20], source: otherSource },
      ],
    });
    expect(result.checks.map((check) => [check.quotaId, check.status, check.peakCount])).toEqual([
      ['quota-a', 'exceeds', 3],
      ['quota-b', 'fits', 2],
    ]);
  });

  it('produces identical results for reordered quotas, schedules, and retry timestamps', () => {
    const first = run({
      quotas: [
        { quotaId: 'q1', limit: 2, windowDuration: 10, scheduleIds: ['s1', 's2'] },
        { quotaId: 'q2', limit: 1, windowDuration: 5, scheduleIds: ['s3'] },
      ],
      schedules: [
        { scheduleId: 's1', quotaId: 'q1', retryTimestamps: [2, 10, 5], source },
        { scheduleId: 's2', quotaId: 'q1', retryTimestamps: [9, 1], source: otherSource },
        { scheduleId: 's3', quotaId: 'q2', retryTimestamps: [12, 0], source },
      ],
    });
    const reordered = run({
      quotas: [
        { quotaId: 'q2', limit: 1, windowDuration: 5, scheduleIds: ['s3'] },
        { quotaId: 'q1', limit: 2, windowDuration: 10, scheduleIds: ['s2', 's1'] },
      ],
      schedules: [
        { scheduleId: 's3', quotaId: 'q2', retryTimestamps: [0, 12], source },
        { scheduleId: 's2', quotaId: 'q1', retryTimestamps: [1, 9], source: otherSource },
        { scheduleId: 's1', quotaId: 'q1', retryTimestamps: [5, 2, 10], source },
      ],
    });
    expect(reordered).toEqual(first);
  });

  it('distinguishes unchanged totals with altered timing', () => {
    const spread = run({
      quotas: [{ quotaId: 'q', limit: 2, windowDuration: 10, scheduleIds: ['a', 'b'] }],
      schedules: [
        { scheduleId: 'a', quotaId: 'q', retryTimestamps: [0, 20], source },
        { scheduleId: 'b', quotaId: 'q', retryTimestamps: [10, 30], source: otherSource },
      ],
    });
    const clustered = run({
      quotas: [{ quotaId: 'q', limit: 2, windowDuration: 10, scheduleIds: ['a', 'b'] }],
      schedules: [
        { scheduleId: 'a', quotaId: 'q', retryTimestamps: [10, 12], source },
        { scheduleId: 'b', quotaId: 'q', retryTimestamps: [11, 13], source: otherSource },
      ],
    });
    expect(spread.checks[0]).toMatchObject({ status: 'fits', peakCount: 1, excess: 0 });
    expect(clustered.checks[0]).toMatchObject({ status: 'exceeds', peakCount: 4, excess: 2 });
  });

  it('returns unknown for missing schedules, missing evidence, or membership mismatch', () => {
    const missingSchedule = run({
      quotas: [{ quotaId: 'q', limit: 2, windowDuration: 10, scheduleIds: ['a', 'b'] }],
      schedules: [{ scheduleId: 'a', quotaId: 'q', retryTimestamps: [1], source }],
    });
    expect(missingSchedule.checks[0]).toMatchObject({
      status: 'unknown',
      reason: 'missing-evidence',
    });

    const missingSource = run({
      quotas: [{ quotaId: 'q', limit: 2, windowDuration: 10, scheduleIds: ['a'] }],
      schedules: [{ scheduleId: 'a', quotaId: 'q', retryTimestamps: [1] }],
    });
    expect(missingSource.checks[0]).toMatchObject({
      status: 'unknown',
      reason: 'missing-evidence',
    });

    const missingTimestamps = run({
      quotas: [{ quotaId: 'q', limit: 2, windowDuration: 10, scheduleIds: ['a'] }],
      schedules: [{ scheduleId: 'a', quotaId: 'q', source }],
    });
    expect(missingTimestamps.checks[0]).toMatchObject({
      status: 'unknown',
      reason: 'missing-evidence',
    });

    const mismatch = run({
      quotas: [{ quotaId: 'q', limit: 2, windowDuration: 10, scheduleIds: ['a'] }],
      schedules: [{ scheduleId: 'a', quotaId: 'other', retryTimestamps: [1], source }],
    });
    expect(mismatch.checks[0]).toMatchObject({
      status: 'unknown',
      reason: 'membership-mismatch',
    });
  });

  it('counts repeated source identities across distinct schedules without collapsing them', () => {
    const result = run({
      quotas: [{ quotaId: 'q', limit: 1, windowDuration: 10, scheduleIds: ['a', 'b'] }],
      schedules: [
        { scheduleId: 'a', quotaId: 'q', retryTimestamps: [4], source },
        { scheduleId: 'b', quotaId: 'q', retryTimestamps: [6], source },
      ],
    });
    expect(result.checks[0]).toMatchObject({
      status: 'exceeds',
      peakCount: 2,
      excess: 1,
      peakWitness: {
        windowStartExclusive: -4,
        windowEndInclusive: 6,
        count: 2,
        events: [
          { scheduleId: 'a', at: 4, source },
          { scheduleId: 'b', at: 6, source },
        ],
      },
    });
  });

  it('requires explicit rolling limit and duration and rejects invalid or oversized inputs', () => {
    expect(() =>
      run({
        quotas: [{ quotaId: 'q', windowDuration: 10, scheduleIds: ['a'] }],
        schedules: [{ scheduleId: 'a', quotaId: 'q', retryTimestamps: [1], source }],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        quotas: [{ quotaId: 'q', limit: 2, scheduleIds: ['a'] }],
        schedules: [{ scheduleId: 'a', quotaId: 'q', retryTimestamps: [1], source }],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        quotas: [{ quotaId: 'q', limit: 2, windowDuration: 0, scheduleIds: ['a'] }],
        schedules: [{ scheduleId: 'a', quotaId: 'q', retryTimestamps: [1], source }],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        quotas: [{ quotaId: 'q', limit: 2, windowDuration: 10, scheduleIds: ['a'] }],
        schedules: [
          {
            scheduleId: 'a',
            quotaId: 'q',
            retryTimestamps: Array(1001).fill(1),
            source,
          },
        ],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        quotas: [{ quotaId: 'q', limit: 2, windowDuration: 10, scheduleIds: ['a', 'b'] }],
        schedules: [
          { scheduleId: 'a', quotaId: 'q', retryTimestamps: Array(600).fill(1), source },
          { scheduleId: 'b', quotaId: 'q', retryTimestamps: Array(401).fill(1), source },
        ],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        quotas: [{ quotaId: 'q', limit: 2, windowDuration: 10, scheduleIds: ['a'] }],
        schedules: [
          { scheduleId: 'a', quotaId: 'q', retryTimestamps: [1], source },
          { scheduleId: 'a', quotaId: 'q', retryTimestamps: [2], source },
        ],
      }),
    ).toThrow('invalid normalized input');
  });
});
