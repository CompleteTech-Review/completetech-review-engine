import { RETRY_TIME_ENVELOPE_VERSION, type RetryTimeSource } from './retry-time-envelope.js';

const LIMIT = 1000;

export interface RetryVariableAttemptEnvelopePolicy {
  readonly source?: RetryTimeSource;
  /** Total attempts, including the initial attempt. */
  readonly totalAttempts?: number;
  /** One maximum timeout for each attempt, in milliseconds. */
  readonly attemptTimeoutBoundsMs?: readonly number[];
  /** One maximum delay between each adjacent pair of attempts, in milliseconds. */
  readonly interveningDelayBoundsMs?: readonly number[];
  /** Total deadline in milliseconds. */
  readonly deadlineMs?: number;
}

export interface RetryVariableAttemptEnvelopeCheck {
  readonly status: 'fits' | 'exceeds' | 'unknown';
  readonly source?: RetryTimeSource;
  /** One-based attempt number, when its worst-case completion first exceeds the deadline. */
  readonly firstExceededAttempt?: number;
  readonly totalDurationMs?: number;
  readonly deadlineMs?: number;
  readonly excessMs?: number;
  readonly reason?: 'missing-evidence' | 'inconsistent-attempt-count' | 'unsafe-arithmetic';
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_TIME_ENVELOPE_VERSION;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function validSource(value: unknown): value is RetryTimeSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryTimeSource;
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

function denseDurationVector(value: unknown): value is readonly number[] {
  if (!Array.isArray(value) || value.length > LIMIT) return false;
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index) || !duration(value[index])) return false;
  }
  return true;
}

/** Assesses only caller-declared timeout and delay maxima; it does not infer a retry policy. */
export function assessRetryVariableAttemptEnvelopes(
  policies: readonly RetryVariableAttemptEnvelopePolicy[],
): {
  readonly validatorVersion: typeof RETRY_TIME_ENVELOPE_VERSION;
  readonly checks: readonly RetryVariableAttemptEnvelopeCheck[];
} {
  if (!Array.isArray(policies) || policies.length > LIMIT)
    throw new Error('invalid normalized input');

  const checks: RetryVariableAttemptEnvelopeCheck[] = [];
  for (const policy of policies) {
    if (!policy || typeof policy !== 'object' || Array.isArray(policy))
      throw new Error('invalid normalized input');
    if (policy.source !== undefined && !validSource(policy.source))
      throw new Error('invalid normalized input');

    const base = {
      ...(policy.source ? { source: { ...policy.source } } : {}),
      evidenceLevel: 'static_tool' as const,
      validatorVersion: RETRY_TIME_ENVELOPE_VERSION as typeof RETRY_TIME_ENVELOPE_VERSION,
    };
    const unknown = (reason: NonNullable<RetryVariableAttemptEnvelopeCheck['reason']>) =>
      checks.push({ ...base, status: 'unknown', reason });
    if (
      !policy.source ||
      !Number.isSafeInteger(policy.totalAttempts) ||
      (policy.totalAttempts as number) < 1 ||
      !duration(policy.deadlineMs) ||
      !denseDurationVector(policy.attemptTimeoutBoundsMs) ||
      !denseDurationVector(policy.interveningDelayBoundsMs)
    ) {
      unknown('missing-evidence');
      continue;
    }
    const attempts = policy.totalAttempts as number;
    const timeouts = policy.attemptTimeoutBoundsMs;
    const delays = policy.interveningDelayBoundsMs;
    if (timeouts.length !== attempts || delays.length !== attempts - 1) {
      unknown('inconsistent-attempt-count');
      continue;
    }

    let elapsed = 0;
    let firstExceededAttempt: number | undefined;
    let safe = true;
    for (let index = 0; index < attempts; index++) {
      const completion = elapsed + timeouts[index]!;
      if (!Number.isSafeInteger(completion)) {
        safe = false;
        break;
      }
      elapsed = completion;
      if (firstExceededAttempt === undefined && elapsed > policy.deadlineMs)
        firstExceededAttempt = index + 1;
      if (index < delays.length) {
        const nextStart = elapsed + delays[index]!;
        if (!Number.isSafeInteger(nextStart)) {
          safe = false;
          break;
        }
        elapsed = nextStart;
      }
    }
    if (!safe) {
      unknown('unsafe-arithmetic');
      continue;
    }
    checks.push({
      ...base,
      status: firstExceededAttempt === undefined ? 'fits' : 'exceeds',
      totalDurationMs: elapsed,
      deadlineMs: policy.deadlineMs,
      ...(firstExceededAttempt === undefined
        ? {}
        : { firstExceededAttempt, excessMs: elapsed - policy.deadlineMs }),
      ...(firstExceededAttempt === undefined ? { excessMs: 0 } : {}),
    });
  }
  return { validatorVersion: RETRY_TIME_ENVELOPE_VERSION, checks };
}
