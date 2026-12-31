/** Offline retry-schedule delay floor check over caller-normalized records. */
export const RETRY_DELAY_FLOOR_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetryDelayFloorSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryDelayScheduleEntry {
  /** 1-based retry ordinal. */
  readonly ordinal: number;
  /** Effective lower wait bound in milliseconds, including already resolved jitter. */
  readonly minDelayMs?: number;
  /** Effective upper wait bound in milliseconds, including already resolved jitter. */
  readonly maxDelayMs?: number;
}

export interface RetryDelaySchedule {
  readonly id: string;
  readonly source?: RetryDelayFloorSource;
  readonly entries?: readonly RetryDelayScheduleEntry[];
}

export interface RetryDelayRequirement {
  readonly policyId: string;
  readonly errorClass: string;
  readonly scheduleId?: string;
  /** When true, this error class is not retried and no delay floor applies. */
  readonly terminal?: boolean;
  /** Explicit caller-declared minimum wait before retrying this error class, in milliseconds. */
  readonly minWaitMs?: number;
  readonly source?: RetryDelayFloorSource;
}

export interface RetryDelayFloorInput {
  readonly schedules: readonly RetryDelaySchedule[];
  readonly requirements: readonly RetryDelayRequirement[];
}

export type RetryDelayFloorStatus =
  'meets-floor' | 'may-retry-too-early' | 'guaranteed-too-early' | 'terminal' | 'unknown';

export type RetryDelayFloorReason =
  'missing-schedule-evidence' | 'missing-evidence' | 'invalid-range' | 'ambiguous-identity';

export interface RetryDelayFloorCheck {
  readonly status: RetryDelayFloorStatus;
  readonly policyId?: string;
  readonly errorClass?: string;
  readonly scheduleId?: string;
  readonly ordinal?: number;
  readonly minDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly minWaitMs?: number;
  readonly shortfallMinMs?: number;
  readonly shortfallMaxMs?: number;
  readonly requirementSource?: RetryDelayFloorSource;
  readonly scheduleSource?: RetryDelayFloorSource;
  readonly reason?: RetryDelayFloorReason;
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_DELAY_FLOOR_VERSION;
}

interface NormalizedSchedule {
  readonly id: string;
  readonly source?: RetryDelayFloorSource;
  readonly hasEntries: boolean;
  readonly entriesByOrdinal: Map<number, RetryDelayScheduleEntry>;
  readonly ambiguousOrdinals: Set<number>;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function validSource(value: unknown): value is RetryDelayFloorSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryDelayFloorSource;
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

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function copySource(source: RetryDelayFloorSource): RetryDelayFloorSource {
  return {
    repository: source.repository,
    revision: source.revision,
    path: source.path,
    line: source.line,
  };
}

/** The caller must bind normalized schedules, requirements, and source identities to the reviewed snapshot. */
export function assessRetryDelayFloors(input: RetryDelayFloorInput): {
  readonly validatorVersion: typeof RETRY_DELAY_FLOOR_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly checks: readonly RetryDelayFloorCheck[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.schedules) ||
    input.schedules.length > LIMIT ||
    !Array.isArray(input.requirements) ||
    input.requirements.length > LIMIT
  ) {
    throw new Error('invalid normalized input');
  }

  const schedulesById = new Map<string, NormalizedSchedule>();
  const ambiguousScheduleIds = new Set<string>();

