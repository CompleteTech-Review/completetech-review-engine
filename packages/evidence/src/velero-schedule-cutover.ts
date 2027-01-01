/** Offline planned-coverage comparison across a bounded Velero schedule handoff. */
export const VELERO_SCHEDULE_CUTOVER_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const OCCURRENCE_LIMIT = 10000;
const MAX_WINDOW_MS = 31 * 24 * 60 * 60 * 1000;

export interface VeleroCutoverInterval {
  readonly start: number;
  readonly end: number;
}

export interface VeleroCutoverSchedule {
  readonly namespace: string;
  readonly name: string;
  readonly targetIds: readonly string[] | 'unknown';
  /** Half-open intervals during which the schedule is active. An empty list means paused. */
  readonly activeIntervals: readonly VeleroCutoverInterval[];
  /** Caller-planned occurrence timestamps in epoch milliseconds. */
  readonly plannedOccurrences: readonly number[];
}

export interface VeleroScheduleCutoverInput {
  readonly requiredTargets: readonly { readonly targetId: string }[];
  readonly window: VeleroCutoverInterval;
  readonly maximumInterval: number;
  readonly schedules: readonly VeleroCutoverSchedule[];
}

export interface VeleroCutoverScheduleRef {
  readonly namespace: string;
  readonly name: string;
  readonly id: string;
}

export interface VeleroCutoverObservation {
  readonly timestamp: number;
  readonly schedules: readonly VeleroCutoverScheduleRef[];
}

export interface VeleroCutoverGap {
  readonly from: VeleroCutoverObservation;
  readonly to: VeleroCutoverObservation;
  readonly interval: number;
}

export type VeleroCutoverUncertaintyReason =
  'missing-start-boundary' | 'missing-end-boundary' | 'unknown-target-membership';

