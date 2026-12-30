/** Offline retry-after and remaining-deadline budget check over caller-normalized records. */
export const RETRY_AFTER_BUDGET_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetryAfterSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryAfterBudgetInput {
  readonly source?: RetryAfterSource;
  /** Number of attempts already executed. */
  readonly attemptsUsed?: number;
  /** Total attempts permitted, including the initial attempt. */
  readonly totalAttempts?: number;
  /** Elapsed time since the request started, in milliseconds. */
  readonly elapsedMs?: number;
  /** Normalized backoff delay before the next retry, in milliseconds. */
  readonly backoffDelayMs?: number;
  /** Caller-declared minimum retry delay (for example from a server), in milliseconds. */
  readonly minRetryDelayMs?: number;
  /** Maximum duration allowed for the next attempt, in milliseconds. */
  readonly perAttemptMs?: number;
  /** Total request deadline measured from request start, in milliseconds. */
  readonly deadlineMs?: number;
}

export type RetryAfterBudgetStatus = 'fits' | 'exhausted' | 'exceeds' | 'unknown';

export type RetryAfterDelaySource = 'backoff' | 'min-retry-delay' | 'tied';

export type RetryAfterBudgetLimitingSource =
  'attempt-limit' | 'backoff' | 'min-retry-delay' | 'backoff-and-min-delay' | 'deadline';

export type RetryAfterBudgetReason =
  'attempts-exhausted' | 'deadline-exceeded' | 'missing-evidence' | 'unsafe-arithmetic';

export interface RetryAfterBudgetCheck {
  readonly status: RetryAfterBudgetStatus;
  readonly source?: RetryAfterSource;
  readonly attemptsUsed?: number;
  readonly totalAttempts?: number;
  readonly remainingAttempts?: number;
  readonly elapsedMs?: number;
  readonly backoffDelayMs?: number;
  readonly minRetryDelayMs?: number;
  readonly requiredDelayMs?: number;
  readonly delaySource?: RetryAfterDelaySource;
  readonly nextAttemptStartMs?: number;
  readonly projectedCompletionMs?: number;
  readonly deadlineMs?: number;
  readonly remainingBudgetMs?: number;
  readonly excessMs?: number;
  readonly limitingSource?: RetryAfterBudgetLimitingSource;
  readonly reason?: RetryAfterBudgetReason;
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_AFTER_BUDGET_VERSION;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function validSource(value: unknown): value is RetryAfterSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryAfterSource;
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

function duration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function resolveDelaySource(
  backoffDelayMs: number,
  minRetryDelayMs: number,
): RetryAfterDelaySource {
  if (minRetryDelayMs > backoffDelayMs) return 'min-retry-delay';
  if (backoffDelayMs > minRetryDelayMs) return 'backoff';
  return 'tied';
}

function delayLimitingSource(delaySource: RetryAfterDelaySource): RetryAfterBudgetLimitingSource {
  return delaySource === 'tied' ? 'backoff-and-min-delay' : delaySource;
}

/** The caller must bind normalized source identities and durations to the reviewed snapshot. */
export function assessRetryAfterBudgets(inputs: readonly RetryAfterBudgetInput[]): {
  readonly validatorVersion: typeof RETRY_AFTER_BUDGET_VERSION;
  readonly checks: readonly RetryAfterBudgetCheck[];
} {
  if (!Array.isArray(inputs) || inputs.length > LIMIT) throw new Error('invalid normalized input');

  const checks: RetryAfterBudgetCheck[] = [];
  for (const input of inputs) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new Error('invalid normalized input');
    const sourceValid = input.source === undefined || validSource(input.source);
    if (!sourceValid) throw new Error('invalid normalized input');

    const resultBase = {
      ...(input.source ? { source: { ...input.source } } : {}),
      evidenceLevel: 'static_tool' as const,
      validatorVersion: RETRY_AFTER_BUDGET_VERSION as typeof RETRY_AFTER_BUDGET_VERSION,
    };

    const unknown = (reason: RetryAfterBudgetReason) =>
      checks.push({ ...resultBase, status: 'unknown', reason });

    if (!input.source || !duration(input.attemptsUsed) || !positiveInteger(input.totalAttempts)) {
      unknown('missing-evidence');
      continue;
    }

    if (input.attemptsUsed >= input.totalAttempts) {
      checks.push({
        ...resultBase,
        status: 'exhausted',
        attemptsUsed: input.attemptsUsed,
        totalAttempts: input.totalAttempts,
        remainingAttempts: 0,
        limitingSource: 'attempt-limit',
        reason: 'attempts-exhausted',
      });
      continue;
    }

    if (
      !duration(input.elapsedMs) ||
      !duration(input.backoffDelayMs) ||
      !duration(input.minRetryDelayMs) ||
      !duration(input.perAttemptMs) ||
      !duration(input.deadlineMs)
    ) {
      unknown('missing-evidence');
      continue;
    }

    const remainingAttempts = input.totalAttempts - input.attemptsUsed;
    const delaySource = resolveDelaySource(input.backoffDelayMs, input.minRetryDelayMs);
    const requiredDelayMs = Math.max(input.backoffDelayMs, input.minRetryDelayMs);
    const nextAttemptStartMs = input.elapsedMs + requiredDelayMs;
    if (!Number.isSafeInteger(nextAttemptStartMs)) {
      unknown('unsafe-arithmetic');
      continue;
    }
    const projectedCompletionMs = nextAttemptStartMs + input.perAttemptMs;
    if (!Number.isSafeInteger(projectedCompletionMs)) {
      unknown('unsafe-arithmetic');
      continue;
    }

    const arithmetic = {
      attemptsUsed: input.attemptsUsed,
      totalAttempts: input.totalAttempts,
      remainingAttempts,
      elapsedMs: input.elapsedMs,
      backoffDelayMs: input.backoffDelayMs,
      minRetryDelayMs: input.minRetryDelayMs,
      requiredDelayMs,
      delaySource,
      nextAttemptStartMs,
      projectedCompletionMs,
      deadlineMs: input.deadlineMs,
    };

    if (projectedCompletionMs > input.deadlineMs) {
      checks.push({
        ...resultBase,
        ...arithmetic,
        status: 'exceeds',
        remainingBudgetMs: 0,
        excessMs: projectedCompletionMs - input.deadlineMs,
        limitingSource: 'deadline',
        reason: 'deadline-exceeded',
      });
      continue;
    }

    checks.push({
      ...resultBase,
      ...arithmetic,
      status: 'fits',
      remainingBudgetMs: input.deadlineMs - projectedCompletionMs,
      excessMs: 0,
      limitingSource: delayLimitingSource(delaySource),
    });
  }

  return { validatorVersion: RETRY_AFTER_BUDGET_VERSION, checks };
}
