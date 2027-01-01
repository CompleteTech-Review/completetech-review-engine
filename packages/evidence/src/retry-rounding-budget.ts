import type { RetrySource } from './retry-policy-validation.js';

export type { RetrySource };

/** Offline check for retry deadline overruns caused by scheduler tick rounding. */
export const RETRY_ROUNDING_BUDGET_VERSION = '1.0.0';
export const RETRY_ROUNDING_MAX_POLICIES = 1_000;
export const RETRY_ROUNDING_MAX_ATTEMPTS = 1_000;
export const RETRY_ROUNDING_MAX_TOTAL_ATTEMPTS = 10_000;

const ID_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const PATH_PATTERN = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export type RetryTimerRoundingBehavior = 'round-up' | 'unknown';

export interface RetryTimerSemantics {
  /** Caller-declared positive integer scheduler tick resolution, in milliseconds. */
  readonly resolutionMs?: number;
  /** Caller-declared delay rounding behavior; never inferred from a platform. */
  readonly roundingBehavior?: RetryTimerRoundingBehavior;
}

export interface RetryRoundingBudgetPolicy {
  readonly policyId?: string;
  readonly source?: RetrySource;
  /** Total attempts permitted, including the initial attempt. */
  readonly totalAttempts?: number;
  /** Caller-supplied integer attempt durations, one per attempt, in milliseconds. */
  readonly attemptDurationsMs?: readonly number[];
  /** Caller-supplied integer requested delays before each retry (totalAttempts - 1), in milliseconds. */
  readonly requestedDelaysMs?: readonly number[];
  /** Explicit total deadline measured from the start of attempt 1, in milliseconds. */
  readonly deadlineMs?: number;
  /** Caller-supplied scheduler timer semantics. */
  readonly timer?: RetryTimerSemantics;
}

export type RetryRoundingBudgetStatus =
  'fits' | 'exceeds-after-rounding' | 'already-exceeds' | 'unknown';

export type RetryRoundingBudgetReason =
  | 'missing-evidence'
  | 'missing-timer-semantics'
  | 'inconsistent-attempt-count'
  | 'unsafe-arithmetic';

export interface RetryRoundingAttemptTiming {
  /** 1-based attempt number. */
  readonly attemptNumber: number;
  /** Attempt duration, in milliseconds. */
  readonly durationMs: number;
  /** Requested delay immediately preceding this attempt (0 for attempt 1), in milliseconds. */
  readonly requestedDelayMs: number;
  /** Independently rounded delay immediately preceding this attempt (0 for attempt 1), in milliseconds. */
  readonly scheduledDelayMs: number;
  /** Rounding delta added to this attempt's preceding delay, in milliseconds. */
  readonly delayRoundingDeltaMs: number;
  /** Cumulative completion time before tick rounding, in milliseconds. */
  readonly nominalCompletionMs: number;
  /** Cumulative completion time after tick rounding, in milliseconds. */
  readonly scheduledCompletionMs: number;
  /** Cumulative rounding overhead through this attempt, in milliseconds. */
  readonly cumulativeRoundingOverheadMs: number;
  /** Whether this attempt completes at or before the deadline nominally. */
  readonly fitsNominally: boolean;
  /** Whether this attempt completes at or before the deadline after tick rounding. */
  readonly fitsScheduled: boolean;
}

export interface RetryRoundingExceedingAttempt {
  /** 1-based attempt number that first no longer fits after tick rounding. */
  readonly attemptNumber: number;
  /** Requested delay immediately preceding this attempt, in milliseconds. */
  readonly requestedDelayMs: number;
  /** Independently rounded delay immediately preceding this attempt, in milliseconds. */
  readonly scheduledDelayMs: number;
  /** Cumulative completion time before tick rounding, in milliseconds. */
  readonly nominalCompletionMs: number;
  /** Cumulative completion time after tick rounding, in milliseconds. */
  readonly scheduledCompletionMs: number;
  /** Cumulative rounding overhead through this attempt, in milliseconds. */
  readonly cumulativeRoundingOverheadMs: number;
  /** Amount by which scheduled completion exceeds the deadline, in milliseconds. */
  readonly excessMs: number;
}

export interface RetryRoundingBudgetCheck {
  readonly status: RetryRoundingBudgetStatus;
  readonly policyId?: string;
  readonly source?: RetrySource;
  readonly totalAttempts?: number;
  readonly timerResolutionMs?: number;
  readonly roundingBehavior?: 'round-up';
  readonly deadlineMs?: number;
  readonly nominalTotalMs?: number;
  readonly scheduledTotalMs?: number;
  readonly roundingOverheadMs?: number;
  readonly nominalExcessMs?: number;
  readonly scheduledExcessMs?: number;
  readonly remainingBudgetMs?: number;
  readonly attempts?: readonly RetryRoundingAttemptTiming[];
  /** Populated when status is 'exceeds-after-rounding'. */
  readonly firstExceedingAttempt?: RetryRoundingExceedingAttempt;
  /** 1-based first attempt exceeding the deadline before rounding (populated for 'already-exceeds'). */
  readonly firstNominalExceedingAttempt?: number;
  readonly reason?: RetryRoundingBudgetReason;
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_ROUNDING_BUDGET_VERSION;
}

