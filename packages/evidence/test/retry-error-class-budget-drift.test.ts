import { describe, expect, it } from 'vitest';
import {
  compareRetryErrorClassBudgetDrift,
  RETRY_ERROR_CLASS_BUDGET_DRIFT_VERSION,
  type RetryBudgetAllowance,
  type RetryBudgetSource,
  type RetryErrorClassBudget,
  type RetryErrorClassBudgetDriftInput,
  type RetryErrorClassBudgetPair,
} from '../src/retry-error-class-budget-drift.js';

const beforeSource = (line = 10, repository = 'acme/api'): RetryBudgetSource => ({
  repository,
  revision: 'rev-base',
  path: 'src/retry-policy.ts',
  line,
});

const afterSource = (line = 14, repository = 'acme/api'): RetryBudgetSource => ({
  repository,
  revision: 'rev-head',
  path: 'src/retry-policy.ts',
  line,
});

function entry(
  errorClass: string,
  allowance: RetryBudgetAllowance | undefined,
  source: RetryBudgetSource,
  classification: RetryErrorClassBudget['classification'] | 'omit' = 'retryable',
): RetryErrorClassBudget {
  return {
    errorClass,
    ...(classification !== 'omit' && classification !== undefined ? { classification } : {}),
    ...(allowance !== undefined ? { allowance } : {}),
    source,
  };
}

function pair(overrides: Partial<RetryErrorClassBudgetPair> = {}): RetryErrorClassBudgetPair {
  const repository = overrides.repository ?? 'acme/api';
  const policyId = overrides.policyId ?? 'checkout-client';
  return {
    repository,
    policyId,
    completedAttempts: overrides.completedAttempts ?? 2,
    before: overrides.before ?? {
      repository,
      policyId,
      errorClasses: [
        entry('TIMEOUT', { convention: 'total-attempts', value: 3 }, beforeSource(10, repository)),
      ],
    },
    after: overrides.after ?? {
      repository,
      policyId,
      errorClasses: [
        entry('TIMEOUT', { convention: 'retry-count', value: 1 }, afterSource(14, repository)),
      ],
    },
  };
}

