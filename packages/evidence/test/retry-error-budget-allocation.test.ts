import { describe, expect, it } from 'vitest';
import {
  assessRetryErrorBudgetAllocation,
  RETRY_ERROR_BUDGET_ALLOCATION_VERSION,
} from '../src/retry-error-budget-allocation.js';

const source = { repository: 'repo', revision: 'abc123', path: 'src/policy.ts', line: 4 };
const base = {
  source,
  maxTotalAttempts: 6,
  independentCountersConfirmed: true,
  sharedInitialAttemptConfirmed: true,
  globalClampEnforced: false,
  resetSemantics: 'no-reset' as const,
  errorBudgets: [
    { error: 'TIMEOUT', kind: 'retryable' as const, maxRetries: 2 },
    { error: 'UNAVAILABLE', kind: 'retryable' as const, maxRetries: 3 },
  ],
};

describe('retry error budget allocation', () => {
  it('counts one shared initial attempt when errors alternate', () => {
    expect(assessRetryErrorBudgetAllocation(base)).toMatchObject({
      status: 'within-budget',
      totalAttemptLimit: 6,
      combinedAttemptBound: 6,
      sharedInitialAttempts: 1,
      perErrorRetryBound: 5,
      validatorVersion: RETRY_ERROR_BUDGET_ALLOCATION_VERSION,
      evidenceLevel: 'static_tool',
      diagnostics: [],
    });
  });

  it('accepts an exact fit and reports one excess retry', () => {
    expect(assessRetryErrorBudgetAllocation({ ...base, maxTotalAttempts: 6 }).status).toBe(
      'within-budget',
    );
    const result = assessRetryErrorBudgetAllocation({ ...base, maxTotalAttempts: 5 });
    expect(result.status).toBe('exceeds-budget');
    expect(result.diagnostics.map(({ code }) => code)).toContain('combined-bound-exceeds-limit');
    expect(result.perErrorRetryBound).toBe(5);
    expect(result.combinedAttemptBound).toBe(6);
  });

  it('makes duplicate error classes inconclusive', () => {
    const result = assessRetryErrorBudgetAllocation({
      ...base,
      errorBudgets: [...base.errorBudgets, { error: 'TIMEOUT', kind: 'retryable', maxRetries: 1 }],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map(({ code }) => code)).toContain('duplicate-error-class');
    expect(result.combinedAttemptBound).toBeNull();
  });

  it('makes terminal errors with retry allocations inconclusive', () => {
    const result = assessRetryErrorBudgetAllocation({
      ...base,
      errorBudgets: [{ error: 'INVALID', kind: 'terminal', maxRetries: 1 }],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map(({ code }) => code)).toContain('terminal-error-retry');
  });

  it('does not calculate a combined bound when an enforced global cap is known', () => {
    const result = assessRetryErrorBudgetAllocation({ ...base, globalClampEnforced: true });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map(({ code }) => code)).toContain('global-clamp-enforced');
    expect(result.combinedAttemptBound).toBeNull();
  });

  it('requires a boolean clamp declaration and treats a missing declaration as unknown', () => {
    const missing = assessRetryErrorBudgetAllocation({
      source,
      maxTotalAttempts: base.maxTotalAttempts,
      errorBudgets: base.errorBudgets,
      independentCountersConfirmed: true,
      sharedInitialAttemptConfirmed: true,
      resetSemantics: 'no-reset',
    });
    expect(missing.status).toBe('inconclusive');
    expect(missing.diagnostics.map(({ code }) => code)).toContain('unknown');
    expect(missing.combinedAttemptBound).toBeNull();

    for (const value of [null, 0, '', 'false', 1, {}, []]) {
      expect(() =>
        assessRetryErrorBudgetAllocation({ ...base, globalClampEnforced: value as boolean }),
      ).toThrow('invalid normalized input');
    }
  });

  it('requires caller confirmation and supported reset semantics', () => {
    for (const changed of [
      { independentCountersConfirmed: false },
      { sharedInitialAttemptConfirmed: false },
      { resetSemantics: 'unsupported' as const },
    ]) {
      const result = assessRetryErrorBudgetAllocation({ ...base, ...changed });
      expect(result.status).toBe('inconclusive');
      expect(result.combinedAttemptBound).toBeNull();
    }
  });

  it('marks unsafe arithmetic inconclusive', () => {
    const result = assessRetryErrorBudgetAllocation({
      ...base,
      maxTotalAttempts: Number.MAX_SAFE_INTEGER,
      errorBudgets: [
        { error: 'A', kind: 'retryable', maxRetries: Number.MAX_SAFE_INTEGER },
        { error: 'B', kind: 'retryable', maxRetries: 1 },
      ],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map(({ code }) => code)).toContain('unsafe-arithmetic');
    expect(result.combinedAttemptBound).toBeNull();
  });
});
