import { describe, expect, it } from 'vitest';
import {
  assessRetryBackoffResetWindows,
  RETRY_BACKOFF_RESET_WINDOW_VERSION,
  type RetryBackoffResetWindowPolicy,
} from '../src/retry-backoff-reset-window.js';

const source = { repository: 'repo', revision: 'abc123', path: 'src/retry.ts', line: 12 };
const policy: RetryBackoffResetWindowPolicy = {
  policyId: 'request-retry',
  source,
  attemptCap: 3,
  resetInterval: { value: 10, unit: 'ms' },
  boundary: 'inclusive',
  clockOrigin: 'after-failure',
  gaps: [
    { delay: { value: 4, unit: 'ms' }, retryScheduled: true },
    { delay: { value: 10, unit: 'ms' }, retryScheduled: true },
    { delay: { value: 30, unit: 'ms' }, retryScheduled: false },
  ],
};
const run = (policies: unknown[]) =>
  assessRetryBackoffResetWindows(policies as RetryBackoffResetWindowPolicy[]);

describe('retry backoff reset windows', () => {
  it('reports an inclusive equality reset before the attempt cap with source attribution', () => {
    expect(run([policy]).checks[0]).toMatchObject({
      status: 'reset-before-cap',
      resetAfterAttempt: 2,
      nextAttempt: 3,
      delayMs: 10,
      resetIntervalMs: 10,
      source,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_RESET_WINDOW_VERSION,
    });
  });

  it('applies exclusive equality and reports a strictly longer gap', () => {
    const [equal, longer] = run([
      {
        ...policy,
        policyId: 'exclusive-equal',
        boundary: 'exclusive',
        gaps: [
          { delay: { value: 10, unit: 'ms' }, retryScheduled: true },
          policy.gaps[1]!,
          policy.gaps[2]!,
        ],
      },
      {
        ...policy,
        policyId: 'exclusive-longer',
        boundary: 'exclusive',
        gaps: [
          { delay: { value: 11, unit: 'ms' }, retryScheduled: true },
          policy.gaps[1]!,
          policy.gaps[2]!,
        ],
      },
    ]).checks;
    expect(equal?.status).toBe('no-reset-before-cap');
    expect(longer).toMatchObject({ status: 'reset-before-cap', delayMs: 11 });
  });

  it('ignores a reset window reached only after the final possible attempt', () => {
    expect(
      run([
        {
          ...policy,
          gaps: [
            { delay: { value: 2, unit: 'ms' }, retryScheduled: true },
            { delay: { value: 3, unit: 'ms' }, retryScheduled: true },
            { delay: { value: 10, unit: 'ms' }, retryScheduled: false },
          ],
        },
      ]).checks[0]?.status,
    ).toBe('no-reset-before-cap');
  });

  it('handles a single attempt without inventing a retry gap', () => {
    expect(
      run([
        {
          ...policy,
          attemptCap: 1,
          gaps: [{ delay: { value: 10, unit: 'ms' }, retryScheduled: false }],
        },
      ]).checks[0],
    ).toMatchObject({ status: 'no-reset-before-cap' });
  });

  it('converts supplied units exactly and responds to a changed interval', () => {
    const [same, changed] = run([
      {
        ...policy,
        policyId: 'same-interval',
        resetInterval: { value: 1, unit: 's' },
        gaps: [
          { delay: { value: 1, unit: 's' }, retryScheduled: true },
          policy.gaps[1]!,
          policy.gaps[2]!,
        ],
      },
      {
        ...policy,
        policyId: 'changed-interval',
        resetInterval: { value: 1001, unit: 'ms' },
        gaps: [
          { delay: { value: 1, unit: 's' }, retryScheduled: true },
          policy.gaps[1]!,
          policy.gaps[2]!,
        ],
      },
    ]).checks;
    expect(same?.status).toBe('reset-before-cap');
    expect(changed?.status).toBe('no-reset-before-cap');
  });

  it('checks mixed policies independently and leaves unknown origins or incomplete schedules inconclusive', () => {
    const results = run([
      policy,
      {
        ...policy,
        policyId: 'no-reset',
        gaps: policy.gaps.map((gap) => ({ ...gap, delay: { value: 1, unit: 'ms' as const } })),
      },
      { ...policy, policyId: 'unknown-clock', clockOrigin: 'unknown' },
      { ...policy, policyId: 'incomplete', gaps: policy.gaps.slice(0, 2) },
    ]).checks;
    expect(results.map((result) => result.status)).toEqual([
      'reset-before-cap',
      'no-reset-before-cap',
      'inconclusive',
      'inconclusive',
    ]);
  });

  it('marks unsafe unit conversions inconclusive', () => {
    expect(
      run([{ ...policy, resetInterval: { value: Number.MAX_SAFE_INTEGER, unit: 's' } }]).checks[0]
        ?.status,
    ).toBe('inconclusive');
    expect(
      run([
        {
          ...policy,
          policyId: 'unsafe-delay',
          gaps: [
            { delay: { value: Number.MAX_SAFE_INTEGER, unit: 's' }, retryScheduled: true },
            policy.gaps[1]!,
            policy.gaps[2]!,
          ],
        },
      ]).checks[0]?.status,
    ).toBe('inconclusive');
  });
});
