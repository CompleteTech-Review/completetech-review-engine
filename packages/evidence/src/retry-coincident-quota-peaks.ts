/** Static rolling-window peak check across caller-normalized retry schedules sharing a quota. */
export const RETRY_COINCIDENT_QUOTA_PEAKS_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetryCoincidentSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryCoincidentQuota {
  readonly quotaId: string;
  /** Maximum retry attempts allowed within one rolling window. */
  readonly limit: number;
  /** Rolling window duration in the caller-selected time unit (positive safe integer). */
  readonly windowDuration: number;
  /** Complete list of schedule IDs expected to share this quota. */
  readonly scheduleIds: readonly string[];
}

export interface RetryCoincidentSchedule {
  readonly scheduleId: string;
  readonly quotaId: string;
  /** Normalized retry attempt timestamps only; exclude original attempts. */
  readonly retryTimestamps?: readonly number[];
  readonly source?: RetryCoincidentSource;
}

export interface RetryCoincidentQuotaPeaksInput {
  readonly quotas: readonly RetryCoincidentQuota[];
  readonly schedules: readonly RetryCoincidentSchedule[];
}

export interface RetryCoincidentWitnessEvent {
  readonly scheduleId: string;
  readonly at: number;
  readonly source: RetryCoincidentSource;
}

export interface RetryCoincidentPeakWitness {
  /** Exclusive lower endpoint: windowEndInclusive - windowDuration. */
  readonly windowStartExclusive: number;
  /** Inclusive upper endpoint of the peak rolling window. */
  readonly windowEndInclusive: number;
  readonly count: number;
  readonly events: readonly RetryCoincidentWitnessEvent[];
}

