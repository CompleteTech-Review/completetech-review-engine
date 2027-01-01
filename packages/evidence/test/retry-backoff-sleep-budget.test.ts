import { describe, expect, it } from 'vitest';
import {
  compareRetryBackoffSleepBudgets,
  type RetryBackoffSleepBudgetSnapshot,
} from '../src/retry-backoff-sleep-budget.js';

const source = { repository: 'repo', revision: 'base1', path: 'src/retry.ts', line: 8 };
const policy = {
  id: 'request',
  source,
  retainedOperations: ['read', 'write'],
  errorClasses: ['timeout', 'unavailable'],
  sleepAllowanceMs: 20,
  retryDelayBoundsMs: [
    { min: 4, max: 8 },
    { min: 5, max: 9 },
    { min: 6, max: 10 },
  ],
};
const snapshot = (
  revision: string,
  policies: RetryBackoffSleepBudgetSnapshot['policies'],
): RetryBackoffSleepBudgetSnapshot => ({ repository: 'repo', revision, complete: true, policies });
const compare = (
  beforePolicies: RetryBackoffSleepBudgetSnapshot['policies'],
  afterPolicies: RetryBackoffSleepBudgetSnapshot['policies'] = beforePolicies,
) =>
  compareRetryBackoffSleepBudgets({
    before: snapshot('base1', beforePolicies),
    after: snapshot(
      'head1',
      afterPolicies.map((item) => ({
        ...item,
        ...(item.source ? { source: { ...item.source, revision: 'head1' } } : {}),
      })),
    ),
  });

describe('retry backoff sleep budget comparison', () => {
  it('detects cumulative wait budget excess from delay bounds alone', () => {
    expect(compare([policy]).diagnostics[0]).toMatchObject({
      status: 'compared',
      before: {
        earliestMayExhaustAttempt: 4,
        mayExhaustWaitMs: 27,
        earliestMustExhaustAttempt: null,
        maximumCumulativeWaitMs: 27,
        minimumCumulativeWaitMs: 15,
      },
      retainedOperations: { before: ['read', 'write'], after: ['read', 'write'] },
      errorClasses: { before: ['timeout', 'unavailable'], after: ['timeout', 'unavailable'] },
      evidenceLevel: 'static_tool',
    });
  });

  it('uses strict exhaustion so equality fits, and handles capped delay values as supplied', () => {
    expect(
      compare([
        {
          ...policy,
          sleepAllowanceMs: 12,
          retryDelayBoundsMs: [
            { min: 5, max: 7 },
            { min: 5, max: 5 },
          ],
        },
      ]).diagnostics[0],
    ).toMatchObject({
      before: {
        earliestMayExhaustAttempt: null,
        earliestMustExhaustAttempt: null,
        maximumCumulativeWaitMs: 12,
      },
    });
    expect(
      compare([{ ...policy, sleepAllowanceMs: 4, retryDelayBoundsMs: [{ min: 2, max: 5 }] }])
        .diagnostics[0],
    ).toMatchObject({ before: { earliestMayExhaustAttempt: 2, mayExhaustWaitMs: 5 } });
  });

  it('handles no retry and zero allowance explicitly', () => {
    expect(
      compare([{ ...policy, sleepAllowanceMs: 0, retryDelayBoundsMs: [] }]).diagnostics[0],
    ).toMatchObject({
      before: {
        earliestMayExhaustAttempt: null,
        earliestMustExhaustAttempt: null,
        maximumCumulativeWaitMs: 0,
      },
    });
    expect(
      compare([{ ...policy, sleepAllowanceMs: 0, retryDelayBoundsMs: [{ min: 0, max: 1 }] }])
        .diagnostics[0],
    ).toMatchObject({ before: { earliestMayExhaustAttempt: 2, mayExhaustWaitMs: 1 } });
  });

  it('compares retained operations and error classes on both revisions', () => {
    expect(
      compare(
        [policy],
        [
          {
            ...policy,
            source: { ...source, revision: 'head1' },
            retainedOperations: ['read'],
            errorClasses: ['timeout', 'reset'],
          },
        ],
      ).diagnostics[0],
    ).toMatchObject({
      retainedOperations: { before: ['read', 'write'], after: ['read'] },
      errorClasses: { before: ['timeout', 'unavailable'], after: ['reset', 'timeout'] },
    });
  });

  it('reports missing bounds and overflow as inconclusive', () => {
    expect(compare([{ ...policy, retryDelayBoundsMs: undefined }]).diagnostics[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'missing-evidence',
    });
    expect(
      compare([
        {
          ...policy,
          sleepAllowanceMs: Number.MAX_SAFE_INTEGER,
          retryDelayBoundsMs: [
            { min: Number.MAX_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER },
            { min: 1, max: 1 },
            { min: 0, max: 0 },
          ],
        },
      ]).diagnostics[0],
    ).toMatchObject({ status: 'inconclusive', reason: 'unsafe-arithmetic' });
    expect(
      compare([
        { ...policy, retryDelayBoundsMs: [{ min: 2 }, { min: 0, max: 0 }, { min: 0, max: 0 }] },
      ]).diagnostics[0],
    ).toMatchObject({ status: 'inconclusive', reason: 'missing-evidence' });
    expect(compare([policy], []).diagnostics[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'missing-policy',
    });
  });
});
