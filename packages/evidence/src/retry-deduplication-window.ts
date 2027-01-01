/** Offline comparison of normalized retry starts with guaranteed idempotency-key retention. */
export const RETRY_DEDUPLICATION_WINDOW_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetryDeduplicationSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryStartOffsetBounds {
  /** Earliest normalized retry start relative to the first attempt, in milliseconds. */
  readonly min?: number;
  /** Latest normalized retry start relative to the first attempt, in milliseconds. */
  readonly max?: number;
}

export interface RetryDeduplicationPolicy {
  readonly operationId: string;
  /** Stable key identity; retries in this policy reuse this same key. */
  readonly idempotencyKey: string;
  readonly source?: RetryDeduplicationSource;
  /** One start-offset range per retry, excluding the first attempt. */
  readonly retryStartOffsetsMs?: readonly RetryStartOffsetBounds[];
}

export interface RetryDeduplicationGuarantee {
  readonly operationId: string;
  readonly idempotencyKey: string;
  readonly source?: RetryDeduplicationSource;
  /** Guaranteed key lifetime from the first attempt, in milliseconds. */
  readonly retentionMs?: number;
  /** Whether the key is still guaranteed at the exact retention instant. */
  readonly expiryBoundary?: 'inclusive' | 'exclusive';
}

export interface RetryDeduplicationInput {
  readonly policies: readonly RetryDeduplicationPolicy[];
  readonly guarantees: readonly RetryDeduplicationGuarantee[];
}