export interface RetryRoundingBudgetResult {
  readonly validatorVersion: typeof RETRY_ROUNDING_BUDGET_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly checks: readonly RetryRoundingBudgetCheck[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function validSource(value: unknown): value is RetrySource {
  if (!isObject(value)) return false;
  return (
    identifier(value.repository) &&
    identifier(value.revision) &&
    typeof value.path === 'string' &&
    value.path.length <= 512 &&
    PATH_PATTERN.test(value.path) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0
  );
}

function copySource(source: RetrySource): RetrySource {
  return {
    repository: source.repository,
    revision: source.revision,
    path: source.path,
    line: source.line,
  };
}

function duration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function validateDenseArray(
  value: unknown,
  maxLength: number,
): asserts value is readonly unknown[] {
  if (!Array.isArray(value) || value.length > maxLength) invalid();
  for (let i = 0; i < value.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) invalid();
  }
}

function roundUpToTick(delayMs: number, resolutionMs: number): bigint {
  if (delayMs === 0) return 0n;
  const delay = BigInt(delayMs);
  const resolution = BigInt(resolutionMs);
  const remainder = delay % resolution;
  return remainder === 0n ? delay : delay + (resolution - remainder);
}

/**
 * Assesses whether caller-declared round-up scheduler tick quantization causes an
 * otherwise fitting deterministic retry sequence to exceed an explicit deadline.
 *
 * Each inter-attempt delay is rounded independently to the next integer multiple of
 * `timer.resolutionMs` (with zero remaining zero). Excludes jitter, live clocks, and
 * platform-specific timer assumptions.
 */
export function assessRetryRoundingBudgets(
  policies: readonly RetryRoundingBudgetPolicy[],
): RetryRoundingBudgetResult {
  validateDenseArray(policies, RETRY_ROUNDING_MAX_POLICIES);

  const checks: RetryRoundingBudgetCheck[] = [];
  let totalAttemptEntries = 0;

  for (let index = 0; index < policies.length; index++) {
    const raw = policies[index];
    if (!isObject(raw)) invalid();

    if (raw.policyId !== undefined && !identifier(raw.policyId)) invalid();
    if (raw.source !== undefined && !validSource(raw.source)) invalid();
    if (raw.attemptDurationsMs !== undefined) {
      validateDenseArray(raw.attemptDurationsMs, RETRY_ROUNDING_MAX_ATTEMPTS);
      totalAttemptEntries += raw.attemptDurationsMs.length;
      if (totalAttemptEntries > RETRY_ROUNDING_MAX_TOTAL_ATTEMPTS) invalid();
    }
    if (raw.requestedDelaysMs !== undefined) {
      validateDenseArray(raw.requestedDelaysMs, RETRY_ROUNDING_MAX_ATTEMPTS);
    }
    if (raw.timer !== undefined) {
      if (!isObject(raw.timer)) invalid();
      if (
        raw.timer.roundingBehavior !== undefined &&
        raw.timer.roundingBehavior !== 'round-up' &&
        raw.timer.roundingBehavior !== 'unknown'
      ) {
        invalid();
      }
    }

    const policy = raw as unknown as RetryRoundingBudgetPolicy;
    const base = {
      ...(policy.policyId !== undefined ? { policyId: policy.policyId } : {}),
      ...(policy.source ? { source: copySource(policy.source) } : {}),
      evidenceLevel: 'static_tool' as const,
      validatorVersion: RETRY_ROUNDING_BUDGET_VERSION as typeof RETRY_ROUNDING_BUDGET_VERSION,
    };

    const unknown = (reason: RetryRoundingBudgetReason) => {
      checks.push({ ...base, status: 'unknown', reason });
    };

    if (
      !policy.source ||
      !positiveInteger(policy.totalAttempts) ||
      !policy.attemptDurationsMs ||
      policy.attemptDurationsMs.some((value) => !duration(value)) ||
      !policy.requestedDelaysMs ||
      policy.requestedDelaysMs.some((value) => !duration(value)) ||
      !duration(policy.deadlineMs)
    ) {
      unknown('missing-evidence');
      continue;
    }

    if (
      policy.attemptDurationsMs.length !== policy.totalAttempts ||
      policy.requestedDelaysMs.length !== policy.totalAttempts - 1
    ) {
      unknown('inconsistent-attempt-count');
      continue;
    }

    if (
      !policy.timer ||
      !positiveInteger(policy.timer.resolutionMs) ||
      policy.timer.roundingBehavior !== 'round-up'
    ) {
      unknown('missing-timer-semantics');
      continue;
    }

    const resolutionMs = policy.timer.resolutionMs;
    const deadlineMs = policy.deadlineMs;
    const deadlineBig = BigInt(deadlineMs);

    const attempts: RetryRoundingAttemptTiming[] = [];
    let nominalBig = 0n;
    let scheduledBig = 0n;
    let overflow = false;
    let firstNominalExceedingAttempt: number | undefined;
    let firstScheduledExceeding: RetryRoundingExceedingAttempt | undefined;

    for (let i = 0; i < policy.totalAttempts; i++) {
      const requestedDelayMs = i === 0 ? 0 : policy.requestedDelaysMs[i - 1]!;
      const scheduledDelayBig = i === 0 ? 0n : roundUpToTick(requestedDelayMs, resolutionMs);
      if (scheduledDelayBig > MAX_SAFE_BIGINT) {
        overflow = true;
        break;
      }

      const durationMs = policy.attemptDurationsMs[i]!;
      nominalBig += BigInt(requestedDelayMs) + BigInt(durationMs);
      scheduledBig += scheduledDelayBig + BigInt(durationMs);
      if (nominalBig > MAX_SAFE_BIGINT || scheduledBig > MAX_SAFE_BIGINT) {
        overflow = true;
        break;
      }

      const scheduledDelayMs = Number(scheduledDelayBig);
      const nominalCompletionMs = Number(nominalBig);
      const scheduledCompletionMs = Number(scheduledBig);
      const cumulativeRoundingOverheadMs = scheduledCompletionMs - nominalCompletionMs;
      const fitsNominally = nominalBig <= deadlineBig;
      const fitsScheduled = scheduledBig <= deadlineBig;

      attempts.push({
        attemptNumber: i + 1,
        durationMs,
        requestedDelayMs,
        scheduledDelayMs,
        delayRoundingDeltaMs: scheduledDelayMs - requestedDelayMs,
        nominalCompletionMs,
        scheduledCompletionMs,
        cumulativeRoundingOverheadMs,
        fitsNominally,
        fitsScheduled,
      });

      if (firstNominalExceedingAttempt === undefined && !fitsNominally) {
        firstNominalExceedingAttempt = i + 1;
      }
      if (firstScheduledExceeding === undefined && !fitsScheduled) {
        firstScheduledExceeding = {
          attemptNumber: i + 1,
          requestedDelayMs,
          scheduledDelayMs,
          nominalCompletionMs,
          scheduledCompletionMs,
          cumulativeRoundingOverheadMs,
          excessMs: scheduledCompletionMs - deadlineMs,
        };
      }
    }

    if (overflow) {
      unknown('unsafe-arithmetic');
      continue;
    }

    const nominalTotalMs = Number(nominalBig);
    const scheduledTotalMs = Number(scheduledBig);
    const roundingOverheadMs = scheduledTotalMs - nominalTotalMs;

    const timingSummary = {
      totalAttempts: policy.totalAttempts,
      timerResolutionMs: resolutionMs,
      roundingBehavior: 'round-up' as const,
      deadlineMs,
      nominalTotalMs,
      scheduledTotalMs,
      roundingOverheadMs,
      attempts,
    };

    if (nominalTotalMs > deadlineMs) {
      checks.push({
        ...base,
        ...timingSummary,
        status: 'already-exceeds',
        nominalExcessMs: nominalTotalMs - deadlineMs,
        scheduledExcessMs: scheduledTotalMs - deadlineMs,
        remainingBudgetMs: 0,
        ...(firstNominalExceedingAttempt !== undefined ? { firstNominalExceedingAttempt } : {}),
      });
      continue;
    }

    if (scheduledTotalMs > deadlineMs) {
      checks.push({
        ...base,
        ...timingSummary,
        status: 'exceeds-after-rounding',
        nominalExcessMs: 0,
        scheduledExcessMs: scheduledTotalMs - deadlineMs,
        remainingBudgetMs: 0,
        ...(firstScheduledExceeding ? { firstExceedingAttempt: firstScheduledExceeding } : {}),
      });
      continue;
    }

    checks.push({
      ...base,
      ...timingSummary,
      status: 'fits',
      nominalExcessMs: 0,
      scheduledExcessMs: 0,
      remainingBudgetMs: deadlineMs - scheduledTotalMs,
    });
  }

  return {
    validatorVersion: RETRY_ROUNDING_BUDGET_VERSION,
    evidenceLevel: 'static_tool',
    checks,
  };
}
