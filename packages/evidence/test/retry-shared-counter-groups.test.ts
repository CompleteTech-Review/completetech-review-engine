import { describe, expect, it } from 'vitest';
import { assessRetrySharedCounterGroups } from '../src/retry-shared-counter-groups.js';
import { assessRetryErrorBudgetAllocation } from '../src/retry-error-budget-allocation.js';

const source = { repository: 'repo', revision: 'abc123', path: 'src/policy.ts', line: 8 };
const base = {
  source,
  maxTotalAttempts: 6,
  sharedInitialAttemptConfirmed: true,
  globalClampEnforced: false,
  resetSemantics: 'no-reset' as const,
  errorClasses: [
    { error: 'TIMEOUT', kind: 'retryable' as const },
    { error: 'UNAVAILABLE', kind: 'retryable' as const },
    { error: 'INVALID', kind: 'terminal' as const },
  ],
  counterGroups: [
    { group: 'transient', members: ['TIMEOUT', 'UNAVAILABLE'], maxRetries: 4 },
    { group: 'invalid', members: ['INVALID'], maxRetries: 0 },
  ],
};

describe('retry shared counter groups', () => {
  it('counts each shared counter allowance once with one initial attempt', () => {
    expect(assessRetrySharedCounterGroups(base)).toMatchObject({
      status: 'within-budget',
      totalAttemptLimit: 6,
      combinedAttemptBound: 5,
      retryBound: 4,
      sharedInitialAttempts: 1,
      diagnostics: [],
    });
  });

  it('matches the independent calculator when each group is a singleton', () => {
    const grouped = {
      ...base,
      errorClasses: [
        { error: 'TIMEOUT', kind: 'retryable' as const },
        { error: 'UNAVAILABLE', kind: 'retryable' as const },
        { error: 'INVALID', kind: 'terminal' as const },
      ],
      counterGroups: [
        { group: 'timeout', members: ['TIMEOUT'], maxRetries: 2 },
        { group: 'unavailable', members: ['UNAVAILABLE'], maxRetries: 3 },
        { group: 'invalid', members: ['INVALID'], maxRetries: 0 },
      ],
      maxTotalAttempts: 6,
    };
    const result = assessRetrySharedCounterGroups(grouped);
    const independent = assessRetryErrorBudgetAllocation({
      source,
      maxTotalAttempts: grouped.maxTotalAttempts,
      sharedInitialAttemptConfirmed: true,
      independentCountersConfirmed: true,
      globalClampEnforced: false,
      resetSemantics: 'no-reset',
      errorBudgets: grouped.errorClasses.map((item, index) => ({
        ...item,
        maxRetries: [2, 3, 0][index]!,
      })),
    });
    expect(result.status).toBe(independent.status);
    expect(result.combinedAttemptBound).toBe(independent.combinedAttemptBound);
    expect(result.retryBound).toBe(independent.perErrorRetryBound);
  });

  it('rejects duplicate membership and unassigned classes as inconclusive', () => {
    const duplicate = assessRetrySharedCounterGroups({
      ...base,
      counterGroups: [
        ...base.counterGroups,
        { group: 'again', members: ['TIMEOUT'], maxRetries: 1 },
      ],
    });
    expect(duplicate.status).toBe('inconclusive');
    expect(duplicate.diagnostics.map(({ code }) => code)).toContain('duplicate-membership');
    const unassigned = assessRetrySharedCounterGroups({
      ...base,
      counterGroups: [base.counterGroups[0]!],
    });
    expect(unassigned.status).toBe('inconclusive');
    expect(unassigned.diagnostics.map(({ code }) => code)).toContain('unassigned-error-class');
  });

  it('requires consistent terminal classifications within each counter', () => {
    const result = assessRetrySharedCounterGroups({
      ...base,
      counterGroups: [
        { group: 'mixed', members: ['TIMEOUT', 'INVALID'], maxRetries: 0 },
        base.counterGroups[1]!,
      ],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map(({ code }) => code)).toContain(
      'incoherent-terminal-classification',
    );
  });

  it('accepts exact fit and reports one excess retry', () => {
    expect(assessRetrySharedCounterGroups({ ...base, maxTotalAttempts: 5 }).status).toBe(
      'within-budget',
    );
    const result = assessRetrySharedCounterGroups({ ...base, maxTotalAttempts: 4 });
    expect(result.status).toBe('exceeds-budget');
    expect(result.combinedAttemptBound).toBe(5);
  });

  it('returns inconclusive when addition or the initial attempt overflows safe integers', () => {
    const result = assessRetrySharedCounterGroups({
      ...base,
      maxTotalAttempts: Number.MAX_SAFE_INTEGER,
      errorClasses: [{ error: 'A', kind: 'retryable' }],
      counterGroups: [{ group: 'a', members: ['A'], maxRetries: Number.MAX_SAFE_INTEGER }],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map(({ code }) => code)).toContain('unsafe-arithmetic');
  });

  it('requires source evidence and supported counter semantics', () => {
    const { source: _source, ...withoutSource } = base;
    void _source;
    const missingSource = assessRetrySharedCounterGroups(withoutSource);
    expect(missingSource.status).toBe('inconclusive');
    expect(missingSource.diagnostics.map(({ code }) => code)).toContain('unknown');
    const unsupported = assessRetrySharedCounterGroups({ ...base, resetSemantics: 'unsupported' });
    expect(unsupported.status).toBe('inconclusive');
    expect(unsupported.diagnostics.map(({ code }) => code)).toContain(
      'unsupported-reset-semantics',
    );
  });
});
