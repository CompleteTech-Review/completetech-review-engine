/** Offline retry-after absolute date clock-offset budget check over caller-decoded timestamps. */
import {
  assessRetryAfterBudgets,
  type RetryAfterBudgetCheck,
  type RetryAfterBudgetInput,
  type RetryAfterSource,
} from './retry-after-budget.js';

export const RETRY_AFTER_DATE_CLOCK_FIT_VERSION = '1.0.0';

/**
 * Clock offset sign convention: `clockOffsetMs = serverTimeMs - localTimeMs`.
 * Positive values mean the server clock is ahead of the local clock; negative
 * values mean the server clock is behind the local clock.
 */
export const RETRY_AFTER_DATE_CLOCK_OFFSET_CONVENTION = 'server-minus-local-ms';

const LIMIT = 1000;

export interface RetryAfterDateClockFitInput {
  readonly source?: RetryAfterSource;
  /** Number of attempts already executed. */
  readonly attemptsUsed?: number;
  /** Total attempts permitted, including the initial attempt. */
  readonly totalAttempts?: number;
  /** Elapsed time since the request started, in milliseconds. */
  readonly elapsedMs?: number;
  /** Normalized backoff delay before the next retry, in milliseconds. */
  readonly backoffDelayMs?: number;
  /** Maximum duration allowed for the next attempt, in milliseconds. */
  readonly perAttemptMs?: number;
  /** Total request deadline measured from request start, in milliseconds. */
  readonly deadlineMs?: number;
  /** Already decoded server date timestamp, in epoch milliseconds. */
  readonly serverDateMs?: number;
  /** Already decoded server retry-after date timestamp, in epoch milliseconds. */
  readonly retryDateMs?: number;
  /** Local receipt timestamp for the response, in epoch milliseconds. */
  readonly localReceiptMs?: number;
  /** Inclusive lower bound on `serverTimeMs - localTimeMs`, in milliseconds. */
  readonly minClockOffsetMs?: number;
  /** Inclusive upper bound on `serverTimeMs - localTimeMs`, in milliseconds. */
  readonly maxClockOffsetMs?: number;
}

export type RetryAfterDateClockFitStatus =
  'fits' | 'exceeds' | 'uncertain' | 'exhausted' | 'unknown';

export type RetryAfterDateClockFitReason =
  | 'attempts-exhausted'
  | 'deadline-exceeded'
  | 'clock-uncertainty-crosses-deadline'
  | 'invalid-clock-offset-bounds'
  | 'missing-evidence'
  | 'unsafe-arithmetic';

export interface RetryAfterDateClockFitCheck {
  readonly status: RetryAfterDateClockFitStatus;
  readonly source?: RetryAfterSource;
  readonly clockOffsetConvention: typeof RETRY_AFTER_DATE_CLOCK_OFFSET_CONVENTION;
  readonly serverDateMs?: number;
  readonly retryDateMs?: number;
  readonly localReceiptMs?: number;
  readonly minClockOffsetMs?: number;
  readonly maxClockOffsetMs?: number;
  readonly serverDeclaredWaitMs?: number;
  readonly minWaitMs?: number;
  readonly maxWaitMs?: number;
  readonly minWaitCheck?: RetryAfterBudgetCheck;
  readonly maxWaitCheck?: RetryAfterBudgetCheck;
  readonly reason?: RetryAfterDateClockFitReason;
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_AFTER_DATE_CLOCK_FIT_VERSION;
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

function safeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function duration(value: unknown): value is number {
  return safeInt(value) && value >= 0;
}

function positiveInteger(value: unknown): value is number {
  return safeInt(value) && value >= 1;
}

function assessEndpoint(
  input: RetryAfterDateClockFitInput,
  minRetryDelayMs: number | undefined,
): RetryAfterBudgetCheck {
  const budgetInput: RetryAfterBudgetInput = {
    ...(input.source !== undefined ? { source: input.source } : {}),
    ...(input.attemptsUsed !== undefined ? { attemptsUsed: input.attemptsUsed } : {}),
    ...(input.totalAttempts !== undefined ? { totalAttempts: input.totalAttempts } : {}),
    ...(input.elapsedMs !== undefined ? { elapsedMs: input.elapsedMs } : {}),
    ...(input.backoffDelayMs !== undefined ? { backoffDelayMs: input.backoffDelayMs } : {}),
    ...(minRetryDelayMs !== undefined ? { minRetryDelayMs } : {}),
    ...(input.perAttemptMs !== undefined ? { perAttemptMs: input.perAttemptMs } : {}),
    ...(input.deadlineMs !== undefined ? { deadlineMs: input.deadlineMs } : {}),
  };
  return assessRetryAfterBudgets([budgetInput]).checks[0]!;
}

/**
 * Assesses whether an absolute retry date fits within a remaining request deadline
 * across caller-declared clock offset bounds (`serverTimeMs - localTimeMs`).
 *
 * The caller must supply already-decoded timestamps and bind source identities to
 * the reviewed snapshot. This module performs no HTTP parsing, real-clock reads,
 * or network calls.
 */
export function assessRetryAfterDateClockFits(inputs: readonly RetryAfterDateClockFitInput[]): {
  readonly validatorVersion: typeof RETRY_AFTER_DATE_CLOCK_FIT_VERSION;
  readonly clockOffsetConvention: typeof RETRY_AFTER_DATE_CLOCK_OFFSET_CONVENTION;
  readonly checks: readonly RetryAfterDateClockFitCheck[];
} {
  if (!Array.isArray(inputs) || inputs.length > LIMIT) throw new Error('invalid normalized input');

  const checks: RetryAfterDateClockFitCheck[] = [];
  for (const input of inputs) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('invalid normalized input');
    }
    const sourceValid = input.source === undefined || validSource(input.source);
    if (!sourceValid) throw new Error('invalid normalized input');

