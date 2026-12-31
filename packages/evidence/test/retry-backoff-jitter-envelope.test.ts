import { describe, expect, it } from 'vitest';
import {
  assessRetryBackoffJitterEnvelopes,
  RETRY_BACKOFF_JITTER_ENVELOPE_VERSION,
  type RetryBackoffJitterEnvelopePolicy,
} from '../src/retry-backoff-jitter-envelope.js';

const source = { repository: 'repo', revision: 'abc123', path: 'src/retry.ts', line: 12 };
const policy: RetryBackoffJitterEnvelopePolicy = {
  source,
  totalAttempts: 3,
  perAttemptMs: 10,
  retryDelayBoundsMs: [
    { min: 2, max: 5 },
    { min: 3, max: 8 },
  ],
  deadlineMs: 40,
};
const run = (policies: unknown[]) =>
  assessRetryBackoffJitterEnvelopes(policies as RetryBackoffJitterEnvelopePolicy[]);

describe('bounded retry backoff jitter envelopes', () => {
  it('distinguishes schedules where all, some, or no delays fit', () => {
    const [allFit, someFit, noneFit] = run([
      { ...policy, deadlineMs: 43 },
      { ...policy, deadlineMs: 40 },
      { ...policy, deadlineMs: 34 },
    ]).checks;
    expect(allFit).toMatchObject({
      status: 'all-fit',
      shortestCaseMs: 35,
      longestCaseMs: 43,
      earliestAffectedAttempt: null,
      deadlineMs: 43,
      source,
    });
    expect(someFit).toMatchObject({
      status: 'some-fit',
      shortestCaseMs: 35,
      longestCaseMs: 43,
      earliestAffectedAttempt: 3,
      deadlineMs: 40,
    });
    expect(noneFit).toMatchObject({
      status: 'none-fit',
      shortestCaseMs: 35,
      longestCaseMs: 43,
      earliestAffectedAttempt: 3,
      deadlineMs: 34,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_JITTER_ENVELOPE_VERSION,
    });
  });

  it('handles equal bounds, zero delays, and one attempt', () => {
    expect(
      run([
        {
          ...policy,
          totalAttempts: 2,
          retryDelayBoundsMs: [{ min: 0, max: 0 }],
          deadlineMs: 20,
        },
        { ...policy, totalAttempts: 1, retryDelayBoundsMs: [], deadlineMs: 10 },
        {
          ...policy,
          retryDelayBoundsMs: [
            { min: 2, max: 2 },
            { min: 3, max: 3 },
          ],
          deadlineMs: 35,
        },
      ]).checks,
    ).toMatchObject([
      { status: 'all-fit', shortestCaseMs: 20, longestCaseMs: 20, earliestAffectedAttempt: null },
      { status: 'all-fit', shortestCaseMs: 10, longestCaseMs: 10, earliestAffectedAttempt: null },
      { status: 'all-fit', shortestCaseMs: 35, longestCaseMs: 35, earliestAffectedAttempt: null },
    ]);
  });

  it('uses caller supplied capped upper delay bounds', () => {
    expect(
      run([
        {
          ...policy,
          totalAttempts: 2,
          perAttemptMs: 10,
          retryDelayBoundsMs: [{ min: 2, max: 9 }],
          deadlineMs: 25,
        },
      ]).checks[0],
    ).toMatchObject({ status: 'some-fit', shortestCaseMs: 22, longestCaseMs: 29 });
  });

  it('treats exact deadline equality as fitting and locates the first affected attempt', () => {
    expect(run([{ ...policy, deadlineMs: 35 }]).checks[0]).toMatchObject({
      status: 'some-fit',
      shortestCaseMs: 35,
      longestCaseMs: 43,
      earliestAffectedAttempt: 3,
    });
    expect(
      run([
        {
          ...policy,
          totalAttempts: 3,
          perAttemptMs: 10,
          retryDelayBoundsMs: [
            { min: 0, max: 2 },
            { min: 0, max: 0 },
          ],
          deadlineMs: 11,
        },
      ]).checks[0],
    ).toMatchObject({ status: 'none-fit', earliestAffectedAttempt: 2 });
  });

  it('marks missing bounds and malformed intervals unknown', () => {
    for (const invalid of [
      { ...policy, retryDelayBoundsMs: undefined },
      { ...policy, retryDelayBoundsMs: [{ min: 1 }] },
      { ...policy, retryDelayBoundsMs: [{ max: 5 }] },
      {
        ...policy,
        retryDelayBoundsMs: [
          { min: 6, max: 5 },
          { min: 0, max: 0 },
        ],
      },
      {
        ...policy,
        retryDelayBoundsMs: [
          { min: -1, max: 5 },
          { min: 0, max: 0 },
        ],
      },
    ])
      expect(run([invalid]).checks[0]?.status).toBe('unknown');
  });

  it('marks mismatched attempt counts and unsafe totals unknown, and bounds input', () => {
    expect(run([{ ...policy, retryDelayBoundsMs: [{ min: 0, max: 1 }] }]).checks[0]).toMatchObject({
      status: 'unknown',
      reason: 'inconsistent-attempt-count',
    });
    expect(
      run([
        {
          ...policy,
          totalAttempts: 2,
          perAttemptMs: Number.MAX_SAFE_INTEGER,
          retryDelayBoundsMs: [{ min: 0, max: 1 }],
        },
      ]).checks[0],
    ).toMatchObject({ status: 'unknown', reason: 'unsafe-arithmetic' });
    expect(() => run(Array(1001).fill(policy))).toThrow('invalid normalized input');
  });
});
