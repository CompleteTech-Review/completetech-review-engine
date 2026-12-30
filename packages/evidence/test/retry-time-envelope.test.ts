import { describe, expect, it } from 'vitest';
import {
  assessRetryTimeEnvelopes,
  RETRY_TIME_ENVELOPE_VERSION,
  type RetryTimeEnvelopePolicy,
} from '../src/retry-time-envelope.js';

const source = { repository: 'repo', revision: 'abc123', path: 'src/retry.ts', line: 12 };
const policy: RetryTimeEnvelopePolicy = {
  source,
  totalAttempts: 3,
  perAttemptMs: 20,
  retryDelayBoundsMs: [{ max: 5 }, { max: 7 }],
  deadlineMs: 80,
};
const run = (policies: unknown[]) =>
  assessRetryTimeEnvelopes(policies as RetryTimeEnvelopePolicy[]);

describe('bounded retry time envelopes', () => {
  it('counts one attempt and zero retries', () => {
    expect(
      run([{ ...policy, totalAttempts: 1, retryDelayBoundsMs: [], deadlineMs: 20 }]).checks[0],
    ).toMatchObject({ status: 'fits', worstCaseMs: 20, deadlineMs: 20, excessMs: 0 });
  });

  it('accepts an exact fit and reports measured excess with its source', () => {
    const [fit, over] = run([
      { ...policy, deadlineMs: 72 },
      { ...policy, deadlineMs: 70 },
    ]).checks;
    expect(fit).toMatchObject({ status: 'fits', worstCaseMs: 72, excessMs: 0 });
    expect(over).toMatchObject({
      status: 'exceeds',
      worstCaseMs: 72,
      deadlineMs: 70,
      excessMs: 2,
      source,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_TIME_ENVELOPE_VERSION,
    });
  });

  it('reports when time is exhausted before the last attempt', () => {
    expect(run([{ ...policy, perAttemptMs: 30, deadlineMs: 60 }]).checks[0]).toMatchObject({
      status: 'exceeds',
      worstCaseMs: 102,
      excessMs: 42,
    });
  });

  it('uses caller supplied capped delay bounds for every retry', () => {
    expect(
      run([
        {
          ...policy,
          totalAttempts: 2,
          perAttemptMs: 10,
          retryDelayBoundsMs: [{ max: 9 }],
          deadlineMs: 30,
        },
      ]).checks[0],
    ).toMatchObject({ status: 'fits', worstCaseMs: 29, excessMs: 0 });
  });

  it('does not make missing bounds or inconsistent attempt counts look clean', () => {
    for (const invalid of [
      { ...policy, perAttemptMs: undefined },
      { ...policy, retryDelayBoundsMs: [{ max: 5 }] },
      { ...policy, totalAttempts: 1 },
      { ...policy, deadlineMs: undefined },
      { ...policy, source: undefined },
    ])
      expect(run([invalid]).checks[0]?.status).toBe('unknown');
  });

  it('marks unsafe arithmetic unknown and bounds malformed input', () => {
    expect(() => run(Array(1001).fill(policy))).toThrow('invalid normalized input');
    expect(
      run([
        {
          ...policy,
          totalAttempts: 2,
          perAttemptMs: Number.MAX_SAFE_INTEGER,
          retryDelayBoundsMs: [{ max: 1 }],
        },
      ]).checks[0]?.status,
    ).toBe('unknown');
  });
});
