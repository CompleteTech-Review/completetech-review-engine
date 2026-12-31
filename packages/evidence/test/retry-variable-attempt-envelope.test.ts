import { describe, expect, it } from 'vitest';
import {
  assessRetryVariableAttemptEnvelopes,
  type RetryVariableAttemptEnvelopePolicy,
} from '../src/retry-variable-attempt-envelope.js';
import { assessRetryTimeEnvelopes } from '../src/retry-time-envelope.js';

const source = { repository: 'repo', revision: 'abc123', path: 'src/retry.ts', line: 12 };
const base: RetryVariableAttemptEnvelopePolicy = {
  source,
  totalAttempts: 3,
  attemptTimeoutBoundsMs: [20, 20, 20],
  interveningDelayBoundsMs: [5, 7],
  deadlineMs: 72,
};
const run = (policies: unknown[]) =>
  assessRetryVariableAttemptEnvelopes(policies as RetryVariableAttemptEnvelopePolicy[]);

describe('variable retry attempt time envelopes', () => {
  it('matches the uniform helper for valid uniform schedules', () => {
    const variable = run([base]).checks[0];
    const uniform = assessRetryTimeEnvelopes([
      {
        source,
        totalAttempts: 3,
        perAttemptMs: 20,
        retryDelayBoundsMs: [{ max: 5 }, { max: 7 }],
        deadlineMs: 72,
      },
    ]).checks[0];
    expect(variable).toMatchObject({
      status: uniform?.status,
      totalDurationMs: uniform?.worstCaseMs,
    });
    expect(variable?.source).toEqual(uniform?.source);
  });

  it('finds the first over-deadline attempt and preserves a shortened final attempt total', () => {
    expect(
      run([{ ...base, attemptTimeoutBoundsMs: [30, 30, 5], deadlineMs: 60 }]).checks[0],
    ).toMatchObject({
      status: 'exceeds',
      firstExceededAttempt: 2,
      totalDurationMs: 77,
      deadlineMs: 60,
      excessMs: 17,
    });
  });

  it('accounts for front-loaded delays, zero delays, and exact fits', () => {
    const [frontLoaded, zero, exact] = run([
      {
        ...base,
        attemptTimeoutBoundsMs: [10, 10, 10],
        interveningDelayBoundsMs: [40, 0],
        deadlineMs: 55,
      },
      {
        ...base,
        attemptTimeoutBoundsMs: [10, 10, 10],
        interveningDelayBoundsMs: [0, 0],
        deadlineMs: 30,
      },
      { ...base, deadlineMs: 72 },
    ]).checks;
    expect(frontLoaded).toMatchObject({
      status: 'exceeds',
      firstExceededAttempt: 2,
      totalDurationMs: 70,
    });
    expect(zero).toMatchObject({ status: 'fits', totalDurationMs: 30, excessMs: 0 });
    expect(exact).toMatchObject({ status: 'fits', totalDurationMs: 72, excessMs: 0 });
  });

  it('returns unknown for absent, inconsistent, sparse, and unsafe bounds', () => {
    const sparse = new Array<number>(3);
    sparse[0] = 10;
    sparse[2] = 10;
    const results = run([
      { ...base, attemptTimeoutBoundsMs: undefined },
      { ...base, attemptTimeoutBoundsMs: [10, 10] },
      { ...base, interveningDelayBoundsMs: [1] },
      { ...base, attemptTimeoutBoundsMs: sparse },
      {
        ...base,
        totalAttempts: 2,
        attemptTimeoutBoundsMs: [Number.MAX_SAFE_INTEGER, 1],
        interveningDelayBoundsMs: [0],
      },
    ]).checks;
    expect(results.map((result) => result.status)).toEqual([
      'unknown',
      'unknown',
      'unknown',
      'unknown',
      'unknown',
    ]);
    expect(results[1]?.reason).toBe('inconsistent-attempt-count');
    expect(results[3]?.reason).toBe('missing-evidence');
    expect(results[4]?.reason).toBe('unsafe-arithmetic');
  });

  it('keeps output deterministic and enforces bounded top-level input', () => {
    expect(run([base]).checks).toEqual(run([base]).checks);
    expect(() => run(Array(1001).fill(base))).toThrow('invalid normalized input');
  });
});