  for (const schedule of input.schedules) {
    if (!schedule || typeof schedule !== 'object' || Array.isArray(schedule)) {
      throw new Error('invalid normalized input');
    }
    if (!identifier(schedule.id)) throw new Error('invalid normalized input');
    if (schedule.source !== undefined && !validSource(schedule.source)) {
      throw new Error('invalid normalized input');
    }
    const entries = schedule.entries;
    if (entries !== undefined && (!Array.isArray(entries) || entries.length > LIMIT)) {
      throw new Error('invalid normalized input');
    }

    const entriesByOrdinal = new Map<number, RetryDelayScheduleEntry>();
    const ambiguousOrdinals = new Set<number>();
    if (entries !== undefined) {
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          throw new Error('invalid normalized input');
        }
        if (!positiveInteger(entry.ordinal)) throw new Error('invalid normalized input');
        if (entriesByOrdinal.has(entry.ordinal) || ambiguousOrdinals.has(entry.ordinal)) {
          entriesByOrdinal.delete(entry.ordinal);
          ambiguousOrdinals.add(entry.ordinal);
          continue;
        }
        entriesByOrdinal.set(entry.ordinal, {
          ordinal: entry.ordinal,
          ...(entry.minDelayMs !== undefined ? { minDelayMs: entry.minDelayMs } : {}),
          ...(entry.maxDelayMs !== undefined ? { maxDelayMs: entry.maxDelayMs } : {}),
        });
      }
    }

    if (schedulesById.has(schedule.id) || ambiguousScheduleIds.has(schedule.id)) {
      schedulesById.delete(schedule.id);
      ambiguousScheduleIds.add(schedule.id);
      continue;
    }

    schedulesById.set(schedule.id, {
      id: schedule.id,
      ...(schedule.source ? { source: copySource(schedule.source) } : {}),
      hasEntries: entries !== undefined,
      entriesByOrdinal,
      ambiguousOrdinals,
    });
  }

  const requirementsByKey = new Map<string, RetryDelayRequirement>();
  const ambiguousRequirements = new Map<
    string,
    { readonly policyId: string; readonly errorClass: string }
  >();

  for (const requirement of input.requirements) {
    if (!requirement || typeof requirement !== 'object' || Array.isArray(requirement)) {
      throw new Error('invalid normalized input');
    }
    if (!identifier(requirement.policyId) || !identifier(requirement.errorClass)) {
      throw new Error('invalid normalized input');
    }
    if (requirement.scheduleId !== undefined && !identifier(requirement.scheduleId)) {
      throw new Error('invalid normalized input');
    }
    if (requirement.terminal !== undefined && typeof requirement.terminal !== 'boolean') {
      throw new Error('invalid normalized input');
    }
    if (requirement.source !== undefined && !validSource(requirement.source)) {
      throw new Error('invalid normalized input');
    }

    const key = `${requirement.policyId}\0${requirement.errorClass}`;
    if (requirementsByKey.has(key) || ambiguousRequirements.has(key)) {
      requirementsByKey.delete(key);
      ambiguousRequirements.set(key, {
        policyId: requirement.policyId,
        errorClass: requirement.errorClass,
      });
      continue;
    }

    requirementsByKey.set(key, {
      policyId: requirement.policyId,
      errorClass: requirement.errorClass,
      ...(requirement.scheduleId !== undefined ? { scheduleId: requirement.scheduleId } : {}),
      ...(requirement.terminal !== undefined ? { terminal: requirement.terminal } : {}),
      ...(requirement.minWaitMs !== undefined ? { minWaitMs: requirement.minWaitMs } : {}),
      ...(requirement.source ? { source: copySource(requirement.source) } : {}),
    });
  }

  type SortableEntry =
    | {
        readonly kind: 'ambiguous';
        readonly policyId: string;
        readonly errorClass: string;
      }
    | {
        readonly kind: 'requirement';
        readonly policyId: string;
        readonly errorClass: string;
        readonly requirement: RetryDelayRequirement;
      };

  const ordered: SortableEntry[] = [];
  for (const entry of ambiguousRequirements.values()) {
    ordered.push({ kind: 'ambiguous', policyId: entry.policyId, errorClass: entry.errorClass });
  }
  for (const requirement of requirementsByKey.values()) {
    ordered.push({
      kind: 'requirement',
      policyId: requirement.policyId,
      errorClass: requirement.errorClass,
      requirement,
    });
  }
  ordered.sort(
    (a, b) => compareStrings(a.policyId, b.policyId) || compareStrings(a.errorClass, b.errorClass),
  );

  const checks: RetryDelayFloorCheck[] = [];
  const referencedScheduleIds = new Set<string>();
  const evidenceBase = {
    evidenceLevel: 'static_tool' as const,
    validatorVersion: RETRY_DELAY_FLOOR_VERSION as typeof RETRY_DELAY_FLOOR_VERSION,
  };

  for (const item of ordered) {
    if (item.kind === 'ambiguous') {
      checks.push({
        status: 'unknown',
        policyId: item.policyId,
        errorClass: item.errorClass,
        reason: 'ambiguous-identity',
        ...evidenceBase,
      });
      continue;
    }

    const req = item.requirement;
    const reqBase = {
      policyId: req.policyId,
      errorClass: req.errorClass,
      ...(req.scheduleId !== undefined ? { scheduleId: req.scheduleId } : {}),
      ...(req.source ? { requirementSource: copySource(req.source) } : {}),
      ...evidenceBase,
    };

    if (req.terminal) {
      checks.push({
        ...reqBase,
        status: 'terminal',
      });
      continue;
    }

    if (!req.source || !duration(req.minWaitMs)) {
      checks.push({
        ...reqBase,
        status: 'unknown',
        reason: 'missing-evidence',
      });
      continue;
    }

    if (req.scheduleId === undefined) {
      checks.push({
        ...reqBase,
        status: 'unknown',
        reason: 'missing-schedule-evidence',
      });
      continue;
    }

    referencedScheduleIds.add(req.scheduleId);

    if (ambiguousScheduleIds.has(req.scheduleId)) {
      checks.push({
        ...reqBase,
        status: 'unknown',
        reason: 'ambiguous-identity',
      });
      continue;
    }

    const schedule = schedulesById.get(req.scheduleId);
    if (
      !schedule ||
      !schedule.source ||
      !schedule.hasEntries ||
      (schedule.entriesByOrdinal.size === 0 && schedule.ambiguousOrdinals.size === 0)
    ) {
      checks.push({
        ...reqBase,
        status: 'unknown',
        reason: 'missing-schedule-evidence',
      });
      continue;
    }

    const scheduleBase = {
      ...reqBase,
      scheduleSource: copySource(schedule.source),
    };

    const ordinals = [
      ...schedule.entriesByOrdinal.keys(),
      ...schedule.ambiguousOrdinals.values(),
    ].sort((a, b) => a - b);

    for (const ordinal of ordinals) {
      if (schedule.ambiguousOrdinals.has(ordinal)) {
        checks.push({
          ...scheduleBase,
          ordinal,
          status: 'unknown',
          reason: 'ambiguous-identity',
        });
        continue;
      }

      const entry = schedule.entriesByOrdinal.get(ordinal)!;
      if (!duration(entry.minDelayMs) || !duration(entry.maxDelayMs)) {
        checks.push({
          ...scheduleBase,
          ordinal,
          status: 'unknown',
          reason: 'missing-schedule-evidence',
        });
        continue;
      }

      if (entry.minDelayMs > entry.maxDelayMs) {
        checks.push({
          ...scheduleBase,
          ordinal,
          minDelayMs: entry.minDelayMs,
          maxDelayMs: entry.maxDelayMs,
          minWaitMs: req.minWaitMs,
          status: 'unknown',
          reason: 'invalid-range',
        });
        continue;
      }

      const shortfallMinMs = Math.max(0, req.minWaitMs - entry.minDelayMs);
      const shortfallMaxMs = Math.max(0, req.minWaitMs - entry.maxDelayMs);
      let status: RetryDelayFloorStatus;
      if (entry.maxDelayMs < req.minWaitMs) {
        status = 'guaranteed-too-early';
      } else if (entry.minDelayMs < req.minWaitMs) {
        status = 'may-retry-too-early';
      } else {
        status = 'meets-floor';
      }

      checks.push({
        ...scheduleBase,
        ordinal,
        minDelayMs: entry.minDelayMs,
        maxDelayMs: entry.maxDelayMs,
        minWaitMs: req.minWaitMs,
        shortfallMinMs,
        shortfallMaxMs,
        status,
      });
    }
  }

  for (const scheduleId of [...ambiguousScheduleIds].sort(compareStrings)) {
    if (referencedScheduleIds.has(scheduleId)) continue;
    checks.push({
      status: 'unknown',
      scheduleId,
      reason: 'ambiguous-identity',
      ...evidenceBase,
    });
  }

  return {
    validatorVersion: RETRY_DELAY_FLOOR_VERSION,
    evidenceLevel: 'static_tool',
    checks,
  };
}
