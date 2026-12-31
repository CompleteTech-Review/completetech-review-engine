/** Offline combined retry bound over caller-normalized error-specific limits. */
export const RETRY_ERROR_BUDGET_ALLOCATION_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetryErrorBudgetSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryErrorBudget {
  readonly error: string;
  readonly kind: 'retryable' | 'terminal';
  /** Number of retries after the shared initial attempt. */
  readonly maxRetries: number;
}

export interface RetryErrorBudgetAllocationInput {
  readonly source?: RetryErrorBudgetSource;
  /** Declared total attempts, including the one shared initial attempt. */
  readonly maxTotalAttempts?: number;
  readonly errorBudgets?: readonly RetryErrorBudget[];
  /** Caller confirmation that each error-specific retry counter accumulates independently. */
  readonly independentCountersConfirmed?: boolean;
  /** Caller confirmation that all error classes share one initial attempt. */
  readonly sharedInitialAttemptConfirmed?: boolean;
  /** Explicitly false is required; true means an enforced global clamp exists. */
  readonly globalClampEnforced?: boolean;
  readonly resetSemantics?: 'no-reset' | 'unsupported';
}

export type RetryErrorBudgetAllocationStatus = 'within-budget' | 'exceeds-budget' | 'inconclusive';
export type RetryErrorBudgetAllocationDiagnosticCode =
  | 'unknown'
  | 'invalid-attempt-limit'
  | 'invalid-error-budget'
  | 'duplicate-error-class'
  | 'terminal-error-retry'
  | 'global-clamp-enforced'
  | 'unsupported-reset-semantics'
  | 'unsafe-arithmetic'
  | 'combined-bound-exceeds-limit';

export interface RetryErrorBudgetAllocationDiagnostic {
  readonly code: RetryErrorBudgetAllocationDiagnosticCode;
  readonly sources: readonly RetryErrorBudgetSource[];
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_ERROR_BUDGET_ALLOCATION_VERSION;
}

export interface RetryErrorBudgetAllocationResult {
  readonly status: RetryErrorBudgetAllocationStatus;
  readonly totalAttemptLimit: number | null;
  /** Total worst-case attempts: one shared initial attempt plus all per-error retries. */
  readonly combinedAttemptBound: number | null;
  /** Sum of the individually bounded retry counts, excluding the initial attempt. */
  readonly perErrorRetryBound: number | null;
  readonly sharedInitialAttempts: 1 | null;
  readonly diagnostics: readonly RetryErrorBudgetAllocationDiagnostic[];
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_ERROR_BUDGET_ALLOCATION_VERSION;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function validSource(value: unknown): value is RetryErrorBudgetSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryErrorBudgetSource;
  return (
    identifier(source.repository) &&
    identifier(source.revision) &&
    typeof source.path === 'string' &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function validPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function validRetryCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The caller must bind confirmations, limits, and sources to the reviewed snapshot. */
export function assessRetryErrorBudgetAllocation(
  input: RetryErrorBudgetAllocationInput,
): RetryErrorBudgetAllocationResult {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    (input.source !== undefined && !validSource(input.source)) ||
    (input.errorBudgets !== undefined &&
      (!Array.isArray(input.errorBudgets) || input.errorBudgets.length > LIMIT))
  )
    throw new Error('invalid normalized input');

  const budgets = input.errorBudgets ?? [];
  for (let i = 0; i < budgets.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(budgets, i))
      throw new Error('invalid normalized input');
    const budget = budgets[i];
    if (
      !budget ||
      typeof budget !== 'object' ||
      Array.isArray(budget) ||
      !identifier(budget.error) ||
      !['retryable', 'terminal'].includes(budget.kind) ||
      !validRetryCount(budget.maxRetries)
    )
      throw new Error('invalid normalized input');
  }

  const diagnostics: RetryErrorBudgetAllocationDiagnostic[] = [];
  const sources = input.source
    ? [
        {
          repository: input.source.repository,
          revision: input.source.revision,
          path: input.source.path,
          line: input.source.line,
        },
      ]
    : [];
  const emit = (code: RetryErrorBudgetAllocationDiagnosticCode) =>
    diagnostics.push({
      code,
      sources,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_ERROR_BUDGET_ALLOCATION_VERSION,
    });

  if (input.maxTotalAttempts === undefined) emit('unknown');
  else if (!validPositiveInteger(input.maxTotalAttempts)) emit('invalid-attempt-limit');
  if (!input.source || input.errorBudgets === undefined || budgets.length === 0) emit('unknown');
  if (input.independentCountersConfirmed !== true) emit('unknown');
  if (input.sharedInitialAttemptConfirmed !== true) emit('unknown');
  if (input.globalClampEnforced === undefined) emit('unknown');
  else if (input.globalClampEnforced === true) emit('global-clamp-enforced');
  else if (input.globalClampEnforced !== false) throw new Error('invalid normalized input');
  if (input.resetSemantics === undefined) emit('unknown');
  else if (input.resetSemantics === 'unsupported') emit('unsupported-reset-semantics');
  else if (input.resetSemantics !== 'no-reset') throw new Error('invalid normalized input');

  const seen = new Set<string>();
  for (const budget of budgets) {
    if (seen.has(budget.error)) emit('duplicate-error-class');
    seen.add(budget.error);
    if (budget.kind === 'terminal' && budget.maxRetries > 0) emit('terminal-error-retry');
  }

  const hasUnresolvedDiagnostic = diagnostics.length > 0;
  if (hasUnresolvedDiagnostic) {
    return {
      status: 'inconclusive',
      totalAttemptLimit: validPositiveInteger(input.maxTotalAttempts)
        ? input.maxTotalAttempts
        : null,
      combinedAttemptBound: null,
      perErrorRetryBound: null,
      sharedInitialAttempts: null,
      diagnostics,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_ERROR_BUDGET_ALLOCATION_VERSION,
    };
  }

  let retryBound = 0;
  for (const budget of budgets) {
    if (budget.kind === 'terminal') continue;
    retryBound += budget.maxRetries;
    if (!Number.isSafeInteger(retryBound) || retryBound >= Number.MAX_SAFE_INTEGER) {
      emit('unsafe-arithmetic');
      return {
        status: 'inconclusive',
        totalAttemptLimit: input.maxTotalAttempts!,
        combinedAttemptBound: null,
        perErrorRetryBound: null,
        sharedInitialAttempts: null,
        diagnostics,
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_ERROR_BUDGET_ALLOCATION_VERSION,
      };
    }
  }
  const combinedAttemptBound = retryBound + 1;
  const status =
    combinedAttemptBound <= input.maxTotalAttempts! ? 'within-budget' : 'exceeds-budget';
  if (status === 'exceeds-budget') emit('combined-bound-exceeds-limit');
  return {
    status,
    totalAttemptLimit: input.maxTotalAttempts!,
    combinedAttemptBound,
    perErrorRetryBound: retryBound,
    sharedInitialAttempts: 1,
    diagnostics,
    evidenceLevel: 'static_tool',
    validatorVersion: RETRY_ERROR_BUDGET_ALLOCATION_VERSION,
  };
}
