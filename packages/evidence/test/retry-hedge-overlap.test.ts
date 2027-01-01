import { describe, expect, it } from 'vitest';
import {
  assessRetryHedgeOverlap,
  RETRY_HEDGE_OVERLAP_VERSION,
  type RetryHedgeOverlapPolicy,
} from '../src/retry-hedge-overlap.js';

const source = { repository: 'repo', revision: 'abc123', path: 'src/retry.ts', line: 12 };
const policy: RetryHedgeOverlapPolicy = {
  source,
  simultaneousAttemptLimit: 1,
  deadlineMs: 100,
  attempts: [
    { startOffsetMs: 0, maxDurationMs: 20, cancellationBeforeNext: 'not-guaranteed' },
    { startOffsetMs: 30, maxDurationMs: 20 },
  ],
};
const run = (policies: unknown[]) => assessRetryHedgeOverlap(policies as RetryHedgeOverlapPolicy[]);

describe('bounded retry hedge overlap', () => {
  it('keeps sequential retries within the simultaneous attempt budget', () => {
    expect(run([policy]).checks[0]).toMatchObject({
      status: 'fits',
      simultaneousAttemptLimit: 1,
      maximumOverlap: 1,
      deadlineMs: 100,
      source,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_HEDGE_OVERLAP_VERSION,
    });
  });

  it('reports the first excess and active attempt ordinals for simultaneous starts', () => {
    expect(
      run([
        {
          ...policy,
          simultaneousAttemptLimit: 2,
          attempts: [
            { startOffsetMs: 10, maxDurationMs: 40, cancellationBeforeNext: 'not-guaranteed' },
            { startOffsetMs: 10, maxDurationMs: 30, cancellationBeforeNext: 'not-guaranteed' },
            { startOffsetMs: 20, maxDurationMs: 10 },
          ],
        },
      ]).checks[0],
    ).toMatchObject({
      status: 'exceeds',
      maximumOverlap: 3,
      firstExcessAtMs: 20,
      participatingAttemptOrdinals: [1, 2, 3],
    });
  });

  it('does not overlap touching half-open intervals', () => {
    expect(
      run([
        {
          ...policy,
          attempts: [
            { startOffsetMs: 0, maxDurationMs: 10, cancellationBeforeNext: 'not-guaranteed' },
            { startOffsetMs: 10, maxDurationMs: 10 },
          ],
        },
      ]).checks[0],
    ).toMatchObject({ status: 'fits', maximumOverlap: 1 });
  });

  it('clips a guaranteed cancellation at the next attempt start', () => {
    expect(
      run([
        {
          ...policy,
          attempts: [
            { startOffsetMs: 0, maxDurationMs: 80, cancellationBeforeNext: 'guaranteed' },
            { startOffsetMs: 10, maxDurationMs: 20 },
          ],
        },
      ]).checks[0],
    ).toMatchObject({ status: 'fits', maximumOverlap: 1 });
  });

  it('clips attempts at the common request deadline', () => {
    expect(
      run([
        {
          ...policy,
          simultaneousAttemptLimit: 1,
          deadlineMs: 15,
          attempts: [
            { startOffsetMs: 0, maxDurationMs: 50, cancellationBeforeNext: 'not-guaranteed' },
            { startOffsetMs: 15, maxDurationMs: 50 },
          ],
        },
      ]).checks[0],
    ).toMatchObject({ status: 'fits', maximumOverlap: 1 });
  });

  it('returns unknown when timing or cancellation semantics are unresolved', () => {
    for (const invalid of [
      { ...policy, attempts: [{ startOffsetMs: 0, cancellationBeforeNext: 'not-guaranteed' }] },
      {
        ...policy,
        attempts: [
          { startOffsetMs: 0, maxDurationMs: 20 },
          { startOffsetMs: 10, maxDurationMs: 20 },
        ],
      },
      {
        ...policy,
        attempts: [
          { startOffsetMs: 0, maxDurationMs: 20, cancellationBeforeNext: 'unknown' },
          { startOffsetMs: 10, maxDurationMs: 20 },
        ],
      },
      { ...policy, source: undefined },
    ])
      expect(run([invalid]).checks[0]?.status).toBe('unknown');
  });

  it('returns unknown for unsafe arithmetic and nonmonotonic attempt order', () => {
    expect(
      run([
        {
          ...policy,
          attempts: [
            {
              startOffsetMs: Number.MAX_SAFE_INTEGER,
              maxDurationMs: 1,
              cancellationBeforeNext: 'not-guaranteed',
            },
            { startOffsetMs: Number.MAX_SAFE_INTEGER, maxDurationMs: 1 },
          ],
        },
      ]).checks[0],
    ).toMatchObject({ status: 'unknown', reason: 'unsafe-arithmetic' });
    expect(
      run([
        {
          ...policy,
          attempts: [
            { startOffsetMs: 10, maxDurationMs: 10, cancellationBeforeNext: 'not-guaranteed' },
            { startOffsetMs: 0, maxDurationMs: 10 },
          ],
        },
      ]).checks[0],
    ).toMatchObject({ status: 'unknown', reason: 'inconsistent-attempt-order' });
  });
});
