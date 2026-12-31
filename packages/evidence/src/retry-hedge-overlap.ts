/** Offline worst-case overlap check for caller-normalized retry attempts. */
export const RETRY_HEDGE_OVERLAP_VERSION = '1.0.0';
const LIMIT = 1_000;

export interface RetryHedgeOverlapSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryHedgeAttempt {
  /** Offset from the common request start, in milliseconds. */
  readonly startOffsetMs?: number;
  /** Maximum time this attempt can run, in milliseconds. */
  readonly maxDurationMs?: number;
  /** Whether this attempt is guaranteed to stop before the next attempt starts. */
  readonly cancellationBeforeNext?: 'guaranteed' | 'not-guaranteed' | 'unknown';
}

export interface RetryHedgeOverlapPolicy {
  readonly source?: RetryHedgeOverlapSource;
  readonly simultaneousAttemptLimit?: number;
  readonly deadlineMs?: number;
  readonly attempts?: readonly RetryHedgeAttempt[];
}

export interface RetryHedgeOverlapCheck {
  readonly status: 'fits' | 'exceeds' | 'unknown';
  readonly source?: RetryHedgeOverlapSource;
  readonly simultaneousAttemptLimit?: number;
  readonly maximumOverlap?: number;
  readonly firstExcessAtMs?: number;
  /** One-based attempt ordinals active at the first instant over budget. */
  readonly participatingAttemptOrdinals?: readonly number[];
  readonly deadlineMs?: number;
  readonly reason?: 'missing-evidence' | 'inconsistent-attempt-order' | 'unsafe-arithmetic';
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_HEDGE_OVERLAP_VERSION;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function validSource(value: unknown): value is RetryHedgeOverlapSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryHedgeOverlapSource;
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

function object(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The caller binds normalized timing and cancellation claims to the reviewed snapshot. */
export function assessRetryHedgeOverlap(policies: readonly RetryHedgeOverlapPolicy[]): {
  readonly validatorVersion: typeof RETRY_HEDGE_OVERLAP_VERSION;
  readonly checks: readonly RetryHedgeOverlapCheck[];
} {
  if (!Array.isArray(policies) || policies.length > LIMIT)
    throw new Error('invalid normalized input');

  const checks: RetryHedgeOverlapCheck[] = [];
  for (const policy of policies) {
    if (!object(policy)) throw new Error('invalid normalized input');
    const sourceValid = policy.source === undefined || validSource(policy.source);
    if (!sourceValid) throw new Error('invalid normalized input');
    const attempts = policy.attempts;
    if (attempts !== undefined) {
      if (!Array.isArray(attempts) || attempts.length > LIMIT)
        throw new Error('invalid normalized input');
      for (const attempt of attempts)
        if (!object(attempt)) throw new Error('invalid normalized input');
    }
    const resultBase: {
      readonly source?: RetryHedgeOverlapSource;
      readonly evidenceLevel: 'static_tool';
      readonly validatorVersion: typeof RETRY_HEDGE_OVERLAP_VERSION;
    } = {
      ...(policy.source ? { source: { ...policy.source } } : {}),
      evidenceLevel: 'static_tool' as const,
      validatorVersion: RETRY_HEDGE_OVERLAP_VERSION,
    };
    const unknown = (reason: NonNullable<RetryHedgeOverlapCheck['reason']>) =>
      checks.push({ ...resultBase, status: 'unknown', reason });
    if (
      !policy.source ||
      !Number.isSafeInteger(policy.simultaneousAttemptLimit) ||
      (policy.simultaneousAttemptLimit as number) < 1 ||
      !duration(policy.deadlineMs) ||
      !attempts ||
      attempts.length < 1
    ) {
      unknown('missing-evidence');
      continue;
    }
    const normalizedAttempts = attempts as readonly RetryHedgeAttempt[];
    if (
      normalizedAttempts.some(
        (attempt) => !duration(attempt.startOffsetMs) || !duration(attempt.maxDurationMs),
      )
    ) {
      unknown('missing-evidence');
      continue;
    }
    if (
      normalizedAttempts.some(
        (attempt, index) =>
          index > 0 && attempt.startOffsetMs! < normalizedAttempts[index - 1]!.startOffsetMs!,
      )
    ) {
      unknown('inconsistent-attempt-order');
      continue;
    }
    if (
      normalizedAttempts
        .slice(0, -1)
        .some(
          (attempt) =>
            attempt.cancellationBeforeNext !== 'guaranteed' &&
            attempt.cancellationBeforeNext !== 'not-guaranteed' &&
            attempt.cancellationBeforeNext !== 'unknown',
        ) ||
      normalizedAttempts
        .slice(0, -1)
        .some((attempt) => attempt.cancellationBeforeNext === 'unknown')
    ) {
      unknown('missing-evidence');
      continue;
    }

    const intervals: { start: number; end: number; ordinal: number }[] = [];
    let safe = true;
    for (let index = 0; index < normalizedAttempts.length; index++) {
      const attempt = normalizedAttempts[index]!;
      const unboundedEnd = attempt.startOffsetMs! + attempt.maxDurationMs!;
      if (!Number.isSafeInteger(unboundedEnd)) {
        safe = false;
        break;
      }
      let end = Math.min(unboundedEnd, policy.deadlineMs!);
      if (index < normalizedAttempts.length - 1 && attempt.cancellationBeforeNext === 'guaranteed')
        end = Math.min(end, normalizedAttempts[index + 1]!.startOffsetMs!);
      if (attempt.startOffsetMs! < end)
        intervals.push({ start: attempt.startOffsetMs!, end, ordinal: index + 1 });
    }
    if (!safe) {
      unknown('unsafe-arithmetic');
      continue;
    }

    const times = [...new Set(intervals.flatMap(({ start, end }) => [start, end]))].sort(
      (left, right) => left - right,
    );
    let maximumOverlap = 0;
    let firstExcessAtMs: number | undefined;
    let participatingAttemptOrdinals: number[] | undefined;
    for (const time of times) {
      const active = intervals
        .filter(({ start, end }) => start <= time && time < end)
        .map(({ ordinal }) => ordinal);
      maximumOverlap = Math.max(maximumOverlap, active.length);
      if (
        firstExcessAtMs === undefined &&
        active.length > (policy.simultaneousAttemptLimit as number)
      ) {
        firstExcessAtMs = time;
        participatingAttemptOrdinals = active;
      }
    }
    checks.push({
      ...resultBase,
      status: firstExcessAtMs === undefined ? 'fits' : 'exceeds',
      simultaneousAttemptLimit: policy.simultaneousAttemptLimit as number,
      maximumOverlap,
      ...(firstExcessAtMs === undefined
        ? {}
        : { firstExcessAtMs, participatingAttemptOrdinals: participatingAttemptOrdinals! }),
      deadlineMs: policy.deadlineMs as number,
    });
  }
  return { validatorVersion: RETRY_HEDGE_OVERLAP_VERSION, checks };
}
