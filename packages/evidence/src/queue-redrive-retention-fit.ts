/** Offline queue retry and redrive timing check against source queue retention. */
export const QUEUE_REDRIVE_RETENTION_FIT_VERSION = '1.0.0';

const MAX_POLICIES = 1000;
const MAX_ATTEMPTS = 1000;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

export type QueueAttemptSemantics =
  'total-attempts-including-initial' | 'retries-after-initial' | 'unknown';

export type QueueClockSemantics = 'overlapping' | 'sequential' | 'unspecified';

export interface QueueRedriveSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface QueueAttemptWait {
  /** Mandatory processing duration for this attempt, in milliseconds. */
  readonly processingWaitMs?: number;
  /** Mandatory visibility timeout duration for this attempt, in milliseconds. */
  readonly visibilityWaitMs?: number;
}

export interface QueueRedriveRetentionPolicy {
  readonly queueId: string;
  readonly source: QueueRedriveSource;
  readonly attemptSemantics?: QueueAttemptSemantics;
  /** Interpretation depends on `attemptSemantics`. */
  readonly maxAttempts?: number;
  readonly clockSemantics?: QueueClockSemantics;
  /** When true with `overlapping` clocks, intervening retry delay runs within visibility wait. */
  readonly delayOverlapsVisibility?: boolean;
  /** Source queue retention window, in milliseconds. */
  readonly retentionMs?: number;
  /** One entry per attempt, in execution order. */
  readonly attemptWaits?: readonly QueueAttemptWait[];
  /** One intervening delay between consecutive attempts (`totalAttempts - 1` entries). */
  readonly interveningDelaysMs?: readonly number[];
}

export type QueueRedriveInconclusiveReason =
  | 'unspecified-attempt-semantics'
  | 'unspecified-clock-semantics'
  | 'incomplete-policy'
  | 'inconsistent-attempt-count'
  | 'unsafe-arithmetic';

interface CheckBase {
  readonly queueId: string;
  readonly source: QueueRedriveSource;
  readonly evidenceLevel: 'model_inferred';
  readonly validatorVersion: typeof QUEUE_REDRIVE_RETENTION_FIT_VERSION;
}

export type QueueRedriveRetentionCheck =
  | (CheckBase & {
      readonly status: 'fits' | 'consumes-retention';
      readonly totalAttempts: number;
      readonly earliestRedriveMs: number;
      readonly retentionMs: number;
      readonly headroomMs: number;
      readonly excessMs: number;
      readonly exactExpiry: boolean;
      readonly firstUnreachableAttempt: number | null;
    })
  | (CheckBase & {
      readonly status: 'inconclusive';
      readonly reason: QueueRedriveInconclusiveReason;
    });

export interface QueueRedriveRetentionFitResult {
  readonly validatorVersion: typeof QUEUE_REDRIVE_RETENTION_FIT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly checks: readonly QueueRedriveRetentionCheck[];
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

function isSafePath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(value)
  );
}

