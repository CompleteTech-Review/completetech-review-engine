/** Offline check comparing per-attempt usable retry execution windows after mandatory cleanup. */
import type { RetryTimeSource } from './retry-time-envelope.js';

export const RETRY_PER_ATTEMPT_MINIMUM_RUNTIME_VERSION = '1.0.0';

const LIMIT = 1_000;
const ID_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const PATH_PATTERN = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/;

export type RetryMinimumRuntimeSource = RetryTimeSource;

export interface RetryScheduledAttemptInput {
  /** 1-based attempt ordinal (1 = initial attempt, 2+ = retries). */
  readonly attemptNumber: number;
  /** Explicit normalized start offset from operation start, in milliseconds. Omitted means unknown. */
  readonly startOffsetMs?: number;
  /**
   * Explicit per-attempt timeout in milliseconds.
   * Omitted (`undefined`) means unknown; `null` explicitly means no per-attempt timeout.
   */
  readonly attemptTimeoutMs?: number | null;
  /** Optional per-attempt source coordinate; falls back to the schedule source when omitted. */
  readonly source?: RetryMinimumRuntimeSource;
}

export interface RetryPerAttemptRuntimeSchedule {
  readonly operationId: string;
  readonly source?: RetryMinimumRuntimeSource;
  /** Absolute operation deadline measured from operation start, in milliseconds. */
  readonly deadlineMs?: number;
  /** Minimum useful execution duration required for an attempt, in milliseconds. */
  readonly minimumUsefulExecutionMs?: number;
  /** Caller-declared mandatory cleanup duration reserved from each attempt window, in milliseconds. */
  readonly mandatoryCleanupMs?: number;
  /** Explicit normalized scheduled attempts to evaluate. */
  readonly attempts?: readonly RetryScheduledAttemptInput[];
}

export type RetryMinimumRuntimeLimitingBound =
  'attempt-timeout' | 'deadline' | 'attempt-timeout-and-deadline';

export type RetryMinimumRuntimeAttemptStatus =
  'fits' | 'exact-fit' | 'insufficient' | 'expired-before-start' | 'unknown';

export type RetryMinimumRuntimeReason =
  'missing-evidence' | 'mismatched-identity' | 'unsafe-arithmetic';

export interface RetryPerAttemptRuntimeAssessment {
  readonly attemptNumber: number;
  readonly status: RetryMinimumRuntimeAttemptStatus;
  readonly startsBeforeExpiry?: boolean;
  readonly startOffsetMs?: number;
  readonly attemptTimeoutMs?: number | null;
  readonly deadlineMs?: number;
  readonly remainingDeadlineMs?: number;
  readonly effectiveWindowMs?: number;
  readonly mandatoryCleanupMs?: number;
  readonly usableExecutionMs?: number;
  readonly minimumUsefulExecutionMs?: number;
  readonly requiredWindowMs?: number;
  readonly limitingBound?: RetryMinimumRuntimeLimitingBound;
  readonly shortfallMs?: number;
  readonly marginMs?: number;
  readonly reason?: RetryMinimumRuntimeReason;
  readonly source?: RetryMinimumRuntimeSource;
}

export type RetryMinimumRuntimeScheduleStatus = 'fits' | 'insufficient' | 'unknown';

export interface RetryPerAttemptRuntimeScheduleCheck {
  readonly operationId: string;
  readonly status: RetryMinimumRuntimeScheduleStatus;
  readonly source?: RetryMinimumRuntimeSource;
  readonly deadlineMs?: number;
  readonly minimumUsefulExecutionMs?: number;
  readonly mandatoryCleanupMs?: number;
  readonly attempts: readonly RetryPerAttemptRuntimeAssessment[];
  /** Scheduled attempts that start before expiry yet cannot fit minimum useful execution plus cleanup. */
  readonly insufficientAttempts: readonly RetryPerAttemptRuntimeAssessment[];
  readonly unknownAttemptNumbers: readonly number[];
  readonly reason?: RetryMinimumRuntimeReason;
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_PER_ATTEMPT_MINIMUM_RUNTIME_VERSION;
}

export interface RetryPerAttemptMinimumRuntimeResult {
  readonly validatorVersion: typeof RETRY_PER_ATTEMPT_MINIMUM_RUNTIME_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly checks: readonly RetryPerAttemptRuntimeScheduleCheck[];
}

export interface RetryPerAttemptRuntimeSnapshot {
  readonly repository: string;
  readonly revision: string;
  readonly complete: boolean;
  readonly schedules: readonly RetryPerAttemptRuntimeSchedule[];
}

