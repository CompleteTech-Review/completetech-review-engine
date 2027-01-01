/** Offline bound for configured queue retry delays against message retention. */
export const QUEUE_RETRY_DELAY_RETENTION_VERSION = '1.0.0';

const MAX_POLICIES = 1_000;
const MAX_ATTEMPTS = 1_000;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

export type QueueRetryRetentionOrigin = 'enqueue' | 'first-delivery' | 'unknown';
export type QueueRetryExpiryAction = 'prevents-delivery' | 'dead-letter' | 'log-only' | 'unknown';
export type QueueRetryRetentionReset = 'does-not-reset' | 'resets-on-retry' | 'unknown';

export interface QueueRetryDelaySource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface QueueRetryDelayRetentionPolicy {
  readonly queueId: string;
  readonly source: QueueRetryDelaySource;
  readonly retentionOrigin?: QueueRetryRetentionOrigin;
  readonly expiryAction?: QueueRetryExpiryAction;
  readonly retentionReset?: QueueRetryRetentionReset;
  readonly retentionMs?: number;
  /** Delay from enqueue to the initial delivery attempt. */
  readonly initialDelayMs?: number;
  /** Total attempts including the initial delivery. */
  readonly totalAttempts?: number;
  /** One normalized maximum delay before each retry; capped delays are supplied as-is. */
  readonly retryDelayBoundsMs?: readonly number[];
}

export type QueueRetryDelayRetentionReason =
  | 'unknown-retention-origin'
  | 'unsupported-expiry-semantics'
  | 'unknown-retention-reset'
  | 'retention-resets-on-retry'
  | 'incomplete-policy'
  | 'inconsistent-attempt-count'
  | 'unsafe-arithmetic';

interface CheckBase {
  readonly queueId: string;
  readonly source: QueueRetryDelaySource;
  readonly evidenceLevel: 'model_inferred';
  readonly validatorVersion: typeof QUEUE_RETRY_DELAY_RETENTION_VERSION;
}

export type QueueRetryDelayRetentionCheck =
  | (CheckBase & {
      readonly status: 'fits' | 'retry-unreachable';
      readonly totalAttempts: number;
      readonly retentionMs: number;
      readonly firstUnreachableAttempt: number | null;
      readonly elapsedAtFirstUnreachableAttemptMs: number | null;
      readonly elapsedAtLastAttemptMs: number;
    })
  | (CheckBase & {
      readonly status: 'inconclusive';
      readonly reason: QueueRetryDelayRetentionReason;
    });

export interface QueueRetryDelayRetentionResult {
  readonly validatorVersion: typeof QUEUE_RETRY_DELAY_RETENTION_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly checks: readonly QueueRetryDelayRetentionCheck[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function isSource(value: unknown): value is QueueRetryDelaySource {
  if (!isRecord(value)) return false;
  return (
    isIdentifier(value.repository) &&
    isIdentifier(value.revision) &&
    typeof value.path === 'string' &&
    value.path.length > 0 &&
    value.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(value.path) &&
    typeof value.line === 'number' &&
    Number.isSafeInteger(value.line) &&
    value.line > 0
  );
}

function duration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function evaluate(policy: QueueRetryDelayRetentionPolicy): QueueRetryDelayRetentionCheck {
  if (!isRecord(policy) || !isIdentifier(policy.queueId) || !isSource(policy.source)) invalid();
  const source = { ...policy.source };
  const base: CheckBase = {
    queueId: policy.queueId,
    source,
    evidenceLevel: 'model_inferred',
    validatorVersion: QUEUE_RETRY_DELAY_RETENTION_VERSION,
  };
  const inconclusive = (reason: QueueRetryDelayRetentionReason): QueueRetryDelayRetentionCheck => ({
    ...base,
    status: 'inconclusive',
    reason,
  });

  if (policy.retryDelayBoundsMs !== undefined) {
    if (
      !Array.isArray(policy.retryDelayBoundsMs) ||
      policy.retryDelayBoundsMs.length > MAX_ATTEMPTS
    )
      invalid();
  }
  if (policy.retentionOrigin !== 'enqueue' && policy.retentionOrigin !== 'first-delivery') {
    return inconclusive('unknown-retention-origin');
  }
  if (policy.expiryAction !== 'prevents-delivery')
    return inconclusive('unsupported-expiry-semantics');
  if (policy.retentionReset === 'unknown' || policy.retentionReset === undefined) {
    return inconclusive('unknown-retention-reset');
  }
  if (policy.retentionReset !== 'does-not-reset') return inconclusive('retention-resets-on-retry');
  if (
    !duration(policy.retentionMs) ||
    !duration(policy.initialDelayMs) ||
    !Number.isSafeInteger(policy.totalAttempts) ||
    policy.totalAttempts! < 1 ||
    !policy.retryDelayBoundsMs ||
    policy.retryDelayBoundsMs.some((delay) => !duration(delay))
  ) {
    return inconclusive('incomplete-policy');
  }
  if (policy.totalAttempts! > MAX_ATTEMPTS) invalid();
  if (policy.retryDelayBoundsMs.length !== policy.totalAttempts! - 1) {
    return inconclusive('inconsistent-attempt-count');
  }

  const retention = BigInt(policy.retentionMs);
  let elapsed = policy.retentionOrigin === 'enqueue' ? BigInt(policy.initialDelayMs) : 0n;
  let firstUnreachableAttempt: number | null = null;
  let elapsedAtFirstUnreachableAttemptMs: bigint | null = null;
  let elapsedAtLastAttemptMs = 0n;
  for (let index = 0; index < policy.totalAttempts!; index++) {
    const attempt = index + 1;
    elapsedAtLastAttemptMs = elapsed;
    if (firstUnreachableAttempt === null && elapsed >= retention) {
      firstUnreachableAttempt = attempt;
      elapsedAtFirstUnreachableAttemptMs = elapsed;
    }
    if (index < policy.retryDelayBoundsMs.length)
      elapsed += BigInt(policy.retryDelayBoundsMs[index]!);
    if (elapsed > MAX_SAFE) return inconclusive('unsafe-arithmetic');
  }
  if (elapsedAtLastAttemptMs > MAX_SAFE) return inconclusive('unsafe-arithmetic');
  return {
    ...base,
    status: firstUnreachableAttempt === null ? 'fits' : 'retry-unreachable',
    totalAttempts: policy.totalAttempts!,
    retentionMs: policy.retentionMs,
    firstUnreachableAttempt,
    elapsedAtFirstUnreachableAttemptMs:
      elapsedAtFirstUnreachableAttemptMs === null
        ? null
        : Number(elapsedAtFirstUnreachableAttemptMs),
    elapsedAtLastAttemptMs: Number(elapsedAtLastAttemptMs),
  };
}

/** Evaluates caller-normalized retry delays as a configuration bound, not a runtime prediction. */
export function assessQueueRetryDelayRetention(
  policies: readonly QueueRetryDelayRetentionPolicy[],
): QueueRetryDelayRetentionResult {
  if (!Array.isArray(policies) || policies.length > MAX_POLICIES) invalid();
  const checks = policies.map(evaluate);
  checks.sort(
    (a, b) =>
      a.queueId.localeCompare(b.queueId) ||
      a.source.path.localeCompare(b.source.path) ||
      a.source.line - b.source.line,
  );
  return {
    validatorVersion: QUEUE_RETRY_DELAY_RETENTION_VERSION,
    evidenceLevel: 'model_inferred',
    checks,
  };
}