describe('retry error class budget drift', () => {
  it('identifies exact exhaustion after normalizing total-attempts and retry-count', () => {
    const input: RetryErrorClassBudgetDriftInput = {
      pairs: [pair({ completedAttempts: 2 })],
    };

    const result = compareRetryErrorClassBudgetDrift(input);

    expect(result.validatorVersion).toBe(RETRY_ERROR_CLASS_BUDGET_DRIFT_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.exhausted).toHaveLength(1);
    expect(result.diagnostics).toEqual([
      {
        policyId: 'checkout-client',
        repository: 'acme/api',
        errorClass: 'TIMEOUT',
        completedAttempts: 2,
        status: 'exhausted',
        reason: 'exhausted-after-consumption',
        before: {
          declaredConvention: 'total-attempts',
          declaredValue: 3,
          maxRetries: 2,
          maxTotalAttempts: 3,
          remainingRetries: 1,
        },
        after: {
          declaredConvention: 'retry-count',
          declaredValue: 1,
          maxRetries: 1,
          maxTotalAttempts: 2,
          remainingRetries: 0,
        },
        sources: {
          before: beforeSource(10),
          after: afterSource(14),
        },
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_ERROR_CLASS_BUDGET_DRIFT_VERSION,
      },
    ]);
  });

  it('reports reduced cap that still leaves retry room', () => {
    const result = compareRetryErrorClassBudgetDrift({
      pairs: [
        pair({
          completedAttempts: 2,
          before: {
            repository: 'acme/api',
            policyId: 'checkout-client',
            errorClasses: [
              entry('RATE_LIMIT', { convention: 'retry-count', value: 3 }, beforeSource(1)),
            ],
          },
          after: {
            repository: 'acme/api',
            policyId: 'checkout-client',
            errorClasses: [
              entry('RATE_LIMIT', { convention: 'total-attempts', value: 3 }, afterSource(2)),
            ],
          },
        }),
      ],
    });

    expect(result.exhausted).toEqual([]);
    expect(result.diagnostics[0]).toMatchObject({
      errorClass: 'RATE_LIMIT',
      status: 'reduced',
      reason: 'reduced-with-room',
      before: { maxRetries: 3, maxTotalAttempts: 4, remainingRetries: 2 },
      after: { maxRetries: 2, maxTotalAttempts: 3, remainingRetries: 1 },
    });
  });

  it('handles zero retries with both completedAttempts=0 and completedAttempts=1', () => {
    for (const completedAttempts of [0, 1]) {
      const result = compareRetryErrorClassBudgetDrift({
        pairs: [
          pair({
            completedAttempts,
            before: {
              repository: 'acme/api',
              policyId: 'checkout-client',
              errorClasses: [
                entry('UNAVAILABLE', { convention: 'retry-count', value: 1 }, beforeSource(5)),
              ],
            },
            after: {
              repository: 'acme/api',
              policyId: 'checkout-client',
              errorClasses: [
                entry('UNAVAILABLE', { convention: 'total-attempts', value: 1 }, afterSource(6)),
              ],
            },
          }),
        ],
      });

      expect(result.exhausted).toHaveLength(1);
      expect(result.diagnostics[0]).toMatchObject({
        status: 'exhausted',
        reason: 'exhausted-after-consumption',
        before: { maxRetries: 1, maxTotalAttempts: 2, remainingRetries: 1 },
        after: { maxRetries: 0, maxTotalAttempts: 1, remainingRetries: 0 },
      });
    }
  });

  it('treats equivalent total-attempts and retry-count conventions as unchanged', () => {
    const result = compareRetryErrorClassBudgetDrift({
      pairs: [
        pair({
          completedAttempts: 2,
          before: {
            repository: 'acme/api',
            policyId: 'checkout-client',
            errorClasses: [
              entry('TIMEOUT', { convention: 'total-attempts', value: 4 }, beforeSource(3)),
            ],
          },
          after: {
            repository: 'acme/api',
            policyId: 'checkout-client',
            errorClasses: [
              entry('TIMEOUT', { convention: 'retry-count', value: 3 }, afterSource(4)),
            ],
          },
        }),
      ],
    });

    expect(result.exhausted).toEqual([]);
    expect(result.diagnostics[0]).toMatchObject({
      status: 'unchanged',
      reason: 'equivalent-allowance',
      before: { maxRetries: 3, maxTotalAttempts: 4, remainingRetries: 2 },
      after: { maxRetries: 3, maxTotalAttempts: 4, remainingRetries: 2 },
    });
  });

  it('reports increased allowance without marking it exhausted', () => {
    const result = compareRetryErrorClassBudgetDrift({
      pairs: [
        pair({
          completedAttempts: 3,
          before: {
            repository: 'acme/api',
            policyId: 'checkout-client',
            errorClasses: [
              entry('TIMEOUT', { convention: 'retry-count', value: 1 }, beforeSource(3)),
            ],
          },
          after: {
            repository: 'acme/api',
            policyId: 'checkout-client',
            errorClasses: [
              entry('TIMEOUT', { convention: 'total-attempts', value: 4 }, afterSource(4)),
            ],
          },
        }),
      ],
    });

    expect(result.exhausted).toEqual([]);
    expect(result.diagnostics[0]).toMatchObject({
      status: 'increased',
      reason: 'increased-allowance',
      before: { remainingRetries: 0 },
      after: { remainingRetries: 1 },
    });
  });

  it('marks classes that had zero retries left before and after as already-exhausted', () => {
    const result = compareRetryErrorClassBudgetDrift({
      pairs: [
        pair({
          completedAttempts: 3,
          before: {
            repository: 'acme/api',
            policyId: 'checkout-client',
            errorClasses: [
              entry('TIMEOUT', { convention: 'total-attempts', value: 3 }, beforeSource(7)),
            ],
          },
          after: {
            repository: 'acme/api',
            policyId: 'checkout-client',
            errorClasses: [
              entry('TIMEOUT', { convention: 'retry-count', value: 1 }, afterSource(8)),
            ],
          },
        }),
      ],
    });

    expect(result.exhausted).toEqual([]);
    expect(result.diagnostics[0]).toMatchObject({
      status: 'already-exhausted',
      reason: 'already-exhausted',
      before: { remainingRetries: 0 },
      after: { remainingRetries: 0 },
    });
  });

  it('marks missing, unknown, terminal, or changed classification and missing allowance inconclusive', () => {
    const result = compareRetryErrorClassBudgetDrift({
      pairs: [
        pair({
          completedAttempts: 1,
          before: {
            repository: 'acme/api',
            policyId: 'checkout-client',
            errorClasses: [
              entry(
                'MISSING_CLASS',
                { convention: 'retry-count', value: 2 },
                beforeSource(1),
                'omit',
              ),
              entry(
                'UNKNOWN_CLASS',
                { convention: 'retry-count', value: 2 },
                beforeSource(2),
                'unknown',
              ),
              entry(
                'TERMINAL_CLASS',
                { convention: 'retry-count', value: 2 },
                beforeSource(3),
                'terminal',
              ),
              entry(
                'RECLASSIFIED',
                { convention: 'retry-count', value: 2 },
                beforeSource(4),
                'retryable',
              ),
              entry('NO_ALLOWANCE', undefined, beforeSource(5), 'retryable'),
              entry(
                'ONLY_BEFORE',
                { convention: 'retry-count', value: 2 },
                beforeSource(6),
                'retryable',
              ),
            ],
          },
          after: {
            repository: 'acme/api',
            policyId: 'checkout-client',
            errorClasses: [
              entry(
                'MISSING_CLASS',
                { convention: 'retry-count', value: 0 },
                afterSource(1),
                'retryable',
              ),
              entry(
                'UNKNOWN_CLASS',
                { convention: 'retry-count', value: 0 },
                afterSource(2),
                'retryable',
              ),
              entry(
                'TERMINAL_CLASS',
                { convention: 'retry-count', value: 0 },
                afterSource(3),
                'terminal',
              ),
              entry(
                'RECLASSIFIED',
                { convention: 'retry-count', value: 0 },
                afterSource(4),
                'terminal',
              ),
              entry(
                'NO_ALLOWANCE',
                { convention: 'retry-count', value: 0 },
                afterSource(5),
                'retryable',
              ),
              entry(
                'ONLY_AFTER',
                { convention: 'retry-count', value: 0 },
                afterSource(6),
                'retryable',
              ),
            ],
          },
        }),
      ],
    });

    expect(result.exhausted).toEqual([]);
    const byClass = new Map(result.diagnostics.map((d) => [d.errorClass, d]));
    expect(byClass.get('MISSING_CLASS')).toMatchObject({
      status: 'inconclusive',
      reason: 'missing-classification',
    });
    expect(byClass.get('UNKNOWN_CLASS')).toMatchObject({
      status: 'inconclusive',
      reason: 'missing-classification',
    });
    expect(byClass.get('TERMINAL_CLASS')).toMatchObject({
      status: 'inconclusive',
      reason: 'terminal-classification',
    });
    expect(byClass.get('RECLASSIFIED')).toMatchObject({
      status: 'inconclusive',
      reason: 'classification-changed',
    });
    expect(byClass.get('NO_ALLOWANCE')).toMatchObject({
      status: 'inconclusive',
      reason: 'missing-allowance',
      before: null,
    });
    expect(byClass.get('ONLY_BEFORE')).toMatchObject({
      status: 'inconclusive',
      reason: 'unmatched-error-class',
      sources: { after: null },
    });
    expect(byClass.get('ONLY_AFTER')).toMatchObject({
      status: 'inconclusive',
      reason: 'unmatched-error-class',
      sources: { before: null },
    });
  });

  it('produces identical deterministically ordered results when inputs are reordered', () => {
    const pairA = pair({
      repository: 'acme/alpha',
      policyId: 'p1',
      completedAttempts: 2,
      before: {
        repository: 'acme/alpha',
        policyId: 'p1',
        errorClasses: [
          entry('Z_ERR', { convention: 'retry-count', value: 1 }, beforeSource(2, 'acme/alpha')),
          entry('A_ERR', { convention: 'total-attempts', value: 3 }, beforeSource(1, 'acme/alpha')),
        ],
      },
      after: {
        repository: 'acme/alpha',
        policyId: 'p1',
        errorClasses: [
          entry('A_ERR', { convention: 'retry-count', value: 1 }, afterSource(1, 'acme/alpha')),
          entry('Z_ERR', { convention: 'retry-count', value: 0 }, afterSource(2, 'acme/alpha')),
        ],
      },
    });
    const pairB = pair({
      repository: 'acme/beta',
      policyId: 'p2',
      completedAttempts: 1,
      before: {
        repository: 'acme/beta',
        policyId: 'p2',
        errorClasses: [
          entry('TIMEOUT', { convention: 'retry-count', value: 1 }, beforeSource(1, 'acme/beta')),
        ],
      },
      after: {
        repository: 'acme/beta',
        policyId: 'p2',
        errorClasses: [
          entry('TIMEOUT', { convention: 'retry-count', value: 0 }, afterSource(1, 'acme/beta')),
        ],
      },
    });

    const first = compareRetryErrorClassBudgetDrift({ pairs: [pairB, pairA] });
    const reordered = compareRetryErrorClassBudgetDrift({
      pairs: [
        {
          ...pairA,
          before: { ...pairA.before, errorClasses: [...pairA.before.errorClasses].reverse() },
          after: { ...pairA.after, errorClasses: [...pairA.after.errorClasses].reverse() },
        },
        pairB,
      ],
    });

    expect(first).toEqual(reordered);
    expect(first.diagnostics.map((d) => `${d.repository}:${d.policyId}:${d.errorClass}`)).toEqual([
      'acme/alpha:p1:A_ERR',
      'acme/alpha:p1:Z_ERR',
      'acme/beta:p2:TIMEOUT',
    ]);
  });

  it('rejects mismatched identities, duplicate entries, unsafe counts, and oversized inputs', () => {
    // Mismatched policy identity
    expect(() =>
      compareRetryErrorClassBudgetDrift({
        pairs: [
          pair({
            before: {
              repository: 'acme/api',
              policyId: 'other-policy',
              errorClasses: [
                entry('TIMEOUT', { convention: 'retry-count', value: 1 }, beforeSource()),
              ],
            },
          }),
        ],
      }),
    ).toThrow('invalid normalized input');

    // Mismatched repository identity
    expect(() =>
      compareRetryErrorClassBudgetDrift({
        pairs: [
          pair({
            after: {
              repository: 'acme/other',
              policyId: 'checkout-client',
              errorClasses: [
                entry(
                  'TIMEOUT',
                  { convention: 'retry-count', value: 1 },
                  afterSource(1, 'acme/other'),
                ),
              ],
            },
          }),
        ],
      }),
    ).toThrow('invalid normalized input');

    // Mismatched source repository
    expect(() =>
      compareRetryErrorClassBudgetDrift({
        pairs: [
          pair({
            after: {
              repository: 'acme/api',
              policyId: 'checkout-client',
              errorClasses: [
                entry(
                  'TIMEOUT',
                  { convention: 'retry-count', value: 1 },
                  afterSource(1, 'acme/foreign'),
                ),
              ],
            },
          }),
        ],
      }),
    ).toThrow('invalid normalized input');

    // Duplicate errorClass within a policy
    expect(() =>
      compareRetryErrorClassBudgetDrift({
        pairs: [
          pair({
            before: {
              repository: 'acme/api',
              policyId: 'checkout-client',
              errorClasses: [
                entry('TIMEOUT', { convention: 'retry-count', value: 1 }, beforeSource(1)),
                entry('TIMEOUT', { convention: 'retry-count', value: 2 }, beforeSource(2)),
              ],
            },
          }),
        ],
      }),
    ).toThrow('invalid normalized input');

    // Duplicate pair identity
    expect(() =>
      compareRetryErrorClassBudgetDrift({
        pairs: [pair(), pair()],
      }),
    ).toThrow('invalid normalized input');

    // Unsafe or invalid counts
    for (const badCompleted of [
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() =>
        compareRetryErrorClassBudgetDrift({
          pairs: [pair({ completedAttempts: badCompleted })],
        }),
      ).toThrow('invalid normalized input');
    }

    // total-attempts must be >= 1
    expect(() =>
      compareRetryErrorClassBudgetDrift({
        pairs: [
          pair({
            before: {
              repository: 'acme/api',
              policyId: 'checkout-client',
              errorClasses: [
                entry('TIMEOUT', { convention: 'total-attempts', value: 0 }, beforeSource()),
              ],
            },
          }),
        ],
      }),
    ).toThrow('invalid normalized input');

    // retry-count at MAX_SAFE_INTEGER cannot safely convert to total-attempts
    expect(() =>
      compareRetryErrorClassBudgetDrift({
        pairs: [
          pair({
            after: {
              repository: 'acme/api',
              policyId: 'checkout-client',
              errorClasses: [
                entry(
                  'TIMEOUT',
                  { convention: 'retry-count', value: Number.MAX_SAFE_INTEGER },
                  afterSource(),
                ),
              ],
            },
          }),
        ],
      }),
    ).toThrow('invalid normalized input');

    // Oversized pair list (> 1000)
    const tooMany = Array.from({ length: 1001 }, (_, idx) =>
      pair({
        policyId: `policy-${idx}`,
        before: {
          repository: 'acme/api',
          policyId: `policy-${idx}`,
          errorClasses: [],
        },
        after: {
          repository: 'acme/api',
          policyId: `policy-${idx}`,
          errorClasses: [],
        },
      }),
    );
    expect(() => compareRetryErrorClassBudgetDrift({ pairs: tooMany })).toThrow(
      'invalid normalized input',
    );
  });

  it('does not mutate caller inputs or leak extra source properties', () => {
    const rawBefore = { ...beforeSource(10), extra: 'secret' } as RetryBudgetSource;
    const rawAfter = { ...afterSource(14), extra: 'secret' } as RetryBudgetSource;
    const input = {
      pairs: [
        pair({
          before: {
            repository: 'acme/api',
            policyId: 'checkout-client',
            errorClasses: [entry('TIMEOUT', { convention: 'total-attempts', value: 3 }, rawBefore)],
          },
          after: {
            repository: 'acme/api',
            policyId: 'checkout-client',
            errorClasses: [entry('TIMEOUT', { convention: 'retry-count', value: 1 }, rawAfter)],
          },
        }),
      ],
    };
    const snapshot = structuredClone(input);

    const result = compareRetryErrorClassBudgetDrift(input);

    expect(input).toEqual(snapshot);
    expect(result.diagnostics[0]?.sources.before).not.toHaveProperty('extra');
    expect(result.diagnostics[0]?.sources.after).not.toHaveProperty('extra');
  });
});