function isValidSource(value: unknown): value is QueueRedriveSource {
  if (!isRecord(value)) return false;
  return (
    isIdentifier(value.repository) &&
    isIdentifier(value.revision) &&
    isSafePath(value.path) &&
    typeof value.line === 'number' &&
    Number.isSafeInteger(value.line) &&
    value.line > 0
  );
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function maxBigInt(...values: readonly bigint[]): bigint {
  let result = values[0]!;
  for (let i = 1; i < values.length; i++) {
    if (values[i]! > result) result = values[i]!;
  }
  return result;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareChecks(a: QueueRedriveRetentionCheck, b: QueueRedriveRetentionCheck): number {
  return (
    compareText(a.queueId, b.queueId) ||
    compareText(a.source.repository, b.source.repository) ||
    compareText(a.source.revision, b.source.revision) ||
    compareText(a.source.path, b.source.path) ||
    a.source.line - b.source.line
  );
}

function evaluatePolicy(policy: QueueRedriveRetentionPolicy): QueueRedriveRetentionCheck {
  if (!isRecord(policy)) invalid();
  if (!isIdentifier(policy.queueId)) invalid();
  if (!isValidSource(policy.source)) invalid();

  const sourceCopy: QueueRedriveSource = {
    repository: policy.source.repository,
    revision: policy.source.revision,
    path: policy.source.path,
    line: policy.source.line,
  };

  const base: CheckBase = {
    queueId: policy.queueId,
    source: sourceCopy,
    evidenceLevel: 'model_inferred',
    validatorVersion: QUEUE_REDRIVE_RETENTION_FIT_VERSION,
  };

  const inconclusive = (reason: QueueRedriveInconclusiveReason): QueueRedriveRetentionCheck => ({
    ...base,
    status: 'inconclusive',
    reason,
  });

  if (policy.attemptWaits !== undefined) {
    if (!Array.isArray(policy.attemptWaits) || policy.attemptWaits.length > MAX_ATTEMPTS) invalid();
    for (const entry of policy.attemptWaits) {
      if (!isRecord(entry)) invalid();
    }
  }

  if (policy.interveningDelaysMs !== undefined) {
    if (
      !Array.isArray(policy.interveningDelaysMs) ||
      policy.interveningDelaysMs.length > MAX_ATTEMPTS
    ) {
      invalid();
    }
  }

  if (
    policy.attemptSemantics !== 'total-attempts-including-initial' &&
    policy.attemptSemantics !== 'retries-after-initial'
  ) {
    return inconclusive('unspecified-attempt-semantics');
  }

  if (policy.clockSemantics !== 'overlapping' && policy.clockSemantics !== 'sequential') {
    return inconclusive('unspecified-clock-semantics');
  }

  if (!isNonNegativeSafeInt(policy.maxAttempts) || !isNonNegativeSafeInt(policy.retentionMs)) {
    return inconclusive('incomplete-policy');
  }

  let totalAttempts: number;
  if (policy.attemptSemantics === 'retries-after-initial') {
    if (policy.maxAttempts === Number.MAX_SAFE_INTEGER) {
      return inconclusive('unsafe-arithmetic');
    }
    totalAttempts = policy.maxAttempts + 1;
  } else {
    if (policy.maxAttempts < 1) {
      return inconclusive('incomplete-policy');
    }
    totalAttempts = policy.maxAttempts;
  }

  if (totalAttempts > MAX_ATTEMPTS) invalid();

  if (!policy.attemptWaits || !policy.interveningDelaysMs) {
    return inconclusive('incomplete-policy');
  }

  if (
    policy.attemptWaits.length !== totalAttempts ||
    policy.interveningDelaysMs.length !== totalAttempts - 1
  ) {
    return inconclusive('inconsistent-attempt-count');
  }

  for (const wait of policy.attemptWaits) {
    if (
      !isNonNegativeSafeInt(wait.processingWaitMs) ||
      !isNonNegativeSafeInt(wait.visibilityWaitMs)
    ) {
      return inconclusive('incomplete-policy');
    }
  }

  for (const delay of policy.interveningDelaysMs) {
    if (!isNonNegativeSafeInt(delay)) {
      return inconclusive('incomplete-policy');
    }
  }

  const retention = BigInt(policy.retentionMs);
  const delayOverlaps =
    policy.clockSemantics === 'overlapping' && policy.delayOverlapsVisibility === true;

  let elapsed = 0n;
  let firstUnreachableAttempt: number | null = null;

  for (let index = 0; index < totalAttempts; index++) {
    const wait = policy.attemptWaits[index]!;
    const processing = BigInt(wait.processingWaitMs!);
    const visibility = BigInt(wait.visibilityWaitMs!);
    const attemptNumber = index + 1;

    if (firstUnreachableAttempt === null && elapsed >= retention) {
      firstUnreachableAttempt = attemptNumber;
    }

    const attemptWait =
      policy.clockSemantics === 'overlapping'
        ? maxBigInt(processing, visibility)
        : processing + visibility;

    const attemptEnd = elapsed + attemptWait;
    if (firstUnreachableAttempt === null && attemptEnd >= retention) {
      firstUnreachableAttempt = attemptNumber;
    }

    if (index < totalAttempts - 1) {
      const delay = BigInt(policy.interveningDelaysMs[index]!);
      if (delayOverlaps) {
        elapsed = elapsed + maxBigInt(processing, visibility, delay);
      } else {
        elapsed = attemptEnd + delay;
      }
    } else {
      elapsed = attemptEnd;
    }

    if (elapsed > MAX_SAFE) {
      return inconclusive('unsafe-arithmetic');
    }
  }

  const consumesRetention = elapsed >= retention;
  const headroom = consumesRetention ? 0n : retention - elapsed;
  const excess = elapsed > retention ? elapsed - retention : 0n;

  return {
    ...base,
    status: consumesRetention ? 'consumes-retention' : 'fits',
    totalAttempts,
    earliestRedriveMs: Number(elapsed),
    retentionMs: policy.retentionMs,
    headroomMs: Number(headroom),
    excessMs: Number(excess),
    exactExpiry: elapsed === retention,
    firstUnreachableAttempt: consumesRetention ? firstUnreachableAttempt : null,
  };
}

/**
 * Compares caller-normalized retry and redrive timing with each queue's retention window.
 * Evaluates queues independently and preserves source attribution without broker defaults.
 */
export function assessQueueRedriveRetentionFit(
  policies: readonly QueueRedriveRetentionPolicy[],
): QueueRedriveRetentionFitResult {
  if (!Array.isArray(policies) || policies.length > MAX_POLICIES) invalid();

  const checks = policies.map(evaluatePolicy);
  checks.sort(compareChecks);

  return {
    validatorVersion: QUEUE_REDRIVE_RETENTION_FIT_VERSION,
    evidenceLevel: 'model_inferred',
    checks,
  };
}
