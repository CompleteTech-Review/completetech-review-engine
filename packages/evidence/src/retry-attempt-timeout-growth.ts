/** Offline comparison of caller-normalized per-attempt retry timeouts. */
import { assessRetryTimeEnvelopes, type RetryTimeEnvelopeCheck } from './retry-time-envelope.js';

export const RETRY_ATTEMPT_TIMEOUT_GROWTH_VERSION = '1.0.0';
const LIMIT = 1_000;
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const REPOSITORY = /^[A-Za-z0-9_.-]{1,128}(?:\/[A-Za-z0-9_.-]{1,128})?$/;

export interface RetryAttemptTimeoutSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryAttemptTimeoutPolicy {
  readonly policyId: string;
  readonly operationId: string;
  readonly source: RetryAttemptTimeoutSource;
  /** Omitted means unknown; null explicitly means no per-attempt timeout. */
  readonly perAttemptTimeout?: { readonly value: number; readonly unit: 'ms' | 's' } | null;
  readonly totalAttempts?: number;
  readonly retryDelayBoundsMs?: readonly { readonly max?: number }[];
  readonly deadlineMs?: number;
}

export interface RetryAttemptTimeoutSnapshot {
  readonly repository: string;
  readonly revision: string;
  readonly complete: boolean;
  readonly policies: readonly RetryAttemptTimeoutPolicy[];
}

export interface RetryAttemptTimeoutGrowthInput {
  readonly before: RetryAttemptTimeoutSnapshot;
  readonly after: RetryAttemptTimeoutSnapshot;
}

export interface RetryAttemptTimeoutGrowth {
  readonly status: 'increased' | 'unbounded' | 'inconclusive';
  readonly policyId: string;
  readonly operationId: string;
  readonly source: RetryAttemptTimeoutSource;
  readonly beforeTimeoutMs?: number | null;
  readonly afterTimeoutMs?: number | null;
  readonly deadlineCheck?: RetryTimeEnvelopeCheck;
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

function timeoutMs(
  value: RetryAttemptTimeoutPolicy['perAttemptTimeout'],
): number | null | undefined {
  if (value === undefined || value === null) return value;
  const multiplier = value.unit === 's' ? 1_000 : 1;
  const result = value.value * multiplier;
  return Number.isSafeInteger(result) ? result : undefined;
}

function normalize(snapshot: unknown): Map<string, RetryAttemptTimeoutPolicy> {
  if (
    !object(snapshot) ||
    typeof snapshot.repository !== 'string' ||
    !REPOSITORY.test(snapshot.repository) ||
    typeof snapshot.revision !== 'string' ||
    !ID.test(snapshot.revision) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.policies) ||
    snapshot.policies.length > LIMIT
  )
    return invalid();
  const result = new Map<string, RetryAttemptTimeoutPolicy>();
  for (const policy of snapshot.policies) {
    if (
      !object(policy) ||
      typeof policy.policyId !== 'string' ||
      !ID.test(policy.policyId) ||
      typeof policy.operationId !== 'string' ||
      !ID.test(policy.operationId)
    )
      return invalid();
    const source = policy.source;
    if (
      !object(source) ||
      source.repository !== snapshot.repository ||
      source.revision !== snapshot.revision ||
      typeof source.path !== 'string' ||
      source.path.length < 1 ||
      source.path.length > 512 ||
      !/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) ||
      !Number.isSafeInteger(source.line) ||
      (source.line as number) < 1
    )
      return invalid();
    const timeout = policy.perAttemptTimeout;
    if (
      timeout !== undefined &&
      timeout !== null &&
      (!object(timeout) ||
        !duration(timeout.value) ||
        (timeout.unit !== 'ms' && timeout.unit !== 's'))
    )
      return invalid();
    if (
      policy.totalAttempts !== undefined &&
      (!Number.isSafeInteger(policy.totalAttempts) || (policy.totalAttempts as number) < 1)
    )
      return invalid();
    if (policy.deadlineMs !== undefined && !duration(policy.deadlineMs)) return invalid();
    if (
      policy.retryDelayBoundsMs !== undefined &&
      (!Array.isArray(policy.retryDelayBoundsMs) ||
        policy.retryDelayBoundsMs.length > LIMIT ||
        policy.retryDelayBoundsMs.some((delay) => !object(delay) || !duration(delay.max)))
    )
      return invalid();
    const key = JSON.stringify([policy.policyId, policy.operationId]);
    if (result.has(key)) return invalid();
    result.set(key, policy as unknown as RetryAttemptTimeoutPolicy);
  }
  return result;
}

/** Compare explicit policy/operation identities; never infer timeout defaults. */
export function compareRetryAttemptTimeoutGrowth(input: RetryAttemptTimeoutGrowthInput): {
  readonly version: typeof RETRY_ATTEMPT_TIMEOUT_GROWTH_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly RetryAttemptTimeoutGrowth[];
} {
  if (
    !object(input) ||
    !object(input.before) ||
    !object(input.after) ||
    input.before.repository !== input.after.repository ||
    input.before.revision === input.after.revision
  )
    return invalid();
  const before = normalize(input.before);
  const after = normalize(input.after);
  const diagnostics: RetryAttemptTimeoutGrowth[] = [];
  for (const [key, current] of after) {
    const previous = before.get(key);
    const currentMs = timeoutMs(current.perAttemptTimeout);
    const previousMs = previous ? timeoutMs(previous.perAttemptTimeout) : undefined;
    const base = {
      policyId: current.policyId,
      operationId: current.operationId,
      source: { ...current.source },
      ...(previous && previousMs !== undefined ? { beforeTimeoutMs: previousMs } : {}),
      ...(currentMs !== undefined ? { afterTimeoutMs: currentMs } : {}),
    };
    if (
      !input.before.complete ||
      !input.after.complete ||
      !previous ||
      previousMs === undefined ||
      currentMs === undefined
    ) {
      diagnostics.push({ ...base, status: 'inconclusive' });
      continue;
    }
    if (previousMs !== null && currentMs === null) {
      diagnostics.push({ ...base, status: 'unbounded' });
      continue;
    }
    if (previousMs !== null && currentMs !== null && currentMs > previousMs) {
      let deadlineCheck: RetryTimeEnvelopeCheck | undefined;
      if (
        input.before.complete &&
        input.after.complete &&
        ID.test(current.source.repository) &&
        previous.source.path === current.source.path &&
        current.totalAttempts !== undefined &&
        current.retryDelayBoundsMs !== undefined &&
        current.deadlineMs !== undefined
      ) {
        deadlineCheck = assessRetryTimeEnvelopes([
          {
            source: current.source,
            totalAttempts: current.totalAttempts,
            perAttemptMs: currentMs,
            retryDelayBoundsMs: current.retryDelayBoundsMs,
            deadlineMs: current.deadlineMs,
          },
        ]).checks[0];
      }
      diagnostics.push({
        ...base,
        status: 'increased',
        ...(deadlineCheck ? { deadlineCheck } : {}),
      });
    }
  }
  diagnostics.sort(
    (a, b) => a.policyId.localeCompare(b.policyId) || a.operationId.localeCompare(b.operationId),
  );
  return {
    version: RETRY_ATTEMPT_TIMEOUT_GROWTH_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