export interface RetryPerAttemptMinimumRuntimeComparisonInput {
  readonly before: RetryPerAttemptRuntimeSnapshot;
  readonly after: RetryPerAttemptRuntimeSnapshot;
}

export type RetryMinimumRuntimeUnassessableReason =
  RetryMinimumRuntimeReason | 'incomplete-snapshot' | 'unmatched-operation' | 'incompatible-source';

export interface NewlyInsufficientAttempt {
  readonly operationId: string;
  readonly attemptNumber: number;
  readonly beforeStatus: 'absent' | 'fits' | 'exact-fit' | 'expired-before-start';
  readonly before?: RetryPerAttemptRuntimeAssessment;
  readonly after: RetryPerAttemptRuntimeAssessment;
}

export interface ExistingInsufficientAttempt {
  readonly operationId: string;
  readonly attemptNumber: number;
  readonly before: RetryPerAttemptRuntimeAssessment;
  readonly after: RetryPerAttemptRuntimeAssessment;
}

export interface UnassessableMinimumRuntimeEntry {
  readonly operationId: string;
  readonly attemptNumber?: number;
  readonly reason: RetryMinimumRuntimeUnassessableReason;
}

export interface RetryPerAttemptMinimumRuntimeComparisonResult {
  readonly validatorVersion: typeof RETRY_PER_ATTEMPT_MINIMUM_RUNTIME_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'static_tool';
  readonly before: readonly RetryPerAttemptRuntimeScheduleCheck[];
  readonly after: readonly RetryPerAttemptRuntimeScheduleCheck[];
  readonly newlyInsufficient: readonly NewlyInsufficientAttempt[];
  readonly existingInsufficient: readonly ExistingInsufficientAttempt[];
  readonly unassessable: readonly UnassessableMinimumRuntimeEntry[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function isDuration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isValidSource(value: unknown): value is RetryMinimumRuntimeSource {
  if (!isObject(value)) return false;
  return (
    isIdentifier(value.repository) &&
    isIdentifier(value.revision) &&
    typeof value.path === 'string' &&
    value.path.length >= 1 &&
    value.path.length <= 512 &&
    PATH_PATTERN.test(value.path) &&
    isPositiveInteger(value.line)
  );
}

function copySource(source: RetryMinimumRuntimeSource): RetryMinimumRuntimeSource {
  return {
    repository: source.repository,
    revision: source.revision,
    path: source.path,
    line: source.line,
  };
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateSchedule(
  raw: unknown,
  snapshotIdentity?: { readonly repository: string; readonly revision: string },
): RetryPerAttemptRuntimeSchedule {
  if (!isObject(raw) || !isIdentifier(raw.operationId)) invalid();
  if (raw.source !== undefined) {
    if (!isValidSource(raw.source)) invalid();
    if (
      snapshotIdentity &&
      (raw.source.repository !== snapshotIdentity.repository ||
        raw.source.revision !== snapshotIdentity.revision)
    ) {
      invalid();
    }
  }
  if (raw.deadlineMs !== undefined && !isDuration(raw.deadlineMs)) invalid();
  if (raw.minimumUsefulExecutionMs !== undefined && !isDuration(raw.minimumUsefulExecutionMs)) {
    invalid();
  }
  if (raw.mandatoryCleanupMs !== undefined && !isDuration(raw.mandatoryCleanupMs)) invalid();

  if (raw.attempts !== undefined) {
    if (!Array.isArray(raw.attempts) || raw.attempts.length > LIMIT) invalid();
    const seenAttempts = new Set<number>();
    for (let i = 0; i < raw.attempts.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(raw.attempts, i)) invalid();
      const attempt = raw.attempts[i];
      if (!isObject(attempt) || !isPositiveInteger(attempt.attemptNumber)) invalid();
      if (seenAttempts.has(attempt.attemptNumber)) invalid();
      seenAttempts.add(attempt.attemptNumber);
      if (attempt.startOffsetMs !== undefined && !isDuration(attempt.startOffsetMs)) invalid();
      if (
        attempt.attemptTimeoutMs !== undefined &&
        attempt.attemptTimeoutMs !== null &&
        !isDuration(attempt.attemptTimeoutMs)
      ) {
        invalid();
      }
      if (attempt.source !== undefined) {
        if (!isValidSource(attempt.source)) invalid();
        if (
          snapshotIdentity &&
          (attempt.source.repository !== snapshotIdentity.repository ||
            attempt.source.revision !== snapshotIdentity.revision)
        ) {
          invalid();
        }
      }
    }
  }

  return raw as unknown as RetryPerAttemptRuntimeSchedule;
}

function validateScheduleList(
  schedules: unknown,
  snapshotIdentity?: { readonly repository: string; readonly revision: string },
): Map<string, RetryPerAttemptRuntimeSchedule> {
  if (!Array.isArray(schedules) || schedules.length > LIMIT) invalid();
  const normalized = new Map<string, RetryPerAttemptRuntimeSchedule>();
  for (let i = 0; i < schedules.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(schedules, i)) invalid();
    const schedule = validateSchedule(schedules[i], snapshotIdentity);
    if (normalized.has(schedule.operationId)) invalid();
    normalized.set(schedule.operationId, schedule);
  }
  return normalized;
}

function assessSchedule(
  schedule: RetryPerAttemptRuntimeSchedule,
): RetryPerAttemptRuntimeScheduleCheck {
  const scheduleSource = schedule.source ? copySource(schedule.source) : undefined;
  const base = {
    operationId: schedule.operationId,
    ...(scheduleSource ? { source: scheduleSource } : {}),
    ...(schedule.deadlineMs !== undefined ? { deadlineMs: schedule.deadlineMs } : {}),
    ...(schedule.minimumUsefulExecutionMs !== undefined
      ? { minimumUsefulExecutionMs: schedule.minimumUsefulExecutionMs }
      : {}),
    ...(schedule.mandatoryCleanupMs !== undefined
      ? { mandatoryCleanupMs: schedule.mandatoryCleanupMs }
      : {}),
    evidenceLevel: 'static_tool' as const,
    validatorVersion:
      RETRY_PER_ATTEMPT_MINIMUM_RUNTIME_VERSION as typeof RETRY_PER_ATTEMPT_MINIMUM_RUNTIME_VERSION,
  };

  if (schedule.attempts === undefined) {
    return {
      ...base,
      status: 'unknown',
      attempts: [],
      insufficientAttempts: [],
      unknownAttemptNumbers: [],
      reason: 'missing-evidence',
    };
  }

  const sortedAttempts = [...schedule.attempts].sort((a, b) => a.attemptNumber - b.attemptNumber);

  const hasScheduleTimings =
    schedule.deadlineMs !== undefined &&
    schedule.minimumUsefulExecutionMs !== undefined &&
    schedule.mandatoryCleanupMs !== undefined;

  if (!hasScheduleTimings) {
    const unknownAttempts: RetryPerAttemptRuntimeAssessment[] = sortedAttempts.map((attempt) => {
      const resolvedSource = attempt.source ?? scheduleSource;
      return {
        attemptNumber: attempt.attemptNumber,
        status: 'unknown',
        reason: 'missing-evidence',
        ...(resolvedSource ? { source: copySource(resolvedSource) } : {}),
      };
    });
    return {
      ...base,
      status: 'unknown',
      attempts: unknownAttempts,
      insufficientAttempts: [],
      unknownAttemptNumbers: unknownAttempts.map((attempt) => attempt.attemptNumber),
      reason: 'missing-evidence',
    };
  }

  const requiredWindowMs = schedule.minimumUsefulExecutionMs + schedule.mandatoryCleanupMs;
  if (!Number.isSafeInteger(requiredWindowMs)) {
    const overflowAttempts: RetryPerAttemptRuntimeAssessment[] = sortedAttempts.map((attempt) => {
      const resolvedSource = attempt.source ?? scheduleSource;
      return {
        attemptNumber: attempt.attemptNumber,
        status: 'unknown',
        reason: 'unsafe-arithmetic',
        ...(resolvedSource ? { source: copySource(resolvedSource) } : {}),
      };
    });
    return {
      ...base,
      status: 'unknown',
      attempts: overflowAttempts,
      insufficientAttempts: [],
      unknownAttemptNumbers: overflowAttempts.map((attempt) => attempt.attemptNumber),
      reason: 'unsafe-arithmetic',
    };
  }

  if (sortedAttempts.length === 0) {
    if (!scheduleSource) {
      return {
        ...base,
        status: 'unknown',
        attempts: [],
        insufficientAttempts: [],
        unknownAttemptNumbers: [],
        reason: 'missing-evidence',
      };
    }
    return {
      ...base,
      status: 'fits',
      attempts: [],
      insufficientAttempts: [],
      unknownAttemptNumbers: [],
    };
  }

  const assessedAttempts: RetryPerAttemptRuntimeAssessment[] = [];

  for (const attempt of sortedAttempts) {
    if (
      scheduleSource &&
      attempt.source &&
      (attempt.source.repository !== scheduleSource.repository ||
        attempt.source.revision !== scheduleSource.revision)
    ) {
      assessedAttempts.push({
        attemptNumber: attempt.attemptNumber,
        status: 'unknown',
        reason: 'mismatched-identity',
        source: copySource(attempt.source),
      });
      continue;
    }

    const resolvedSource = attempt.source ? copySource(attempt.source) : scheduleSource;

    if (
      !resolvedSource ||
      attempt.startOffsetMs === undefined ||
      attempt.attemptTimeoutMs === undefined
    ) {
      assessedAttempts.push({
        attemptNumber: attempt.attemptNumber,
        status: 'unknown',
        reason: 'missing-evidence',
        ...(resolvedSource ? { source: copySource(resolvedSource) } : {}),
      });
      continue;
    }

    const startsBeforeExpiry = attempt.startOffsetMs < schedule.deadlineMs;
    if (!startsBeforeExpiry) {
      assessedAttempts.push({
        attemptNumber: attempt.attemptNumber,
        status: 'expired-before-start',
        startsBeforeExpiry: false,
        startOffsetMs: attempt.startOffsetMs,
        attemptTimeoutMs: attempt.attemptTimeoutMs,
        deadlineMs: schedule.deadlineMs,
        remainingDeadlineMs: 0,
        mandatoryCleanupMs: schedule.mandatoryCleanupMs,
        minimumUsefulExecutionMs: schedule.minimumUsefulExecutionMs,
        requiredWindowMs,
        source: copySource(resolvedSource),
      });
      continue;
    }

    const remainingDeadlineMs = schedule.deadlineMs - attempt.startOffsetMs;
    let effectiveWindowMs: number;
    let limitingBound: RetryMinimumRuntimeLimitingBound;
    if (attempt.attemptTimeoutMs === null) {
      effectiveWindowMs = remainingDeadlineMs;
      limitingBound = 'deadline';
    } else if (attempt.attemptTimeoutMs < remainingDeadlineMs) {
      effectiveWindowMs = attempt.attemptTimeoutMs;
      limitingBound = 'attempt-timeout';
    } else if (remainingDeadlineMs < attempt.attemptTimeoutMs) {
      effectiveWindowMs = remainingDeadlineMs;
      limitingBound = 'deadline';
    } else {
      effectiveWindowMs = remainingDeadlineMs;
      limitingBound = 'attempt-timeout-and-deadline';
    }

    const usableExecutionMs = Math.max(0, effectiveWindowMs - schedule.mandatoryCleanupMs);
    if (effectiveWindowMs < requiredWindowMs) {
      assessedAttempts.push({
        attemptNumber: attempt.attemptNumber,
        status: 'insufficient',
        startsBeforeExpiry: true,
        startOffsetMs: attempt.startOffsetMs,
        attemptTimeoutMs: attempt.attemptTimeoutMs,
        deadlineMs: schedule.deadlineMs,
        remainingDeadlineMs,
        effectiveWindowMs,
        mandatoryCleanupMs: schedule.mandatoryCleanupMs,
        usableExecutionMs,
        minimumUsefulExecutionMs: schedule.minimumUsefulExecutionMs,
        requiredWindowMs,
        limitingBound,
        shortfallMs: requiredWindowMs - effectiveWindowMs,
        marginMs: 0,
        source: copySource(resolvedSource),
      });
    } else if (effectiveWindowMs === requiredWindowMs) {
      assessedAttempts.push({
        attemptNumber: attempt.attemptNumber,
        status: 'exact-fit',
        startsBeforeExpiry: true,
        startOffsetMs: attempt.startOffsetMs,
        attemptTimeoutMs: attempt.attemptTimeoutMs,
        deadlineMs: schedule.deadlineMs,
        remainingDeadlineMs,
        effectiveWindowMs,
        mandatoryCleanupMs: schedule.mandatoryCleanupMs,
        usableExecutionMs,
        minimumUsefulExecutionMs: schedule.minimumUsefulExecutionMs,
        requiredWindowMs,
        limitingBound,
        shortfallMs: 0,
        marginMs: 0,
        source: copySource(resolvedSource),
      });
    } else {
      assessedAttempts.push({
        attemptNumber: attempt.attemptNumber,
        status: 'fits',
        startsBeforeExpiry: true,
        startOffsetMs: attempt.startOffsetMs,
        attemptTimeoutMs: attempt.attemptTimeoutMs,
        deadlineMs: schedule.deadlineMs,
        remainingDeadlineMs,
        effectiveWindowMs,
        mandatoryCleanupMs: schedule.mandatoryCleanupMs,
        usableExecutionMs,
        minimumUsefulExecutionMs: schedule.minimumUsefulExecutionMs,
        requiredWindowMs,
        limitingBound,
        shortfallMs: 0,
        marginMs: effectiveWindowMs - requiredWindowMs,
        source: copySource(resolvedSource),
      });
    }
  }

  const insufficientAttempts = assessedAttempts.filter(
    (attempt) => attempt.status === 'insufficient',
  );
  const unknownAttempts = assessedAttempts.filter((attempt) => attempt.status === 'unknown');
  const unknownAttemptNumbers = unknownAttempts.map((attempt) => attempt.attemptNumber);

  if (insufficientAttempts.length > 0) {
    return {
      ...base,
      status: 'insufficient',
      attempts: assessedAttempts,
      insufficientAttempts,
      unknownAttemptNumbers,
    };
  }

  if (unknownAttempts.length > 0) {
    return {
      ...base,
      status: 'unknown',
      attempts: assessedAttempts,
      insufficientAttempts,
      unknownAttemptNumbers,
      reason: unknownAttempts[0]!.reason ?? 'missing-evidence',
    };
  }

  return {
    ...base,
    status: 'fits',
    attempts: assessedAttempts,
    insufficientAttempts,
    unknownAttemptNumbers,
  };
}

/**
 * Assesses the usable execution window remaining for each normalized retry attempt
 * after reserving caller-declared mandatory cleanup time.
 *
 * The caller must bind normalized schedules, durations and source identities to the
 * reviewed snapshot. All durations use non-negative safe integer milliseconds.
 */
export function assessRetryPerAttemptMinimumRuntime(
  schedules: readonly RetryPerAttemptRuntimeSchedule[],
): RetryPerAttemptMinimumRuntimeResult {
  const normalized = validateScheduleList(schedules);
  const checks = [...normalized.keys()]
    .sort(compareStrings)
    .map((operationId) => assessSchedule(normalized.get(operationId)!));

  return {
    validatorVersion: RETRY_PER_ATTEMPT_MINIMUM_RUNTIME_VERSION,
    evidenceLevel: 'static_tool',
    checks,
  };
}

function validateSnapshot(raw: unknown): {
  readonly repository: string;
  readonly revision: string;
  readonly complete: boolean;
  readonly schedules: Map<string, RetryPerAttemptRuntimeSchedule>;
} {
  if (
    !isObject(raw) ||
    !isIdentifier(raw.repository) ||
    !isIdentifier(raw.revision) ||
    typeof raw.complete !== 'boolean'
  ) {
    invalid();
  }
  const schedules = validateScheduleList(raw.schedules, {
    repository: raw.repository,
    revision: raw.revision,
  });
  return {
    repository: raw.repository,
    revision: raw.revision,
    complete: raw.complete,
    schedules,
  };
}

/**
 * Compares per-attempt usable execution windows across two revisions of one repository
 * and reports newly scheduled or newly degraded attempts that start before expiry yet
 * cannot fit minimum useful execution plus mandatory cleanup.
 */
export function compareRetryPerAttemptMinimumRuntime(
  input: RetryPerAttemptMinimumRuntimeComparisonInput,
): RetryPerAttemptMinimumRuntimeComparisonResult {
  if (!isObject(input)) invalid();
  const beforeSnapshot = validateSnapshot(input.before);
  const afterSnapshot = validateSnapshot(input.after);
  if (
    beforeSnapshot.repository !== afterSnapshot.repository ||
    beforeSnapshot.revision === afterSnapshot.revision
  ) {
    invalid();
  }

  const beforeChecks = [...beforeSnapshot.schedules.keys()]
    .sort(compareStrings)
    .map((operationId) => assessSchedule(beforeSnapshot.schedules.get(operationId)!));
  const afterChecks = [...afterSnapshot.schedules.keys()]
    .sort(compareStrings)
    .map((operationId) => assessSchedule(afterSnapshot.schedules.get(operationId)!));

  const beforeCheckMap = new Map(beforeChecks.map((check) => [check.operationId, check]));
  const afterCheckMap = new Map(afterChecks.map((check) => [check.operationId, check]));

  const newlyInsufficient: NewlyInsufficientAttempt[] = [];
  const existingInsufficient: ExistingInsufficientAttempt[] = [];
  const unassessable: UnassessableMinimumRuntimeEntry[] = [];

  const allOperationIds = [...new Set([...beforeCheckMap.keys(), ...afterCheckMap.keys()])].sort(
    compareStrings,
  );

  for (const operationId of allOperationIds) {
    if (!beforeSnapshot.complete || !afterSnapshot.complete) {
      unassessable.push({ operationId, reason: 'incomplete-snapshot' });
      continue;
    }

    const beforeSchedule = beforeSnapshot.schedules.get(operationId);
    const afterSchedule = afterSnapshot.schedules.get(operationId);
    const beforeCheck = beforeCheckMap.get(operationId);
    const afterCheck = afterCheckMap.get(operationId);

    if (!beforeSchedule || !afterSchedule || !beforeCheck || !afterCheck) {
      unassessable.push({ operationId, reason: 'unmatched-operation' });
      continue;
    }

    if (!beforeCheck.source || !afterCheck.source) {
      unassessable.push({ operationId, reason: 'missing-evidence' });
      continue;
    }

    if (
      beforeCheck.source.repository !== afterCheck.source.repository ||
      beforeCheck.source.path !== afterCheck.source.path
    ) {
      unassessable.push({ operationId, reason: 'incompatible-source' });
      continue;
    }

    const beforeScheduleIncomplete =
      beforeSchedule.attempts === undefined ||
      beforeSchedule.deadlineMs === undefined ||
      beforeSchedule.minimumUsefulExecutionMs === undefined ||
      beforeSchedule.mandatoryCleanupMs === undefined ||
      beforeCheck.reason === 'unsafe-arithmetic';
    const afterScheduleIncomplete =
      afterSchedule.attempts === undefined ||
      afterSchedule.deadlineMs === undefined ||
      afterSchedule.minimumUsefulExecutionMs === undefined ||
      afterSchedule.mandatoryCleanupMs === undefined ||
      afterCheck.reason === 'unsafe-arithmetic';

    if (beforeScheduleIncomplete || afterScheduleIncomplete) {
      unassessable.push({
        operationId,
        reason:
          (afterScheduleIncomplete ? afterCheck.reason : beforeCheck.reason) ?? 'missing-evidence',
      });
      continue;
    }

    const beforeByAttempt = new Map(
      beforeCheck.attempts.map((attempt) => [attempt.attemptNumber, attempt]),
    );

    for (const afterAttempt of afterCheck.attempts) {
      const beforeAttempt = beforeByAttempt.get(afterAttempt.attemptNumber);

      if (afterAttempt.status === 'unknown') {
        unassessable.push({
          operationId,
          attemptNumber: afterAttempt.attemptNumber,
          reason: afterAttempt.reason ?? 'missing-evidence',
        });
        continue;
      }

      if (afterAttempt.status === 'insufficient') {
        if (!beforeAttempt) {
          newlyInsufficient.push({
            operationId,
            attemptNumber: afterAttempt.attemptNumber,
            beforeStatus: 'absent',
            after: afterAttempt,
          });
        } else if (beforeAttempt.status === 'unknown') {
          unassessable.push({
            operationId,
            attemptNumber: afterAttempt.attemptNumber,
            reason: beforeAttempt.reason ?? 'missing-evidence',
          });
        } else if (beforeAttempt.status === 'insufficient') {
          existingInsufficient.push({
            operationId,
            attemptNumber: afterAttempt.attemptNumber,
            before: beforeAttempt,
            after: afterAttempt,
          });
        } else {
          newlyInsufficient.push({
            operationId,
            attemptNumber: afterAttempt.attemptNumber,
            beforeStatus: beforeAttempt.status,
            before: beforeAttempt,
            after: afterAttempt,
          });
        }
        continue;
      }

      if (beforeAttempt?.status === 'unknown') {
        unassessable.push({
          operationId,
          attemptNumber: afterAttempt.attemptNumber,
          reason: beforeAttempt.reason ?? 'missing-evidence',
        });
      }
    }
  }

  return {
    validatorVersion: RETRY_PER_ATTEMPT_MINIMUM_RUNTIME_VERSION,
    status:
      beforeSnapshot.complete && afterSnapshot.complete && unassessable.length === 0
        ? 'complete'
        : 'inconclusive',
    evidenceLevel: 'static_tool',
    before: beforeChecks,
    after: afterChecks,
    newlyInsufficient,
    existingInsufficient,
    unassessable,
  };
}
