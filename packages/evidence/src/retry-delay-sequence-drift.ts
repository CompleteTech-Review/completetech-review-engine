/** Offline comparison of retry delay sequences against caller-declared minima. */
export const RETRY_DELAY_SEQUENCE_DRIFT_VERSION = '1.0.0';
const LIMIT = 1_000;
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

export interface RetryDelaySequenceSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryDelayAttempt {
  readonly error: string;
  readonly delayMs?: number;
  /** False means jitter is still unresolved and the delay cannot be assessed. */
  readonly jitterResolved?: boolean;
}

export interface RetryDelayPolicy {
  readonly operationId: string;
  readonly source?: RetryDelaySequenceSource;
  /** Total calls, including the initial call. */
  readonly totalAttempts?: number;
  /** One record per retry, in ordinal order. */
  readonly retries?: readonly RetryDelayAttempt[];
}

export interface RetryDelaySnapshot {
  readonly repository: string;
  readonly revision: string;
  readonly complete: boolean;
  readonly policies: readonly RetryDelayPolicy[];
}

export interface RetryErrorMinimum {
  readonly operationId: string;
  readonly error: string;
  readonly minDelayMs: number;
}

export interface RetryDelaySequenceDriftInput {
  readonly before: RetryDelaySnapshot;
  readonly after: RetryDelaySnapshot;
  readonly matchedOperationIds: readonly string[];
  readonly minimums: readonly RetryErrorMinimum[];
}

export interface RetryDelayViolation {
  readonly operationId: string;
  readonly error: string;
  /** Retry ordinal starts at 1; the initial call is ordinal 0 and has no delay. */
  readonly retryOrdinal: number;
  readonly beforeDelayMs: number;
  readonly afterDelayMs: number;
  readonly minDelayMs: number;
  readonly source?: RetryDelaySequenceSource;
}

export interface RetryDelayUnassessable {
  readonly operationId: string;
  readonly retryOrdinal?: number;
  readonly reason:
    | 'incomplete-snapshot'
    | 'unmatched-operation'
    | 'missing-source'
    | 'incompatible-source'
    | 'missing-attempt-count'
    | 'missing-retry-entry'
    | 'unresolved-jitter'
    | 'missing-minimum'
    | 'different-error';
}