    const resultBase = {
      ...(input.source ? { source: { ...input.source } } : {}),
      clockOffsetConvention:
        RETRY_AFTER_DATE_CLOCK_OFFSET_CONVENTION as typeof RETRY_AFTER_DATE_CLOCK_OFFSET_CONVENTION,
      evidenceLevel: 'static_tool' as const,
      validatorVersion:
        RETRY_AFTER_DATE_CLOCK_FIT_VERSION as typeof RETRY_AFTER_DATE_CLOCK_FIT_VERSION,
    };

    const unknown = (reason: RetryAfterDateClockFitReason) =>
      checks.push({ ...resultBase, status: 'unknown', reason });

    if (!input.source || !duration(input.attemptsUsed) || !positiveInteger(input.totalAttempts)) {
      unknown('missing-evidence');
      continue;
    }

    if (input.attemptsUsed >= input.totalAttempts) {
      const exhaustedCheck = assessEndpoint(input, undefined);
      checks.push({
        ...resultBase,
        status: 'exhausted',
        minWaitCheck: exhaustedCheck,
        maxWaitCheck: exhaustedCheck,
        reason: 'attempts-exhausted',
      });
      continue;
    }

    if (
      !safeInt(input.serverDateMs) ||
      !safeInt(input.retryDateMs) ||
      !safeInt(input.localReceiptMs) ||
      !safeInt(input.minClockOffsetMs) ||
      !safeInt(input.maxClockOffsetMs)
    ) {
      unknown('missing-evidence');
      continue;
    }

    if (input.minClockOffsetMs > input.maxClockOffsetMs) {
      unknown('invalid-clock-offset-bounds');
      continue;
    }

    const serverDeclaredRawWaitMs = input.retryDateMs - input.serverDateMs;
    const minServerReceiptMs = input.localReceiptMs + input.minClockOffsetMs;
    const maxServerReceiptMs = input.localReceiptMs + input.maxClockOffsetMs;
    if (
      !Number.isSafeInteger(serverDeclaredRawWaitMs) ||
      !Number.isSafeInteger(minServerReceiptMs) ||
      !Number.isSafeInteger(maxServerReceiptMs)
    ) {
      unknown('unsafe-arithmetic');
      continue;
    }

    const earliestRawWaitMs = input.retryDateMs - maxServerReceiptMs;
    const latestRawWaitMs = input.retryDateMs - minServerReceiptMs;
    if (!Number.isSafeInteger(earliestRawWaitMs) || !Number.isSafeInteger(latestRawWaitMs)) {
      unknown('unsafe-arithmetic');
      continue;
    }

    const serverDeclaredWaitMs = Math.max(0, serverDeclaredRawWaitMs);
    const minWaitMs = Math.max(0, earliestRawWaitMs);
    const maxWaitMs = Math.max(0, latestRawWaitMs);

    const minWaitCheck = assessEndpoint(input, minWaitMs);
    const maxWaitCheck = assessEndpoint(input, maxWaitMs);

    const boundsBase = {
      ...resultBase,
      serverDateMs: input.serverDateMs,
      retryDateMs: input.retryDateMs,
      localReceiptMs: input.localReceiptMs,
      minClockOffsetMs: input.minClockOffsetMs,
      maxClockOffsetMs: input.maxClockOffsetMs,
      serverDeclaredWaitMs,
      minWaitMs,
      maxWaitMs,
      minWaitCheck,
      maxWaitCheck,
    };

    if (minWaitCheck.status === 'unknown' || maxWaitCheck.status === 'unknown') {
      const reason =
        minWaitCheck.reason === 'unsafe-arithmetic' || maxWaitCheck.reason === 'unsafe-arithmetic'
          ? 'unsafe-arithmetic'
          : 'missing-evidence';
      checks.push({ ...boundsBase, status: 'unknown', reason });
      continue;
    }

    if (minWaitCheck.status === 'fits' && maxWaitCheck.status === 'fits') {
      checks.push({ ...boundsBase, status: 'fits' });
      continue;
    }

    if (minWaitCheck.status === 'exceeds' && maxWaitCheck.status === 'exceeds') {
      checks.push({ ...boundsBase, status: 'exceeds', reason: 'deadline-exceeded' });
      continue;
    }

    checks.push({
      ...boundsBase,
      status: 'uncertain',
      reason: 'clock-uncertainty-crosses-deadline',
    });
  }

  return {
    validatorVersion: RETRY_AFTER_DATE_CLOCK_FIT_VERSION,
    clockOffsetConvention: RETRY_AFTER_DATE_CLOCK_OFFSET_CONVENTION,
    checks,
  };
}
