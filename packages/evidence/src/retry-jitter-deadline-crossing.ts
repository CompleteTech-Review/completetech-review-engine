/** Deterministic comparison of bounded retry start offsets across revisions. */
export const RETRY_JITTER_DEADLINE_CROSSING_VERSION = '1.0.0';

const LIMIT = 1_000;
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

export interface RetryJitterSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryJitterSchedule {
  readonly operationId: string;
  readonly source?: RetryJitterSource;
  /** Deterministic durations for the initial attempt and each subsequent attempt. */
  readonly attemptDurationsMs?: readonly number[];
  /** One inclusive [minimum, maximum] wait range before each retry. */
  readonly retryWaitBoundsMs?: readonly { readonly min?: number; readonly max?: number }[];
  readonly deadlineMs?: number;
  /** Whether starting exactly at the deadline is admitted. */
  readonly deadlineRule?: 'inclusive' | 'exclusive';
}

export interface RetryJitterSnapshot {
  readonly repository: string;
  readonly revision: string;
  readonly complete: boolean;
  readonly schedules: readonly RetryJitterSchedule[];
}

export interface RetryJitterAssessment {
  readonly operationId: string;
  readonly source?: RetryJitterSource;
  readonly retries: readonly {
    readonly retry: number;
    readonly earliestStartMs: number;
    readonly latestStartMs: number;
    readonly classification: 'admissible' | 'jitter-dependent' | 'never-admissible';
  }[];
  readonly reason?: 'missing-evidence' | 'inconsistent-attempt-count' | 'unsafe-arithmetic';
}

export interface NewlyAffectedRetry {
  readonly operationId: string;
  readonly retry: number;
  readonly before: 'admissible' | 'jitter-dependent' | 'never-admissible';
  readonly after: 'jitter-dependent' | 'never-admissible';
  readonly contributingDelayBoundsMs: readonly {
    readonly retry: number;
    readonly min: number;
    readonly max: number;
  }[];
}