export interface RetryCoincidentQuotaCheck {
  readonly quotaId: string;
  readonly limit: number;
  readonly windowDuration: number;
  readonly status: 'fits' | 'exceeds' | 'unknown';
  readonly peakCount?: number;
  readonly excess?: number;
  readonly peakWitness?: RetryCoincidentPeakWitness;
  readonly reason?: 'missing-evidence' | 'membership-mismatch';
  readonly schedules: readonly {
    readonly scheduleId: string;
    readonly retryCount?: number;
    readonly source?: RetryCoincidentSource;
  }[];
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_COINCIDENT_QUOTA_PEAKS_VERSION;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function sourceIsValid(value: unknown): value is RetryCoincidentSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryCoincidentSource;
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

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function positiveCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareSources(a: RetryCoincidentSource, b: RetryCoincidentSource): number {
  return (
    compareStrings(a.repository, b.repository) ||
    compareStrings(a.revision, b.revision) ||
    compareStrings(a.path, b.path) ||
    a.line - b.line
  );
}

function validateInput(input: unknown): asserts input is RetryCoincidentQuotaPeaksInput {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  const candidate = input as RetryCoincidentQuotaPeaksInput;
  if (
    !Array.isArray(candidate.quotas) ||
    !Array.isArray(candidate.schedules) ||
    candidate.quotas.length > LIMIT ||
    candidate.schedules.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const quotaIds = new Set<string>();
  for (const quota of candidate.quotas) {
    if (
      !quota ||
      typeof quota !== 'object' ||
      Array.isArray(quota) ||
      !identifier(quota.quotaId) ||
      !count(quota.limit) ||
      !positiveCount(quota.windowDuration) ||
      !Array.isArray(quota.scheduleIds) ||
      quota.scheduleIds.length > LIMIT ||
      (quota.scheduleIds as unknown[]).some((id) => !identifier(id)) ||
      quotaIds.has(quota.quotaId)
    )
      throw new Error('invalid normalized input');
    if (new Set(quota.scheduleIds).size !== quota.scheduleIds.length)
      throw new Error('invalid normalized input');
    quotaIds.add(quota.quotaId);
  }

  const scheduleIds = new Set<string>();
  let totalEvents = 0;
  for (const schedule of candidate.schedules) {
    if (
      !schedule ||
      typeof schedule !== 'object' ||
      Array.isArray(schedule) ||
      !identifier(schedule.scheduleId) ||
      !identifier(schedule.quotaId) ||
      scheduleIds.has(schedule.scheduleId) ||
      (schedule.source !== undefined && !sourceIsValid(schedule.source))
    )
      throw new Error('invalid normalized input');
    if (schedule.retryTimestamps !== undefined) {
      if (
        !Array.isArray(schedule.retryTimestamps) ||
        schedule.retryTimestamps.length > LIMIT ||
        (schedule.retryTimestamps as unknown[]).some((at) => !count(at))
      )
        throw new Error('invalid normalized input');
      totalEvents += schedule.retryTimestamps.length;
      if (totalEvents > LIMIT) throw new Error('invalid normalized input');
    }
    scheduleIds.add(schedule.scheduleId);
  }
}

/**
 * Evaluates each declared quota over the half-open rolling window
 * `(windowEndInclusive - windowDuration, windowEndInclusive]`.
 *
 * Original attempts and token-bucket refill semantics are outside this check.
 */
export function assessRetryCoincidentQuotaPeaks(input: RetryCoincidentQuotaPeaksInput): {
  readonly validatorVersion: typeof RETRY_COINCIDENT_QUOTA_PEAKS_VERSION;
  readonly checks: readonly RetryCoincidentQuotaCheck[];
} {
  validateInput(input);
  const quotaIds = new Set(input.quotas.map((quota) => quota.quotaId));
  const hasUnknownQuota = input.schedules.some((schedule) => !quotaIds.has(schedule.quotaId));
  const sortedQuotas = [...input.quotas].sort((a, b) => compareStrings(a.quotaId, b.quotaId));

  const checks = sortedQuotas.map((quota): RetryCoincidentQuotaCheck => {
    const memberIds = new Set(quota.scheduleIds);
    const members = input.schedules
      .filter((schedule) => memberIds.has(schedule.scheduleId))
      .sort((a, b) => compareStrings(a.scheduleId, b.scheduleId));
    const assigned = input.schedules.filter((schedule) => schedule.quotaId === quota.quotaId);
    const scheduleSummaries = members.map((schedule) => ({
      scheduleId: schedule.scheduleId,
      ...(schedule.retryTimestamps === undefined
        ? {}
        : { retryCount: schedule.retryTimestamps.length }),
      ...(schedule.source === undefined ? {} : { source: { ...schedule.source } }),
    }));
    const base = {
      quotaId: quota.quotaId,
      limit: quota.limit,
      windowDuration: quota.windowDuration,
      schedules: scheduleSummaries,
      evidenceLevel: 'static_tool' as const,
      validatorVersion:
        RETRY_COINCIDENT_QUOTA_PEAKS_VERSION as typeof RETRY_COINCIDENT_QUOTA_PEAKS_VERSION,
    };
    const unknown = (reason: NonNullable<RetryCoincidentQuotaCheck['reason']>) => ({
      ...base,
      status: 'unknown' as const,
      reason,
    });

    if (
      hasUnknownQuota ||
      members.some((schedule) => schedule.quotaId !== quota.quotaId) ||
      assigned.some((schedule) => !memberIds.has(schedule.scheduleId))
    ) {
      return unknown('membership-mismatch');
    }
    if (
      members.length !== quota.scheduleIds.length ||
      members.some(
        (schedule) => schedule.source === undefined || schedule.retryTimestamps === undefined,
      )
    ) {
      return unknown('missing-evidence');
    }

    const events: RetryCoincidentWitnessEvent[] = [];
    for (const schedule of members) {
      for (const at of schedule.retryTimestamps!) {
        events.push({
          scheduleId: schedule.scheduleId,
          at,
          source: { ...schedule.source! },
        });
      }
    }
    events.sort(
      (a, b) =>
        a.at - b.at ||
        compareStrings(a.scheduleId, b.scheduleId) ||
        compareSources(a.source, b.source),
    );

    let left = 0;
    let right = 0;
    let peakCount = 0;
    let peakWitness: RetryCoincidentPeakWitness | undefined;

    while (right < events.length) {
      const windowEnd = events[right]!.at;
      while (right < events.length && events[right]!.at === windowEnd) {
        right += 1;
      }
      while (left < right && windowEnd - events[left]!.at >= quota.windowDuration) {
        left += 1;
      }
      const windowCount = right - left;
      if (windowCount > peakCount) {
        peakCount = windowCount;
        peakWitness = {
          windowStartExclusive: windowEnd - quota.windowDuration,
          windowEndInclusive: windowEnd,
          count: windowCount,
          events: events.slice(left, right),
        };
      }
    }

    const exceeds = peakCount > quota.limit;
    return {
      ...base,
      status: exceeds ? 'exceeds' : 'fits',
      peakCount,
      excess: exceeds ? peakCount - quota.limit : 0,
      ...(peakWitness === undefined ? {} : { peakWitness }),
    };
  });

  return {
    validatorVersion: RETRY_COINCIDENT_QUOTA_PEAKS_VERSION,
    checks,
  };
}