export interface RetryDelaySequenceDriftResult {
  readonly version: typeof RETRY_DELAY_SEQUENCE_DRIFT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'static_tool';
  readonly violations: readonly RetryDelayViolation[];
  readonly existingViolations: readonly RetryDelayViolation[];
  readonly unassessable: readonly RetryDelayUnassessable[];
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
function sourceValid(value: unknown): value is RetryDelaySequenceSource {
  if (!object(value)) return false;
  return (
    typeof value.repository === 'string' &&
    ID.test(value.repository) &&
    typeof value.revision === 'string' &&
    ID.test(value.revision) &&
    typeof value.path === 'string' &&
    value.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(value.path) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0
  );
}
function sameSource(
  a: RetryDelaySequenceSource | undefined,
  b: RetryDelaySequenceSource | undefined,
) {
  return !!a && !!b && a.repository === b.repository && a.path === b.path;
}
function compare<T>(a: T, b: T): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compare bounded, caller-normalized snapshots. Callers bind all records to reviewed inputs. */
export function compareRetryDelaySequenceDrift(
  input: RetryDelaySequenceDriftInput,
): RetryDelaySequenceDriftResult {
  if (!object(input) || !Array.isArray(input.matchedOperationIds) || !Array.isArray(input.minimums))
    return invalid();
  let retryCount = 0;
  const normalize = (value: unknown): Map<string, RetryDelayPolicy> => {
    if (
      !object(value) ||
      typeof value.repository !== 'string' ||
      !ID.test(value.repository) ||
      typeof value.revision !== 'string' ||
      !ID.test(value.revision) ||
      typeof value.complete !== 'boolean' ||
      !Array.isArray(value.policies) ||
      value.policies.length > LIMIT
    )
      return invalid();
    const result = new Map<string, RetryDelayPolicy>();
    for (const policy of value.policies) {
      if (
        !object(policy) ||
        typeof policy.operationId !== 'string' ||
        !ID.test(policy.operationId) ||
        result.has(policy.operationId) ||
        (policy.source !== undefined &&
          (!sourceValid(policy.source) ||
            policy.source.repository !== value.repository ||
            policy.source.revision !== value.revision)) ||
        (policy.retries !== undefined &&
          (!Array.isArray(policy.retries) || policy.retries.length > LIMIT))
      )
        return invalid();
      if (policy.retries)
        for (const retry of policy.retries) {
          if (
            !object(retry) ||
            typeof retry.error !== 'string' ||
            !ID.test(retry.error) ||
            (retry.delayMs !== undefined && !duration(retry.delayMs)) ||
            (retry.jitterResolved !== undefined && typeof retry.jitterResolved !== 'boolean')
          )
            return invalid();
        }
      retryCount += policy.retries?.length ?? 0;
      if (retryCount > LIMIT) return invalid();
      result.set(policy.operationId, policy as unknown as RetryDelayPolicy);
    }
    return result;
  };
  const before = normalize(input.before);
  const after = normalize(input.after);
  if (
    input.before.repository !== input.after.repository ||
    input.before.revision === input.after.revision ||
    input.matchedOperationIds.length > LIMIT ||
    input.minimums.length > LIMIT
  )
    return invalid();
  const matched = new Set<string>();
  for (const id of input.matchedOperationIds) {
    if (typeof id !== 'string' || !ID.test(id) || matched.has(id)) return invalid();
    matched.add(id);
  }
  const minimums = new Map<string, number>();
  for (const item of input.minimums) {
    if (
      !object(item) ||
      typeof item.operationId !== 'string' ||
      !ID.test(item.operationId) ||
      typeof item.error !== 'string' ||
      !ID.test(item.error) ||
      !duration(item.minDelayMs)
    )
      return invalid();
    const key = JSON.stringify([item.operationId, item.error]);
    if (minimums.has(key)) return invalid();
    minimums.set(key, item.minDelayMs);
  }

  const violations: RetryDelayViolation[] = [];
  const existingViolations: RetryDelayViolation[] = [];
  const unassessable: RetryDelayUnassessable[] = [];
  const uncertain = (
    operationId: string,
    reason: RetryDelayUnassessable['reason'],
    retryOrdinal?: number,
  ) =>
    unassessable.push({
      operationId,
      reason,
      ...(retryOrdinal === undefined ? {} : { retryOrdinal }),
    });
  for (const operationId of [...matched].sort()) {
    const a = before.get(operationId);
    const b = after.get(operationId);
    if (!input.before.complete || !input.after.complete) {
      uncertain(operationId, 'incomplete-snapshot');
      continue;
    }
    if (!a || !b) {
      uncertain(operationId, 'unmatched-operation');
      continue;
    }
    if (!a.source || !b.source) {
      uncertain(operationId, 'missing-source');
      continue;
    }
    if (!sameSource(a.source, b.source)) {
      uncertain(operationId, 'incompatible-source');
      continue;
    }
    if (
      !Number.isSafeInteger(a.totalAttempts) ||
      (a.totalAttempts as number) < 1 ||
      !Number.isSafeInteger(b.totalAttempts) ||
      (b.totalAttempts as number) < 1
    ) {
      uncertain(operationId, 'missing-attempt-count');
      continue;
    }
    const reachable = Math.min((a.totalAttempts as number) - 1, (b.totalAttempts as number) - 1);
    for (let ordinal = 1; ordinal <= reachable; ordinal++) {
      const oldRetry = a.retries?.[ordinal - 1];
      const newRetry = b.retries?.[ordinal - 1];
      if (!oldRetry || !newRetry) {
        uncertain(operationId, 'missing-retry-entry', ordinal);
        continue;
      }
      if (oldRetry.error !== newRetry.error) {
        uncertain(operationId, 'different-error', ordinal);
        continue;
      }
      const minDelayMs = minimums.get(JSON.stringify([operationId, newRetry.error]));
      if (minDelayMs === undefined) {
        uncertain(operationId, 'missing-minimum', ordinal);
        continue;
      }
      if (
        oldRetry.jitterResolved === false ||
        newRetry.jitterResolved === false ||
        oldRetry.delayMs === undefined ||
        newRetry.delayMs === undefined
      ) {
        uncertain(operationId, 'unresolved-jitter', ordinal);
        continue;
      }
      const record: RetryDelayViolation = {
        operationId,
        error: newRetry.error,
        retryOrdinal: ordinal,
        beforeDelayMs: oldRetry.delayMs,
        afterDelayMs: newRetry.delayMs,
        minDelayMs,
        ...(b.source
          ? {
              source: {
                repository: b.source.repository,
                revision: b.source.revision,
                path: b.source.path,
                line: b.source.line,
              },
            }
          : {}),
      };
      if (oldRetry.delayMs >= minDelayMs && newRetry.delayMs < minDelayMs) violations.push(record);
      else if (oldRetry.delayMs < minDelayMs) existingViolations.push(record);
    }
  }
  violations.sort(
    (x, y) => compare(x.operationId, y.operationId) || x.retryOrdinal - y.retryOrdinal,
  );
  existingViolations.sort(
    (x, y) => compare(x.operationId, y.operationId) || x.retryOrdinal - y.retryOrdinal,
  );
  unassessable.sort(
    (x, y) =>
      compare(x.operationId, y.operationId) ||
      (x.retryOrdinal ?? 0) - (y.retryOrdinal ?? 0) ||
      compare(x.reason, y.reason),
  );
  return {
    version: RETRY_DELAY_SEQUENCE_DRIFT_VERSION,
    status:
      input.before.complete && input.after.complete && unassessable.length === 0
        ? 'complete'
        : 'inconclusive',
    evidenceLevel: 'static_tool',
    violations,
    existingViolations,
    unassessable,
  };
}
