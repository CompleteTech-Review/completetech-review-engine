/** Offline comparison of explicit retry gaps with normalized reset windows. */
export const RETRY_BACKOFF_RESET_WINDOW_VERSION = '1.0.0';
const LIMIT = 1_000;
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

export interface RetryBackoffResetWindowSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryBackoffDuration {
  readonly value: number;
  readonly unit: 'ms' | 's';
}

export interface RetryBackoffGap {
  /** Exact wait after this attempt's failure. */
  readonly delay: RetryBackoffDuration;
  /** False for the final possible attempt: this wait schedules no retry. */
  readonly retryScheduled: boolean;
}

export interface RetryBackoffResetWindowPolicy {
  readonly policyId: string;
  readonly source: RetryBackoffResetWindowSource;
  /** Nominal maximum attempts, including the initial attempt. */
  readonly attemptCap: number;
  readonly resetInterval: RetryBackoffDuration;
  /** Inclusive resets at equality; exclusive requires a strictly longer wait. */
  readonly boundary: 'inclusive' | 'exclusive';
  /** The caller has established that the reset clock starts after failure. */
  readonly clockOrigin: 'after-failure' | 'unknown';
  /** One exact post-failure wait for each possible attempt, including terminal wait. */
  readonly gaps: readonly RetryBackoffGap[];
}

export interface RetryBackoffResetWindowCheck {
  readonly policyId: string;
  readonly source: RetryBackoffResetWindowSource;
  readonly status: 'reset-before-cap' | 'no-reset-before-cap' | 'inconclusive';
  readonly resetAfterAttempt?: number;
  readonly nextAttempt?: number;
  readonly delayMs?: number;
  readonly resetIntervalMs?: number;
  readonly reason?: 'unknown-clock-origin' | 'incomplete-schedule' | 'unsafe-arithmetic';
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_BACKOFF_RESET_WINDOW_VERSION;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value);
}

function durationMs(value: unknown): number | undefined {
  if (!object(value) || !Number.isSafeInteger(value.value) || (value.value as number) < 0) return;
  if (value.unit !== 'ms' && value.unit !== 's') return;
  const result = (value.value as number) * (value.unit === 's' ? 1_000 : 1);
  return Number.isSafeInteger(result) ? result : undefined;
}

function validSource(value: unknown): value is RetryBackoffResetWindowSource {
  if (!object(value)) return false;
  return (
    identifier(value.repository) &&
    identifier(value.revision) &&
    typeof value.path === 'string' &&
    value.path.length > 0 &&
    value.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(value.path) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0
  );
}

/** Compare only caller-normalized values; never infer defaults or execute retry code. */
export function assessRetryBackoffResetWindows(
  policies: readonly RetryBackoffResetWindowPolicy[],
): {
  readonly validatorVersion: typeof RETRY_BACKOFF_RESET_WINDOW_VERSION;
  readonly checks: readonly RetryBackoffResetWindowCheck[];
} {
  if (!Array.isArray(policies) || policies.length > LIMIT)
    throw new Error('invalid normalized input');
  const checks: RetryBackoffResetWindowCheck[] = [];
  const seen = new Set<string>();
  for (const candidate of policies) {
    const policy: unknown = candidate;
    if (
      !object(policy) ||
      !identifier(policy.policyId) ||
      !validSource(policy.source) ||
      !Number.isSafeInteger(policy.attemptCap) ||
      (policy.attemptCap as number) < 1 ||
      !object(policy.resetInterval) ||
      !Array.isArray(policy.gaps) ||
      policy.gaps.length > LIMIT ||
      (policy.boundary !== 'inclusive' && policy.boundary !== 'exclusive') ||
      (policy.clockOrigin !== 'after-failure' && policy.clockOrigin !== 'unknown')
    )
      throw new Error('invalid normalized input');
    const normalized = policy as unknown as RetryBackoffResetWindowPolicy;
    const key = `${normalized.source.repository}\0${normalized.policyId}`;
    if (seen.has(key)) throw new Error('invalid normalized input');
    seen.add(key);
    for (const gap of normalized.gaps)
      if (!object(gap) || typeof gap.retryScheduled !== 'boolean' || !object(gap.delay))
        throw new Error('invalid normalized input');

    const base = {
      policyId: normalized.policyId,
      source: { ...normalized.source },
      evidenceLevel: 'static_tool' as const,
      validatorVersion:
        RETRY_BACKOFF_RESET_WINDOW_VERSION as typeof RETRY_BACKOFF_RESET_WINDOW_VERSION,
    };
    const resetIntervalMs = durationMs(normalized.resetInterval);
    const delays = normalized.gaps.map((gap) => durationMs(gap.delay));
    const unknown = (reason: Exclude<RetryBackoffResetWindowCheck['reason'], undefined>) =>
      checks.push({ ...base, status: 'inconclusive', reason });
    if (normalized.clockOrigin === 'unknown') {
      unknown('unknown-clock-origin');
      continue;
    }
    if (resetIntervalMs === undefined || delays.some((delay) => delay === undefined)) {
      unknown('unsafe-arithmetic');
      continue;
    }
    if (
      normalized.gaps.length !== normalized.attemptCap ||
      normalized.gaps.some((gap, index) => gap.retryScheduled !== index < normalized.attemptCap - 1)
    ) {
      unknown('incomplete-schedule');
      continue;
    }

    let finding: RetryBackoffResetWindowCheck | undefined;
    for (let index = 0; index < normalized.attemptCap - 1; index++) {
      const delayMs = delays[index]!;
      const resets =
        normalized.boundary === 'inclusive'
          ? delayMs >= resetIntervalMs
          : delayMs > resetIntervalMs;
      if (resets) {
        finding = {
          ...base,
          status: 'reset-before-cap',
          resetAfterAttempt: index + 1,
          nextAttempt: index + 2,
          delayMs,
          resetIntervalMs,
        };
        break;
      }
    }
    checks.push(finding ?? { ...base, status: 'no-reset-before-cap' });
  }
  return { validatorVersion: RETRY_BACKOFF_RESET_WINDOW_VERSION, checks };
}
