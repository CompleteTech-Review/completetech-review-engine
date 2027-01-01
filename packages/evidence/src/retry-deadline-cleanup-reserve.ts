/** Offline check for post-attempt cleanup reserve inside a retry schedule's overall deadline. */
import {
  assessRetryTimeEnvelopes,
  type RetryTimeEnvelopeCheck,
  type RetryTimeEnvelopePolicy,
  type RetryTimeSource,
} from './retry-time-envelope.js';

export const RETRY_DEADLINE_CLEANUP_RESERVE_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetryDeadlineCleanupReservePolicy extends RetryTimeEnvelopePolicy {
  /** Explicitly declared allowance in milliseconds for mandatory cleanup run once after the final attempt. */
  readonly cleanupReserveMs?: number;
  /** Optional source reference identifying where the cleanup reserve is declared. */
  readonly cleanupSource?: RetryTimeSource;
}

export type RetryDeadlineCleanupReserveStatus =
  'fits-with-reserve' | 'reserve-shortfall' | 'exceeds-deadline' | 'unknown';

export type RetryDeadlineCleanupReserveReason =
  NonNullable<RetryTimeEnvelopeCheck['reason']> | 'missing-cleanup-reserve';

export interface RetryDeadlineCleanupReserveCheck {
  readonly status: RetryDeadlineCleanupReserveStatus;
  readonly source?: RetryTimeSource;
  readonly cleanupSource?: RetryTimeSource;
  readonly worstCaseMs?: number;
  readonly deadlineMs?: number;
  /** Remaining deadline time after the worst-case retry schedule, before cleanup. */
  readonly headroomMs?: number;
  /** Excess of the raw retry schedule over the deadline before cleanup. */
  readonly excessMs?: number;
  /** Caller-declared mandatory post-attempt cleanup allowance in milliseconds. */
  readonly cleanupReserveMs?: number;
  /** Worst-case retry schedule plus one post-attempt cleanup allowance in milliseconds. */
  readonly totalWithReserveMs?: number;
  /** Additional milliseconds required beyond deadlineMs to fit both schedule and cleanup reserve. */
  readonly shortfallMs?: number;
  readonly reason?: RetryDeadlineCleanupReserveReason;
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_DEADLINE_CLEANUP_RESERVE_VERSION;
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

function copySource(source: RetryTimeSource): RetryTimeSource {
  return {
    repository: source.repository,
    revision: source.revision,
    path: source.path,
    line: source.line,
  };
}

/**
 * Compares caller-normalized retry schedules against an explicitly declared post-attempt
 * cleanup reserve inside the same overall deadline. Reuses assessRetryTimeEnvelopes for
 * worst-case schedule arithmetic and never infers a reserve or runs timers.
 */
export function assessRetryDeadlineCleanupReserves(
  policies: readonly RetryDeadlineCleanupReservePolicy[],
): {
  readonly validatorVersion: typeof RETRY_DEADLINE_CLEANUP_RESERVE_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly checks: readonly RetryDeadlineCleanupReserveCheck[];
} {
  if (!Array.isArray(policies) || policies.length > LIMIT)
    throw new Error('invalid normalized input');

  const checks: RetryDeadlineCleanupReserveCheck[] = [];
  for (const policy of policies) {
    if (!policy || typeof policy !== 'object' || Array.isArray(policy))
      throw new Error('invalid normalized input');
    if (policy.cleanupSource !== undefined && !validSource(policy.cleanupSource))
      throw new Error('invalid normalized input');

    const envelope = assessRetryTimeEnvelopes([
      {
        ...(policy.source !== undefined ? { source: policy.source } : {}),
        ...(policy.totalAttempts !== undefined ? { totalAttempts: policy.totalAttempts } : {}),
        ...(policy.perAttemptMs !== undefined ? { perAttemptMs: policy.perAttemptMs } : {}),
        ...(policy.retryDelayBoundsMs !== undefined
          ? { retryDelayBoundsMs: policy.retryDelayBoundsMs }
          : {}),
        ...(policy.deadlineMs !== undefined ? { deadlineMs: policy.deadlineMs } : {}),
      },
    ]).checks[0]!;

    const resultBase = {
      ...(envelope.source ? { source: copySource(envelope.source) } : {}),
      ...(policy.cleanupSource ? { cleanupSource: copySource(policy.cleanupSource) } : {}),
      evidenceLevel: 'static_tool' as const,
      validatorVersion:
        RETRY_DEADLINE_CLEANUP_RESERVE_VERSION as typeof RETRY_DEADLINE_CLEANUP_RESERVE_VERSION,
    };

    if (envelope.status === 'unknown') {
      checks.push({
        ...resultBase,
        status: 'unknown',
        reason: envelope.reason ?? 'missing-evidence',
      });
      continue;
    }

    if (!duration(policy.cleanupReserveMs)) {
      checks.push({
        ...resultBase,
        status: 'unknown',
        reason: 'missing-cleanup-reserve',
        ...(envelope.worstCaseMs !== undefined ? { worstCaseMs: envelope.worstCaseMs } : {}),
        ...(envelope.deadlineMs !== undefined ? { deadlineMs: envelope.deadlineMs } : {}),
      });
      continue;
    }

    const worstCaseMs = envelope.worstCaseMs!;
    const deadlineMs = envelope.deadlineMs!;
    const excessMs = envelope.excessMs ?? 0;
    const cleanupReserveMs = policy.cleanupReserveMs;
    const totalWithReserveMs = worstCaseMs + cleanupReserveMs;
    if (!Number.isSafeInteger(totalWithReserveMs)) {
      checks.push({
        ...resultBase,
        status: 'unknown',
        reason: 'unsafe-arithmetic',
        worstCaseMs,
        deadlineMs,
        cleanupReserveMs,
      });
      continue;
    }

    if (envelope.status === 'exceeds') {
      checks.push({
        ...resultBase,
        status: 'exceeds-deadline',
        worstCaseMs,
        deadlineMs,
        headroomMs: 0,
        excessMs,
        cleanupReserveMs,
        totalWithReserveMs,
        shortfallMs: totalWithReserveMs - deadlineMs,
      });
      continue;
    }

    const headroomMs = deadlineMs - worstCaseMs;
    if (cleanupReserveMs > headroomMs) {
      checks.push({
        ...resultBase,
        status: 'reserve-shortfall',
        worstCaseMs,
        deadlineMs,
        headroomMs,
        excessMs: 0,
        cleanupReserveMs,
        totalWithReserveMs,
        shortfallMs: cleanupReserveMs - headroomMs,
      });
      continue;
    }

    checks.push({
      ...resultBase,
      status: 'fits-with-reserve',
      worstCaseMs,
      deadlineMs,
      headroomMs,
      excessMs: 0,
      cleanupReserveMs,
      totalWithReserveMs,
      shortfallMs: 0,
    });
  }

  return {
    validatorVersion: RETRY_DEADLINE_CLEANUP_RESERVE_VERSION,
    evidenceLevel: 'static_tool',
    checks,
  };
}
