/** Offline bounded comparison of explicit retry jitter intervals and a deadline. */
export const RETRY_BACKOFF_JITTER_ENVELOPE_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetryBackoffJitterSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryBackoffJitterEnvelopePolicy {
  readonly source?: RetryBackoffJitterSource;
  /** Total attempts, including the initial attempt. */
  readonly totalAttempts?: number;
  /** Maximum time allowed for each attempt, in milliseconds. */
  readonly perAttemptMs?: number;
  /** Explicit inclusive minimum and maximum for each retry delay. */
  readonly retryDelayBoundsMs?: readonly {
    readonly min?: number;
    readonly max?: number;
  }[];
  /** Total deadline in milliseconds. */
  readonly deadlineMs?: number;
}

export interface RetryBackoffJitterEnvelopeCheck {
  readonly status: 'all-fit' | 'some-fit' | 'none-fit' | 'unknown';
  readonly source?: RetryBackoffJitterSource;
  readonly shortestCaseMs?: number;
  readonly longestCaseMs?: number;
  /** One-based attempt at which the upper envelope first passes the deadline. */
  readonly earliestAffectedAttempt?: number | null;
  readonly deadlineMs?: number;
  readonly reason?:
    'missing-evidence' | 'inconsistent-attempt-count' | 'invalid-interval' | 'unsafe-arithmetic';
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_BACKOFF_JITTER_ENVELOPE_VERSION;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function validSource(value: unknown): value is RetryBackoffJitterSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryBackoffJitterSource;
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

/** The caller must bind normalized source identities and intervals to the reviewed snapshot. */
export function assessRetryBackoffJitterEnvelopes(
  policies: readonly RetryBackoffJitterEnvelopePolicy[],
): {
  readonly validatorVersion: typeof RETRY_BACKOFF_JITTER_ENVELOPE_VERSION;
  readonly checks: readonly RetryBackoffJitterEnvelopeCheck[];
} {
  if (!Array.isArray(policies) || policies.length > LIMIT)
    throw new Error('invalid normalized input');

  const checks: RetryBackoffJitterEnvelopeCheck[] = [];
  for (const policy of policies) {
    if (!policy || typeof policy !== 'object' || Array.isArray(policy))
      throw new Error('invalid normalized input');
    if (policy.source !== undefined && !validSource(policy.source))
      throw new Error('invalid normalized input');
    const delays = policy.retryDelayBoundsMs;
    if (delays !== undefined) {
      if (!Array.isArray(delays) || delays.length > LIMIT)
        throw new Error('invalid normalized input');
      for (const bound of delays)
        if (!bound || typeof bound !== 'object' || Array.isArray(bound))
          throw new Error('invalid normalized input');
    }
    const base = {
      ...(policy.source ? { source: { ...policy.source } } : {}),
      evidenceLevel: 'static_tool' as const,
      validatorVersion:
        RETRY_BACKOFF_JITTER_ENVELOPE_VERSION as typeof RETRY_BACKOFF_JITTER_ENVELOPE_VERSION,
    };
    const unknown = (reason: NonNullable<RetryBackoffJitterEnvelopeCheck['reason']>) =>
      checks.push({ ...base, status: 'unknown', reason });

    if (
      !policy.source ||
      !Number.isSafeInteger(policy.totalAttempts) ||
      (policy.totalAttempts as number) < 1 ||
      !duration(policy.perAttemptMs) ||
      !duration(policy.deadlineMs) ||
      !delays ||
      delays.some(
        (bound: { readonly min?: number; readonly max?: number }) =>
          !duration(bound.min) || !duration(bound.max),
      )
    ) {
      unknown('missing-evidence');
      continue;
    }
    if (
      delays.some(
        (bound: { readonly min?: number; readonly max?: number }) => bound.min! > bound.max!,
      )
    ) {
      unknown('invalid-interval');
      continue;
    }
    if (delays.length !== policy.totalAttempts! - 1) {
      unknown('inconsistent-attempt-count');
      continue;
    }

    let shortestCaseMs = 0;
    let longestCaseMs = 0;
    let earliestAffectedAttempt: number | null = null;
    let safe = true;
    for (let attempt = 0; attempt < policy.totalAttempts!; attempt++) {
      const shortestAttemptEnd = shortestCaseMs + policy.perAttemptMs!;
      const longestAttemptEnd = longestCaseMs + policy.perAttemptMs!;
      if (!Number.isSafeInteger(shortestAttemptEnd) || !Number.isSafeInteger(longestAttemptEnd)) {
        safe = false;
        break;
      }
      shortestCaseMs = shortestAttemptEnd;
      longestCaseMs = longestAttemptEnd;
      if (earliestAffectedAttempt === null && longestCaseMs > policy.deadlineMs!)
        earliestAffectedAttempt = attempt + 1;
      if (attempt < delays.length) {
        const shortestNext = shortestCaseMs + delays[attempt]!.min!;
        const longestNext = longestCaseMs + delays[attempt]!.max!;
        if (!Number.isSafeInteger(shortestNext) || !Number.isSafeInteger(longestNext)) {
          safe = false;
          break;
        }
        shortestCaseMs = shortestNext;
        longestCaseMs = longestNext;
      }
    }
    if (!safe) {
      unknown('unsafe-arithmetic');
      continue;
    }
    const status =
      longestCaseMs <= policy.deadlineMs
        ? 'all-fit'
        : shortestCaseMs <= policy.deadlineMs
          ? 'some-fit'
          : 'none-fit';
    checks.push({
      ...base,
      status,
      shortestCaseMs,
      longestCaseMs,
      earliestAffectedAttempt,
      deadlineMs: policy.deadlineMs,
    });
  }
  return { validatorVersion: RETRY_BACKOFF_JITTER_ENVELOPE_VERSION, checks };
}
