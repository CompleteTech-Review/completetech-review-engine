import { describe, expect, it } from 'vitest';
import {
  checkRetryAttemptUnitParity,
  RETRY_ATTEMPT_UNIT_PARITY_VERSION,
  type RetryAttemptUnitObservation,
} from '../src/retry-attempt-unit-parity.js';

const baseSource = {
  repository: 'repo',
  revision: 'rev1',
  path: 'src/retry.ts',
  line: 12,
};

function obs(overrides: Partial<RetryAttemptUnitObservation> = {}): RetryAttemptUnitObservation {
  return {
    policyId: 'policy-a',
    operationId: 'op-charge',
    policyRevision: 'v1',
    source: { ...baseSource },
    unit: 'total_attempts',
    count: 3,
    ...overrides,
  };
}

describe('retry attempt unit parity', () => {
  it('flags the off-by-one regression where total attempts equals retries after initial', () => {
    const total = obs({ unit: 'total_attempts', count: 3, source: { ...baseSource, line: 12 } });
    const retries = obs({
      unit: 'retries_after_initial',
      count: 3,
      source: { ...baseSource, line: 28 },
    });

    const result = checkRetryAttemptUnitParity([total, retries]);

    expect(result.validatorVersion).toBe(RETRY_ATTEMPT_UNIT_PARITY_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.findings).toEqual([
      {
        status: 'contradiction',
        reason: 'attempt-retry-mismatch',
        policyId: 'policy-a',
        operationId: 'op-charge',
        policyRevision: 'v1',
        source: {
          repository: 'repo',
          revision: 'rev1',
          path: 'src/retry.ts',
          line: 12,
        },
        totalAttempts: 3,
        retriesAfterInitial: 3,
        expectedTotalAttempts: 4,
        locations: [
          { repository: 'repo', revision: 'rev1', path: 'src/retry.ts', line: 12 },
          { repository: 'repo', revision: 'rev1', path: 'src/retry.ts', line: 28 },
        ],
        evidenceLevel: 'static_tool',
        advisory: true,
        validatorVersion: RETRY_ATTEMPT_UNIT_PARITY_VERSION,
      },
    ]);
  });

  it('accepts a corrected example where total attempts is retries plus one', () => {
    const result = checkRetryAttemptUnitParity([
      obs({ unit: 'total_attempts', count: 4, source: { ...baseSource, line: 12 } }),
      obs({ unit: 'retries_after_initial', count: 3, source: { ...baseSource, line: 28 } }),
    ]);

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      status: 'consistent',
      reason: 'aligned',
      totalAttempts: 4,
      retriesAfterInitial: 3,
      expectedTotalAttempts: 4,
      advisory: true,
      evidenceLevel: 'static_tool',
    });
  });

  it('handles zero retries and one attempt as consistent, and zero total attempts as contradiction', () => {
    const aligned = checkRetryAttemptUnitParity([
      obs({ unit: 'total_attempts', count: 1 }),
      obs({ unit: 'retries_after_initial', count: 0, source: { ...baseSource, line: 20 } }),
    ]);
    expect(aligned.findings[0]).toMatchObject({
      status: 'consistent',
      reason: 'aligned',
      totalAttempts: 1,
      retriesAfterInitial: 0,
      expectedTotalAttempts: 1,
    });

    const mismatch = checkRetryAttemptUnitParity([
      obs({ unit: 'total_attempts', count: 0 }),
      obs({ unit: 'retries_after_initial', count: 0, source: { ...baseSource, line: 20 } }),
    ]);
    expect(mismatch.findings[0]).toMatchObject({
      status: 'contradiction',
      reason: 'attempt-retry-mismatch',
      totalAttempts: 0,
      retriesAfterInitial: 0,
      expectedTotalAttempts: 1,
    });
  });

  it('does not match counts supplied in different scopes or unrelated policies', () => {
    const result = checkRetryAttemptUnitParity([
      obs({ unit: 'total_attempts', count: 3 }),
      obs({
        unit: 'retries_after_initial',
        count: 3,
        operationId: 'op-other',
      }),
      obs({
        unit: 'retries_after_initial',
        count: 3,
        policyId: 'policy-b',
      }),
      obs({
        unit: 'retries_after_initial',
        count: 3,
        policyRevision: 'v2',
      }),
      obs({
        unit: 'retries_after_initial',
        count: 3,
        source: { ...baseSource, path: 'src/other.ts' },
      }),
      obs({
        unit: 'retries_after_initial',
        count: 3,
        source: { ...baseSource, revision: 'rev2' },
      }),
      obs({
        unit: 'retries_after_initial',
        count: 3,
        source: { ...baseSource, repository: 'other-repo' },
      }),
    ]);

    expect(result.findings).toEqual([]);
  });

  it('reports inconclusive for missing counts, ambiguous units, conflicting same-unit counts, and unsafe addition', () => {
    const missing = checkRetryAttemptUnitParity([
      obs({ unit: 'total_attempts', count: 3 }),
      {
        policyId: 'policy-a',
        operationId: 'op-charge',
        policyRevision: 'v1',
        source: { ...baseSource },
        unit: 'retries_after_initial',
      },
    ]);
    expect(missing.findings[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'missing-count',
    });

    const ambiguous = checkRetryAttemptUnitParity([
      obs({ unit: 'total_attempts', count: 3 }),
      obs({ unit: 'unknown', count: 3 }),
    ]);
    expect(ambiguous.findings[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'ambiguous-unit',
    });

    const sameUnitConflict = checkRetryAttemptUnitParity([
      obs({ unit: 'total_attempts', count: 3, source: { ...baseSource, line: 10 } }),
      obs({ unit: 'total_attempts', count: 4, source: { ...baseSource, line: 20 } }),
      obs({ unit: 'retries_after_initial', count: 2, source: { ...baseSource, line: 30 } }),
    ]);
    expect(sameUnitConflict.findings[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'conflicting-same-unit',
    });

    const unsafe = checkRetryAttemptUnitParity([
      obs({ unit: 'total_attempts', count: Number.MAX_SAFE_INTEGER }),
      obs({ unit: 'retries_after_initial', count: Number.MAX_SAFE_INTEGER }),
    ]);
    expect(unsafe.findings[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'unsafe-arithmetic',
    });
  });

  it('produces identical results regardless of input order and does not mutate inputs', () => {
    const a = obs({
      policyId: 'policy-b',
      unit: 'total_attempts',
      count: 3,
      source: { ...baseSource, line: 30 },
    });
    const b = obs({
      policyId: 'policy-b',
      unit: 'retries_after_initial',
      count: 3,
      source: { ...baseSource, line: 10 },
    });
    const c = obs({
      policyId: 'policy-a',
      unit: 'total_attempts',
      count: 2,
      source: { ...baseSource, line: 5 },
    });
    const d = obs({
      policyId: 'policy-a',
      unit: 'retries_after_initial',
      count: 1,
      source: { ...baseSource, line: 8 },
    });
    const snapshot = structuredClone([a, b, c, d]);

    const first = checkRetryAttemptUnitParity([a, b, c, d]);
    const second = checkRetryAttemptUnitParity([d, c, b, a]);

    expect(second).toEqual(first);
    expect([a, b, c, d]).toEqual(snapshot);
  });

  it('rejects malformed inputs and inputs exceeding the work limit', () => {
    const run = (input: unknown) =>
      checkRetryAttemptUnitParity(input as readonly RetryAttemptUnitObservation[]);

    expect(() => run('not-an-array')).toThrow('invalid normalized input');
    expect(() => run(Array(1001).fill(obs()))).toThrow('invalid normalized input');
    expect(() => run([obs({ count: -1 })])).toThrow('invalid normalized input');
    expect(() => run([obs({ count: 1.5 })])).toThrow('invalid normalized input');
    expect(() => run([obs({ source: { ...baseSource, path: '../escape.ts' } })])).toThrow(
      'invalid normalized input',
    );
    expect(() => run([obs({ source: { ...baseSource, line: 0 } })])).toThrow(
      'invalid normalized input',
    );
    expect(() => run([obs({ unit: 'retries' as RetryAttemptUnitObservation['unit'] })])).toThrow(
      'invalid normalized input',
    );
  });
});