export interface VeleroScheduleCutoverAssessment {
  readonly targetId: string;
  readonly status: 'covered' | 'gap' | 'unknown';
  readonly observations: readonly VeleroCutoverObservation[];
  readonly gaps: readonly VeleroCutoverGap[];
  readonly uncertaintyReasons: readonly VeleroCutoverUncertaintyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroScheduleCutoverReport {
  readonly checkerVersion: typeof VELERO_SCHEDULE_CUTOVER_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly window: VeleroCutoverInterval;
  readonly maximumInterval: number;
  readonly assessments: readonly VeleroScheduleCutoverAssessment[];
  readonly limitations: readonly string[];
}

function fail(): never {
  throw new Error('invalid normalized input');
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function dense(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) if (!(i in value)) return false;
  return true;
}

function id(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function timestamp(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function ref(namespace: string, name: string): VeleroCutoverScheduleRef {
  return { namespace, name, id: `${namespace}/${name}` };
}

/** Evaluate caller-normalized planned schedule coverage across a bounded handoff window. */
export function reviewVeleroScheduleCutover(
  input: VeleroScheduleCutoverInput,
): VeleroScheduleCutoverReport {
  if (!record(input) || !record(input.window)) fail();
  const { start, end } = input.window;
  if (!timestamp(start) || !timestamp(end) || end <= start || end - start > MAX_WINDOW_MS) fail();
  if (!timestamp(input.maximumInterval) || input.maximumInterval < 1) fail();
  if (!dense(input.requiredTargets) || !dense(input.schedules)) fail();
  if (input.requiredTargets.length > ITEM_LIMIT || input.schedules.length > ITEM_LIMIT) fail();

  const targets = new Set<string>();
  for (const item of input.requiredTargets) {
    if (!record(item) || !id(item.targetId) || targets.has(item.targetId)) fail();
    targets.add(item.targetId);
  }

  const observations = new Map<string, Map<number, VeleroCutoverScheduleRef[]>>();
  const unknownMembership = new Set<string>();
  let occurrenceCount = 0;
  for (const item of input.schedules) {
    if (!record(item) || !id(item.namespace) || !id(item.name)) fail();
    const scheduleRef = ref(item.namespace, item.name);
    if (item.targetIds !== 'unknown') {
      if (!dense(item.targetIds)) fail();
      const unique = new Set<string>();
      for (const targetId of item.targetIds) {
        if (!id(targetId)) fail();
        unique.add(targetId);
      }
    }
    if (!dense(item.activeIntervals) || !dense(item.plannedOccurrences)) fail();
    const intervals: VeleroCutoverInterval[] = [];
    for (const interval of item.activeIntervals) {
      if (
        !record(interval) ||
        !timestamp(interval.start) ||
        !timestamp(interval.end) ||
        interval.end <= interval.start
      )
        fail();
      intervals.push({ start: interval.start, end: interval.end });
    }
    const isActiveAt = (at: number) =>
      intervals.some((interval) => interval.start <= at && at < interval.end);
    const occurrenceSet = new Set<number>();
    for (const at of item.plannedOccurrences) {
      if (!timestamp(at)) fail();
      occurrenceCount += 1;
      if (occurrenceCount > OCCURRENCE_LIMIT) fail();
      occurrenceSet.add(at);
    }
    for (const targetId of targets) {
      const member = item.targetIds === 'unknown' || item.targetIds.includes(targetId);
      if (item.targetIds === 'unknown') unknownMembership.add(targetId);
      if (!member) continue;
      for (const at of occurrenceSet) {
        if (!isActiveAt(at)) continue;
        let byTime = observations.get(targetId);
        if (!byTime) observations.set(targetId, (byTime = new Map()));
        const refs = byTime.get(at);
        if (refs) {
          if (!refs.some((existing) => existing.id === scheduleRef.id)) refs.push(scheduleRef);
        } else byTime.set(at, [scheduleRef]);
      }
    }
  }

  const assessments = [...targets]
    .sort(compare)
    .map((targetId): VeleroScheduleCutoverAssessment => {
      const byTime = observations.get(targetId) ?? new Map<number, VeleroCutoverScheduleRef[]>();
      const ordered = [...byTime.entries()]
        .sort(([a], [b]) => a - b)
        .map(([at, refs]) => ({
          timestamp: at,
          schedules: refs.sort((a, b) => compare(a.id, b.id)),
        }));
      const reasons: VeleroCutoverUncertaintyReason[] = [];
      if (!ordered.some(({ timestamp: at }) => at <= start)) reasons.push('missing-start-boundary');
      if (!ordered.some(({ timestamp: at }) => at >= end)) reasons.push('missing-end-boundary');
      if (unknownMembership.has(targetId)) reasons.push('unknown-target-membership');
      const gaps: VeleroCutoverGap[] = [];
      if (reasons.length === 0) {
        for (let index = 1; index < ordered.length; index += 1) {
          const from = ordered[index - 1]!;
          const to = ordered[index]!;
          const interval = to.timestamp - from.timestamp;
          if (interval > input.maximumInterval && from.timestamp <= end && to.timestamp >= start) {
            gaps.push({ from, to, interval });
          }
        }
      }
      return {
        targetId,
        status: reasons.length > 0 ? 'unknown' : gaps.length > 0 ? 'gap' : 'covered',
        observations: ordered,
        gaps,
        uncertaintyReasons: reasons.sort(compare),
        evidenceLevel: 'model_inferred',
      };
    });

  return {
    checkerVersion: VELERO_SCHEDULE_CUTOVER_VERSION,
    evidenceLevel: 'model_inferred',
    window: { start, end },
    maximumInterval: input.maximumInterval,
    assessments,
    limitations: [
      'This evaluates caller-supplied planned coverage only; it does not establish that backups ran or succeeded.',
      'No cron expressions are parsed, no cluster is contacted, and no backups or restores are run.',
      'Schedule identities, explicit target membership, active intervals, planned occurrences, and boundary completeness are caller supplied.',
    ],
  };
}
