/** Offline worst-case retry schedule check over caller-normalized records. */
export const RETRY_TIME_ENVELOPE_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetryTimeSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryTimeEnvelopePolicy {
  readonly source?: RetryTimeSource;
  /** Total attempts, including the initial attempt. */
  readonly totalAttempts?: number;
  /** Maximum time allowed for each attempt, in milliseconds. */
  readonly perAttemptMs?: number;
  /** One caller-supplied maximum delay for each retry, in milliseconds. */
  readonly retryDelayBoundsMs?: readonly { readonly max?: number }[];
  /** Total deadline in milliseconds. */
  readonly deadlineMs?: number;
}

export interface RetryTimeEnvelopeCheck {
  readonly status: 'fits' | 'exceeds' | 'unknown';
  readonly source?: RetryTimeSource;
  readonly worstCaseMs?: number;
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

/** The caller must bind normalized source identities and bounds to the reviewed snapshot. */
export function assessRetryTimeEnvelopes(policies: readonly RetryTimeEnvelopePolicy[]): {
  readonly validatorVersion: typeof RETRY_TIME_ENVELOPE_VERSION;
  readonly checks: readonly RetryTimeEnvelopeCheck[];
} {
  if (!Array.isArray(policies) || policies.length > LIMIT)
    throw new Error('invalid normalized input');

  const checks: RetryTimeEnvelopeCheck[] = [];
  for (const policy of policies) {
    if (!policy || typeof policy !== 'object' || Array.isArray(policy))
      throw new Error('invalid normalized input');
    const sourceValid = policy.source === undefined || validSource(policy.source);
    if (!sourceValid) throw new Error('invalid normalized input');
    const delays = policy.retryDelayBoundsMs;
    if (delays !== undefined) {
      if (!Array.isArray(delays) || delays.length > LIMIT)
        throw new Error('invalid normalized input');
      for (const bound of delays)
        if (!bound || typeof bound !== 'object' || Array.isArray(bound))
          throw new Error('invalid normalized input');
    }
    const resultBase = {
      ...(policy.source ? { source: { ...policy.source } } : {}),
      evidenceLevel: 'static_tool' as const,
      validatorVersion: RETRY_TIME_ENVELOPE_VERSION as typeof RETRY_TIME_ENVELOPE_VERSION,
    };
    const unknown = (reason: NonNullable<RetryTimeEnvelopeCheck['reason']>) =>
      checks.push({ ...resultBase, status: 'unknown', reason });
    if (
      !policy.source ||
      !Number.isSafeInteger(policy.totalAttempts) ||
      (policy.totalAttempts as number) < 1 ||
      !duration(policy.perAttemptMs) ||
      !duration(policy.deadlineMs) ||
      !delays ||
      delays.some((bound: { readonly max?: number }) => !duration(bound.max))
    ) {
      unknown('missing-evidence');
      continue;
    }
    if (delays.length !== policy.totalAttempts - 1) {
      unknown('inconsistent-attempt-count');
      continue;
    }

    let worstCaseMs = 0;
    let safe = true;
    for (let attempt = 0; attempt < policy.totalAttempts; attempt++) {
      const nextAttempt = worstCaseMs + policy.perAttemptMs;
      if (!Number.isSafeInteger(nextAttempt)) {
        safe = false;
        break;
      }
      worstCaseMs = nextAttempt;
      if (attempt < delays.length) {
        const nextDelay = worstCaseMs + delays[attempt]!.max!;
        if (!Number.isSafeInteger(nextDelay)) {
          safe = false;
          break;
        }
        worstCaseMs = nextDelay;
      }
    }
    if (!safe) {
      unknown('unsafe-arithmetic');
      continue;
    }
    const exceeds = worstCaseMs > policy.deadlineMs;
    checks.push({
      ...resultBase,
      status: exceeds ? 'exceeds' : 'fits',
      worstCaseMs,
      deadlineMs: policy.deadlineMs,
      excessMs: exceeds ? worstCaseMs - policy.deadlineMs : 0,
    });
  }
  return { validatorVersion: RETRY_TIME_ENVELOPE_VERSION, checks };
}