export interface RetryDeduplicationCheck {
  readonly operationId: string;
  readonly idempotencyKey: string;
  readonly status: 'protected' | 'crosses' | 'uncertain' | 'unknown';
  readonly source?: RetryDeduplicationSource;
  readonly guaranteeSource?: RetryDeduplicationSource;
  readonly retryCount?: number;
  readonly retentionMs?: number;
  readonly expiryBoundary?: 'inclusive' | 'exclusive';
  readonly firstUnprotectedRetry?: {
    readonly retryNumber: number;
    readonly offsetMs: RetryStartOffsetBounds;
  };
  readonly uncertainRetries?: readonly number[];
  readonly reason?:
    | 'missing-evidence'
    | 'operation-mismatch'
    | 'key-mismatch'
    | 'identity-mismatch'
    | 'ambiguous-guarantee'
    | 'invalid-schedule';
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_DEDUPLICATION_WINDOW_VERSION;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function validSource(value: unknown): value is RetryDeduplicationSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryDeduplicationSource;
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

function sameIdentity(a: RetryDeduplicationSource, b: RetryDeduplicationSource): boolean {
  return a.repository === b.repository && a.revision === b.revision;
}

function validateInput(input: unknown): asserts input is RetryDeduplicationInput {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  const { policies, guarantees } = input as RetryDeduplicationInput;
  if (
    !Array.isArray(policies) ||
    !Array.isArray(guarantees) ||
    policies.length > LIMIT ||
    guarantees.length > LIMIT
  )
    throw new Error('invalid normalized input');
  for (const policy of policies) {
    if (
      !policy ||
      typeof policy !== 'object' ||
      Array.isArray(policy) ||
      !identifier(policy.operationId) ||
      !identifier(policy.idempotencyKey) ||
      (policy.source !== undefined && !validSource(policy.source)) ||
      (policy.retryStartOffsetsMs !== undefined &&
        (!Array.isArray(policy.retryStartOffsetsMs) || policy.retryStartOffsetsMs.length > LIMIT))
    )
      throw new Error('invalid normalized input');
    for (const bounds of policy.retryStartOffsetsMs ?? [])
      if (!bounds || typeof bounds !== 'object' || Array.isArray(bounds))
        throw new Error('invalid normalized input');
  }
  for (const guarantee of guarantees)
    if (
      !guarantee ||
      typeof guarantee !== 'object' ||
      Array.isArray(guarantee) ||
      !identifier(guarantee.operationId) ||
      !identifier(guarantee.idempotencyKey) ||
      (guarantee.source !== undefined && !validSource(guarantee.source))
    )
      throw new Error('invalid normalized input');
}

/** The caller binds normalized operation, key, schedule and source identities to the reviewed snapshot. */
export function assessRetryDeduplicationWindows(input: RetryDeduplicationInput): {
  readonly validatorVersion: typeof RETRY_DEDUPLICATION_WINDOW_VERSION;
  readonly checks: readonly RetryDeduplicationCheck[];
} {
  validateInput(input);
  const checks = input.policies.map((policy): RetryDeduplicationCheck => {
    const base = {
      operationId: policy.operationId,
      idempotencyKey: policy.idempotencyKey,
      ...(policy.source ? { source: { ...policy.source } } : {}),
      evidenceLevel: 'static_tool' as const,
      validatorVersion:
        RETRY_DEDUPLICATION_WINDOW_VERSION as typeof RETRY_DEDUPLICATION_WINDOW_VERSION,
    };
    const unknown = (reason: NonNullable<RetryDeduplicationCheck['reason']>) => ({
      ...base,
      status: 'unknown' as const,
      reason,
    });
    if (!policy.source || !policy.retryStartOffsetsMs) return unknown('missing-evidence');
    const rawSchedule = policy.retryStartOffsetsMs;
    if (
      rawSchedule.some(
        (offset) => !duration(offset.min) || !duration(offset.max) || offset.min! > offset.max!,
      )
    )
      return unknown('invalid-schedule');

    const operationGuarantees = input.guarantees.filter(
      (guarantee) => guarantee.operationId === policy.operationId,
    );
    if (operationGuarantees.length === 0) return unknown('operation-mismatch');
    const matchingKey = operationGuarantees.filter(
      (guarantee) => guarantee.idempotencyKey === policy.idempotencyKey,
    );
    if (matchingKey.length === 0) return unknown('key-mismatch');
    if (matchingKey.length !== 1) return unknown('ambiguous-guarantee');
    const guarantee = matchingKey[0]!;
    if (!guarantee.source || !sameIdentity(policy.source, guarantee.source))
      return unknown('identity-mismatch');
    if (
      !duration(guarantee.retentionMs) ||
      (guarantee.expiryBoundary !== 'inclusive' && guarantee.expiryBoundary !== 'exclusive')
    )
      return unknown('missing-evidence');

    const schedule = rawSchedule
      .map((offset) => ({ min: offset.min!, max: offset.max! }))
      .sort((a, b) => a.min - b.min || a.max - b.max);
    const crosses = (offset: number) =>
      guarantee.expiryBoundary === 'inclusive'
        ? offset > guarantee.retentionMs!
        : offset >= guarantee.retentionMs!;
    const definitelyUnprotected = schedule.findIndex((offset) => crosses(offset.min));
    const uncertainRetries = schedule.flatMap((offset, index) =>
      !crosses(offset.min) && crosses(offset.max) ? [index + 1] : [],
    );
    const common = {
      ...base,
      guaranteeSource: { ...guarantee.source },
      retryCount: schedule.length,
      retentionMs: guarantee.retentionMs,
      expiryBoundary: guarantee.expiryBoundary,
      ...(uncertainRetries.length ? { uncertainRetries } : {}),
    };
    if (definitelyUnprotected >= 0) {
      const offset = schedule[definitelyUnprotected]!;
      return {
        ...common,
        status: 'crosses',
        firstUnprotectedRetry: { retryNumber: definitelyUnprotected + 1, offsetMs: offset },
      };
    }
    if (uncertainRetries.length) return { ...common, status: 'uncertain' };
    return { ...common, status: 'protected' };
  });
  return { validatorVersion: RETRY_DEDUPLICATION_WINDOW_VERSION, checks };
}
