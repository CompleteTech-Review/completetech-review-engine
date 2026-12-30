/** Bounded schedule expansion for caller-normalized exponential retry settings. */
import {
  assessRetryTimeEnvelopes,
  RETRY_TIME_ENVELOPE_VERSION,
  type RetryTimeEnvelopeCheck,
  type RetryTimeEnvelopePolicy,
} from './retry-time-envelope.js';

export const RETRY_SCHEDULE_CONSISTENCY_VERSION = '1.0.0';
const LIMIT = 1_000;

export interface RetrySchedulePolicy extends Omit<RetryTimeEnvelopePolicy, 'retryDelayBoundsMs'> {
  /** Initial maximum delay before the first retry, in milliseconds. */
  readonly initialDelayMs?: number;
  /** Integer exponential multiplier; 1 represents a constant delay. */
  readonly multiplier?: number;
  /** Explicit maximum delay, in milliseconds. */
  readonly capMs?: number;
  /** Normalized jitter strategy. Supported strategies retain the configured maximum. */
  readonly jitter?: 'none' | 'full' | 'equal' | (string & {});
}

export interface RetryScheduleConsistencyCheck extends Omit<
  RetryTimeEnvelopeCheck,
  'reason' | 'validatorVersion'
> {
  readonly reason?:
    NonNullable<RetryTimeEnvelopeCheck['reason']> | 'unsupported-jitter' | 'schedule-too-long';
  readonly validatorVersion: typeof RETRY_SCHEDULE_CONSISTENCY_VERSION;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function duration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function unknown(
  policy: RetrySchedulePolicy,
  reason: NonNullable<RetryScheduleConsistencyCheck['reason']>,
): RetryScheduleConsistencyCheck {
  return {
    ...(policy.source ? { source: { ...policy.source } } : {}),
    status: 'unknown',
    reason,
    evidenceLevel: 'static_tool',
    validatorVersion: RETRY_SCHEDULE_CONSISTENCY_VERSION,
  };
}

/** Expands normalized delay bounds and delegates all deadline arithmetic to the envelope helper. */
export function assessRetryScheduleConsistency(policies: readonly RetrySchedulePolicy[]): {
  readonly validatorVersion: typeof RETRY_SCHEDULE_CONSISTENCY_VERSION;
  readonly checks: readonly RetryScheduleConsistencyCheck[];
} {
  if (!Array.isArray(policies) || policies.length > LIMIT) return invalid();
  const checks: RetryScheduleConsistencyCheck[] = [];
  for (const candidate of policies) {
    if (!object(candidate)) return invalid();
    const policy = candidate as unknown as RetrySchedulePolicy;
    if (
      (policy.initialDelayMs !== undefined && !duration(policy.initialDelayMs)) ||
      (policy.multiplier !== undefined &&
        (!Number.isSafeInteger(policy.multiplier) || policy.multiplier < 1)) ||
      (policy.capMs !== undefined && !duration(policy.capMs)) ||
      (policy.jitter !== undefined && typeof policy.jitter !== 'string')
    )
      return invalid();

    const attempts = policy.totalAttempts;
    if (
      !Number.isSafeInteger(attempts) ||
      (attempts as number) < 1 ||
      !duration(policy.perAttemptMs) ||
      !duration(policy.deadlineMs) ||
      !duration(policy.initialDelayMs) ||
      !Number.isSafeInteger(policy.multiplier) ||
      !duration(policy.capMs)
    ) {
      checks.push(unknown(policy, 'missing-evidence'));
      continue;
    }
    if (attempts! > LIMIT + 1) {
      checks.push(unknown(policy, 'schedule-too-long'));
      continue;
    }
    if (attempts! > 1 && policy.jitter === undefined) {
      checks.push(unknown(policy, 'missing-evidence'));
      continue;
    }
    if (policy.jitter !== undefined && !['none', 'full', 'equal'].includes(policy.jitter)) {
      checks.push(unknown(policy, 'unsupported-jitter'));
      continue;
    }

    const retryDelayBoundsMs: { max: number }[] = [];
    let delay = Math.min(policy.initialDelayMs!, policy.capMs!);
    for (let retry = 0; retry < attempts! - 1; retry++) {
      retryDelayBoundsMs.push({ max: delay });
      if (retry < attempts! - 2 && delay < policy.capMs!) {
        if (delay === 0 || policy.multiplier === 1) continue;
        delay =
          policy.multiplier! > policy.capMs! / delay ? policy.capMs! : delay * policy.multiplier!;
      }
    }
    const envelope = assessRetryTimeEnvelopes([{ ...policy, retryDelayBoundsMs }]).checks[0]!;
    checks.push({ ...envelope, validatorVersion: RETRY_SCHEDULE_CONSISTENCY_VERSION });
  }
  return { validatorVersion: RETRY_SCHEDULE_CONSISTENCY_VERSION, checks };
}

export { RETRY_TIME_ENVELOPE_VERSION };
