import { describe, expect, it } from 'vitest';
import {
  assessRetryScheduleConsistency,
  RETRY_SCHEDULE_CONSISTENCY_VERSION,
  type RetrySchedulePolicy,
} from '../src/retry-schedule-consistency.js';

const source = { repository: 'repo', revision: 'abc123', path: 'src/retry.ts', line: 12 };
const policy: RetrySchedulePolicy = {
  source,
  totalAttempts: 4,
  initialDelayMs: 10,
  multiplier: 2,
  capMs: 25,
  perAttemptMs: 5,
  deadlineMs: 95,
  jitter: 'full',
};
const run = (policies: unknown[]) =>
  assessRetryScheduleConsistency(policies as RetrySchedulePolicy[]);

describe('normalized exponential retry schedule consistency', () => {
  it('counts one attempt without requiring a retry jitter declaration', () => {
    expect(
      run([{ ...policy, totalAttempts: 1, jitter: undefined, deadlineMs: 5 }]).checks[0],
    ).toMatchObject({ status: 'fits', worstCaseMs: 5, source, evidenceLevel: 'static_tool' });
  });

  it('applies an explicit cap midway and preserves envelope evidence metadata', () => {
    const result = run([policy]);
    expect(result).toMatchObject({ validatorVersion: RETRY_SCHEDULE_CONSISTENCY_VERSION });
    expect(result.checks[0]).toMatchObject({
      status: 'fits',
      worstCaseMs: 75,
      deadlineMs: 95,
      excessMs: 0,
      source,
      evidenceLevel: 'static_tool',
    });
  });

  it('supports a constant delay and includes the exact deadline as a fit', () => {
    expect(run([{ ...policy, multiplier: 1, capMs: 10, deadlineMs: 50 }]).checks[0]).toMatchObject({
      status: 'fits',
      worstCaseMs: 50,
      deadlineMs: 50,
    });
  });

  it('caps before an extreme multiplier can overflow', () => {
    expect(
      run([
        {
          ...policy,
          totalAttempts: 3,
          initialDelayMs: 10,
          multiplier: Number.MAX_SAFE_INTEGER,
          capMs: 20,
          perAttemptMs: 1,
          deadlineMs: 33,
        },
      ]).checks[0],
    ).toMatchObject({ status: 'fits', worstCaseMs: 33 });
  });

  it('reports missing or unsupported jitter as unknown when retries are present', () => {
    for (const [candidate, reason] of [
      [{ ...policy, jitter: undefined }, 'missing-evidence'],
      [{ ...policy, jitter: 'decorrelated' }, 'unsupported-jitter'],
    ] as const)
      expect(run([candidate]).checks[0]).toMatchObject({
        status: 'unknown',
        reason,
        source,
        evidenceLevel: 'static_tool',
      });
  });

  it('bounds generated schedules and rejects malformed normalized values', () => {
    expect(run([{ ...policy, totalAttempts: 1002 }]).checks[0]).toMatchObject({
      status: 'unknown',
      reason: 'schedule-too-long',
    });
    for (const change of [
      { multiplier: 1.5 },
      { multiplier: 0 },
      { initialDelayMs: -1 },
      { capMs: Number.MAX_SAFE_INTEGER + 1 },
    ])
      expect(() => run([{ ...policy, ...change }])).toThrow('invalid normalized input');
  });
});
