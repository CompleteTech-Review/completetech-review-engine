import { describe, expect, it } from 'vitest';
import {
  compareRetryAttemptsAfterDeadline,
  findRetryAttemptsAfterDeadline,
  RETRY_ATTEMPTS_AFTER_DEADLINE_VERSION,
  type RetryAttemptsAfterDeadlinePolicy,
} from '../src/retry-attempts-after-deadline.js';

const source = { repository: 'acme.payments', revision: 'head1', path: 'src/retry.ts', line: 9 };
const policy = (operationId = 'charge', values: Record<string, unknown> = {}) => ({
  operationId,
  source,
  attemptMinimumMs: [10, 10, 10],
  retryDelayBoundsMs: [
    { min: 5, max: 20 },
    { min: 5, max: 20 },
  ],
  deadlineMs: 24,
  ...values,
});
const run = (items: unknown[]) =>
  findRetryAttemptsAfterDeadline(items as RetryAttemptsAfterDeadlinePolicy[]);

describe('retry attempts after deadline', () => {
  it('finds the first impossible start and counts the remaining suffix', () => {
    expect(run([policy()])).toMatchObject({
      version: RETRY_ATTEMPTS_AFTER_DEADLINE_VERSION,
      findings: [
        {
          firstUnreachableAttempt: 3,
          unreachableSuffixCount: 1,
          earliestStartMs: 30,
          deadlineMs: 24,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('allows exact deadline equality and counts a zero minimum schedule', () => {
    expect(
      run([
        policy('equal', {
          attemptMinimumMs: [10, 10],
          retryDelayBoundsMs: [{ min: 5 }],
          deadlineMs: 15,
        }),
      ]).findings,
    ).toEqual([]);
    expect(
      run([
        policy('zero', {
          attemptMinimumMs: [0, 0, 0],
          retryDelayBoundsMs: [{ min: 0 }, { min: 0 }],
          deadlineMs: 0,
        }),
      ]).findings,
    ).toEqual([]);
  });

  it('truncates at caller-confirmed early success and ignores a final delay', () => {
    expect(run([policy('success', { successfulAttempt: 2, deadlineMs: 15 })]).findings).toEqual([]);
    expect(
      run([policy('final', { attemptMinimumMs: [20], retryDelayBoundsMs: [], deadlineMs: 0 })])
        .findings,
    ).toEqual([]);
  });

  it('supports shortened schedules and reports overflow or unknown minimum jitter bounds', () => {
    expect(
      run([
        policy('short', {
          attemptMinimumMs: [10, 10],
          retryDelayBoundsMs: [{ min: 5 }],
          deadlineMs: 10,
        }),
      ]).findings,
    ).toMatchObject([{ firstUnreachableAttempt: 2, unreachableSuffixCount: 1 }]);
    expect(
      run([policy('jitter', { retryDelayBoundsMs: [{ max: 20 }, { min: 5, max: 20 }] })]).unknown,
    ).toMatchObject([{ operationId: 'jitter', reason: 'missing-evidence' }]);
    expect(
      run([
        policy('overflow', {
          attemptMinimumMs: [Number.MAX_SAFE_INTEGER, 1, 1],
          retryDelayBoundsMs: [{ min: 1 }, { min: 1 }],
        }),
      ]).unknown,
    ).toMatchObject([{ operationId: 'overflow', reason: 'unsafe-arithmetic' }]);
  });

  it('sorts diagnostics and rejects malformed or reordered duplicate identities', () => {
    const result = run([policy('z'), policy('a', { attemptMinimumMs: undefined }), policy('m')]);
    expect(result.findings.map((entry) => entry.operationId)).toEqual(['m', 'z']);
    expect(result.unknown.map((entry) => entry.operationId)).toEqual(['a']);
    expect(() => run([policy('same'), policy('same')])).toThrow('invalid normalized input');
    expect(() => run([policy('bad', { source: { ...source, path: '../secret' } })])).toThrow(
      'invalid normalized input',
    );
    expect(() => run([policy('bad', { attemptMinimumMs: [-1, 2, 3] })])).toThrow(
      'invalid normalized input',
    );
    expect(() => run(Array(1001).fill(policy()))).toThrow('invalid normalized input');
  });

  it('highlights newly unreachable attempts for retained policies independent of input order', () => {
    const before = [policy('charge', { deadlineMs: 40 }), policy('other')];
    const after = [policy('other'), policy('charge', { deadlineMs: 14 })];
    const comparison = compareRetryAttemptsAfterDeadline(before, after, ['charge']);
    expect(comparison.newUnreachableAttempts.map(({ attempt }) => attempt)).toEqual([2, 3]);
    expect(
      compareRetryAttemptsAfterDeadline([...before].reverse(), [...after].reverse(), ['charge']),
    ).toEqual(comparison);
  });
});