export interface RetryJitterDeadlineCrossingResult {
  readonly version: typeof RETRY_JITTER_DEADLINE_CROSSING_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'static_tool';
  readonly before: readonly RetryJitterAssessment[];
  readonly after: readonly RetryJitterAssessment[];
  readonly newlyAffected: readonly NewlyAffectedRetry[];
  readonly unassessable: readonly {
    readonly operationId: string;
    readonly reason: string;
  }[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const identifier = (value: unknown): value is string => typeof value === 'string' && ID.test(value);
const duration = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function sourceValid(value: unknown): value is RetryJitterSource {
  return (
    object(value) &&
    identifier(value.repository) &&
    identifier(value.revision) &&
    typeof value.path === 'string' &&
    value.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(value.path) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0
  );
}

function normalizeSnapshot(value: unknown): Map<string, RetryJitterSchedule> {
  if (
    !object(value) ||
    !identifier(value.repository) ||
    !identifier(value.revision) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.schedules) ||
    value.schedules.length > LIMIT
  )
    return invalid();
  const schedules = new Map<string, RetryJitterSchedule>();
  for (const schedule of value.schedules) {
    if (
      !object(schedule) ||
      !identifier(schedule.operationId) ||
      schedules.has(schedule.operationId) ||
      (schedule.source !== undefined &&
        (!sourceValid(schedule.source) ||
          schedule.source.repository !== value.repository ||
          schedule.source.revision !== value.revision))
    )
      return invalid();
    if (schedule.attemptDurationsMs !== undefined) {
      if (!Array.isArray(schedule.attemptDurationsMs) || schedule.attemptDurationsMs.length > LIMIT)
        return invalid();
      if (schedule.attemptDurationsMs.some((item) => item !== undefined && !duration(item)))
        return invalid();
    }
    if (schedule.retryWaitBoundsMs !== undefined) {
      if (!Array.isArray(schedule.retryWaitBoundsMs) || schedule.retryWaitBoundsMs.length > LIMIT)
        return invalid();
      for (const bound of schedule.retryWaitBoundsMs) {
        if (!object(bound)) return invalid();
        if (
          (bound.min !== undefined && !duration(bound.min)) ||
          (bound.max !== undefined && !duration(bound.max)) ||
          (duration(bound.min) && duration(bound.max) && bound.min > bound.max)
        )
          return invalid();
      }
    }
    if (
      schedule.deadlineRule !== undefined &&
      !['inclusive', 'exclusive'].includes(String(schedule.deadlineRule))
    )
      return invalid();
    schedules.set(schedule.operationId, schedule as unknown as RetryJitterSchedule);
  }
  return schedules;
}

function assess(schedule: RetryJitterSchedule): RetryJitterAssessment {
  const base = {
    operationId: schedule.operationId,
    ...(schedule.source ? { source: { ...schedule.source } } : {}),
  };
  const unknown = (
    reason: NonNullable<RetryJitterAssessment['reason']>,
  ): RetryJitterAssessment => ({
    ...base,
    retries: [],
    reason,
  });
  const durations = schedule.attemptDurationsMs;
  const waits = schedule.retryWaitBoundsMs;
  if (
    !schedule.source ||
    !durations ||
    durations.some((item) => !duration(item)) ||
    !duration(schedule.deadlineMs) ||
    !waits ||
    waits.some((wait) => !duration(wait.min) || !duration(wait.max)) ||
    !schedule.deadlineRule
  )
    return unknown('missing-evidence');
  if (durations.length < 1 || waits.length !== durations.length - 1)
    return unknown('inconsistent-attempt-count');

  const retries: NonNullable<RetryJitterAssessment['retries'][number]>[] = [];
  let earliest = 0;
  let latest = 0;
  for (let index = 0; index < waits.length; index++) {
    const nextEarliest = earliest + durations[index]! + waits[index]!.min!;
    const nextLatest = latest + durations[index]! + waits[index]!.max!;
    if (!Number.isSafeInteger(nextEarliest) || !Number.isSafeInteger(nextLatest))
      return unknown('unsafe-arithmetic');
    earliest = nextEarliest;
    latest = nextLatest;
    const admitted = (start: number) =>
      schedule.deadlineRule === 'inclusive'
        ? start <= schedule.deadlineMs!
        : start < schedule.deadlineMs!;
    const classification = !admitted(earliest)
      ? 'never-admissible'
      : admitted(latest)
        ? 'admissible'
        : 'jitter-dependent';
    retries.push({
      retry: index + 1,
      earliestStartMs: earliest,
      latestStartMs: latest,
      classification,
    });
  }
  return { ...base, retries };
}

/** Caller must bind normalized schedule records and their source references to each reviewed revision. */
export function compareRetryJitterDeadlineCrossings(input: {
  readonly before: RetryJitterSnapshot;
  readonly after: RetryJitterSnapshot;
}): RetryJitterDeadlineCrossingResult {
  if (!object(input)) return invalid();
  const beforeSchedules = normalizeSnapshot(input.before);
  const afterSchedules = normalizeSnapshot(input.after);
  if (
    input.before.repository !== input.after.repository ||
    input.before.revision === input.after.revision
  )
    return invalid();
  const before = [...beforeSchedules.values()]
    .map(assess)
    .sort((a, b) => a.operationId.localeCompare(b.operationId));
  const after = [...afterSchedules.values()]
    .map(assess)
    .sort((a, b) => a.operationId.localeCompare(b.operationId));
  const beforeMap = new Map(before.map((item) => [item.operationId, item]));
  const afterMap = new Map(after.map((item) => [item.operationId, item]));
  const newlyAffected: NewlyAffectedRetry[] = [];
  const unassessable: { operationId: string; reason: string }[] = [];
  const rank = { admissible: 0, 'jitter-dependent': 1, 'never-admissible': 2 } as const;
  for (const operationId of [...new Set([...beforeMap.keys(), ...afterMap.keys()])].sort()) {
    const old = beforeMap.get(operationId);
    const head = afterMap.get(operationId);
    if (!input.before.complete || !input.after.complete) {
      unassessable.push({ operationId, reason: 'incomplete-snapshot' });
      continue;
    }
    if (!old || !head) {
      unassessable.push({ operationId, reason: 'unmatched-operation' });
      continue;
    }
    if (
      !old.source ||
      !head.source ||
      old.source.repository !== head.source.repository ||
      old.source.path !== head.source.path
    ) {
      unassessable.push({ operationId, reason: 'incompatible-source' });
      continue;
    }
    if (old.reason || head.reason) {
      unassessable.push({ operationId, reason: head.reason ?? old.reason! });
      continue;
    }
    if (old.retries.length !== head.retries.length) {
      unassessable.push({ operationId, reason: 'inconsistent-attempt-count' });
      continue;
    }
    for (const newRetry of head.retries) {
      const oldRetry = old.retries[newRetry.retry - 1];
      if (
        !oldRetry ||
        newRetry.classification === 'admissible' ||
        rank[newRetry.classification] <= rank[oldRetry.classification]
      )
        continue;
      const schedule = afterSchedules.get(operationId)!;
      newlyAffected.push({
        operationId,
        retry: newRetry.retry,
        before: oldRetry.classification,
        after: newRetry.classification,
        contributingDelayBoundsMs: schedule
          .retryWaitBoundsMs!.slice(0, newRetry.retry)
          .map((bound, index) => ({
            retry: index + 1,
            min: bound.min!,
            max: bound.max!,
          })),
      });
      break;
    }
  }
  return {
    version: RETRY_JITTER_DEADLINE_CROSSING_VERSION,
    status:
      input.before.complete && input.after.complete && unassessable.length === 0
        ? 'complete'
        : 'inconclusive',
    evidenceLevel: 'static_tool',
    before,
    after,
    newlyAffected,
    unassessable,
  };
}
