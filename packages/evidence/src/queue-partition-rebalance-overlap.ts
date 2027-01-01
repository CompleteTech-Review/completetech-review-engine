export const QUEUE_PARTITION_REBALANCE_OVERLAP_MAX_PARTITIONS = 128;
export const QUEUE_PARTITION_REBALANCE_OVERLAP_MAX_INTERVALS_PER_PARTITION = 256;
export const QUEUE_PARTITION_REBALANCE_OVERLAP_MAX_TOTAL_INTERVALS = 2048;

const MAX_ID_LENGTH = 256;

export type QueueOwnershipMode = 'single-active-consumer' | 'multi-consumer' | 'unspecified';
export type QueueScheduleCompleteness = 'complete' | 'partial';

export interface QueuePartitionIdentity {
  readonly scope: string;
  readonly name: string;
}

export interface QueueHandoffWindow {
  readonly startMs: number;
  readonly endMs: number;
}

export interface QueueOwnershipInterval {
  readonly owner: string;
  readonly startMs: number;
  readonly endMs: number;
}

export interface QueueTimeRange {
  readonly startMs: number;
  readonly endMs: number;
}

export interface QueueOverlapRange extends QueueTimeRange {
  readonly owners: readonly string[];
}

export interface QueuePartitionHandoffAssessment {
  readonly partitionId: string;
  readonly status: 'clean' | 'regression' | 'pre-existing-only' | 'incomplete-schedule';
  readonly scheduleCoverage:
    | 'complete'
    | 'partial-base'
    | 'partial-head'
    | 'partial-both'
    | 'missing-in-base'
    | 'missing-in-head';
  readonly baseMergedIntervals: readonly QueueOwnershipInterval[];
  readonly headMergedIntervals: readonly QueueOwnershipInterval[];
  readonly baseUnowned: readonly QueueTimeRange[];
  readonly headUnowned: readonly QueueTimeRange[];
  readonly baseOverlaps: readonly QueueOverlapRange[];
  readonly headOverlaps: readonly QueueOverlapRange[];
  readonly newUnowned: readonly QueueTimeRange[];
  readonly newOverlaps: readonly QueueOverlapRange[];
  readonly summary: {
    readonly newUnownedMs: number;
    readonly newOverlapMs: number;
    readonly headUnownedMs: number;
    readonly headOverlapMs: number;
    readonly maxHeadOwners: number;
  };
}

export interface QueuePartitionRebalanceOverlapObservation {
  readonly queue: QueuePartitionIdentity;
  readonly baseRevision: string;
  readonly headRevision: string;
  readonly window: QueueHandoffWindow;
  readonly ownershipMode: {
    readonly base: QueueOwnershipMode;
    readonly head: QueueOwnershipMode;
  };
  readonly status: 'assessed' | 'not-applicable';
  readonly partitions: readonly QueuePartitionHandoffAssessment[];
  readonly regressionPartitionIds: readonly string[];
  readonly incompletePartitionIds: readonly string[];
  readonly evidenceLevel: 'model_inferred';
  readonly explanation: string;
}

type RecordValue = Record<string, unknown>;

interface ParsedPartition {
  readonly partitionId: string;
  readonly schedule: QueueScheduleCompleteness;
  readonly intervals: readonly QueueOwnershipInterval[];
}

interface ParsedSnapshot {
  readonly queue: QueuePartitionIdentity;
  readonly revision: string;
  readonly ownershipMode: QueueOwnershipMode;
  readonly partitionsById: ReadonlyMap<string, ParsedPartition>;
}

interface SweepEvent {
  readonly at: number;
  readonly delta: 1 | -1;
  readonly owner: string;
}

interface PartitionTimelineAnalysis {
  readonly mergedIntervals: readonly QueueOwnershipInterval[];
  readonly unowned: readonly QueueTimeRange[];
  readonly overlaps: readonly QueueOverlapRange[];
  readonly maxOwners: number;
}

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalid(message: string): never {
  throw new Error(`Invalid queue partition rebalance overlap input: ${message}`);
}

function assertExactKeys(value: RecordValue, expected: readonly string[], label: string): void {
  const keys = Object.keys(value);
  if (keys.length !== expected.length || expected.some((key) => !(key in value))) {
    invalid(`${label} contains missing or unexpected fields`);
  }
}

function parseNonEmptyId(value: unknown, label: string): string {
  if (typeof value !== 'string') invalid(`${label} must be a string`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_ID_LENGTH) {
    invalid(`${label} must be a non-empty string up to ${MAX_ID_LENGTH} characters`);
  }
  return trimmed;
}

function parseSafeRange(value: unknown, label: string): QueueHandoffWindow {
  if (!isRecord(value)) invalid(`${label} must be an object`);
  assertExactKeys(value, ['startMs', 'endMs'], label);
  const { startMs, endMs } = value;
  if (typeof startMs !== 'number' || !Number.isSafeInteger(startMs)) {
    invalid(`${label}.startMs must be a safe integer`);
  }
  if (typeof endMs !== 'number' || !Number.isSafeInteger(endMs)) {
    invalid(`${label}.endMs must be a safe integer`);
  }
  if (startMs >= endMs) {
    invalid(`${label}.startMs must be less than endMs`);
  }
  if (!Number.isSafeInteger(endMs - startMs)) {
    invalid(`${label} span must fit in a safe integer`);
  }
  return { startMs, endMs };
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function parseSnapshot(
  value: unknown,
  label: string,
  intervalCounter: { total: number },
): ParsedSnapshot {
  if (!isRecord(value)) invalid(`${label} must be an object`);
  assertExactKeys(value, ['queue', 'revision', 'ownershipMode', 'partitions'], label);

  if (!isRecord(value.queue)) invalid(`${label}.queue must be an object`);
  assertExactKeys(value.queue, ['scope', 'name'], `${label}.queue`);
  const queue: QueuePartitionIdentity = {
    scope: parseNonEmptyId(value.queue.scope, `${label}.queue.scope`),
    name: parseNonEmptyId(value.queue.name, `${label}.queue.name`),
  };

  const revision = parseNonEmptyId(value.revision, `${label}.revision`);

  const ownershipMode = value.ownershipMode;
  if (
    ownershipMode !== 'single-active-consumer' &&
    ownershipMode !== 'multi-consumer' &&
    ownershipMode !== 'unspecified'
  ) {
    invalid(
      `${label}.ownershipMode must be single-active-consumer, multi-consumer, or unspecified`,
    );
  }

  if (!Array.isArray(value.partitions)) invalid(`${label}.partitions must be an array`);
  if (value.partitions.length > QUEUE_PARTITION_REBALANCE_OVERLAP_MAX_PARTITIONS) {
    invalid(
      `${label}.partitions must contain at most ${QUEUE_PARTITION_REBALANCE_OVERLAP_MAX_PARTITIONS} entries`,
    );
  }

  const partitionsById = new Map<string, ParsedPartition>();
  value.partitions.forEach((entry, pIndex) => {
    const pLabel = `${label}.partitions[${pIndex}]`;
    if (!isRecord(entry)) invalid(`${pLabel} must be an object`);
    assertExactKeys(entry, ['partitionId', 'schedule', 'intervals'], pLabel);

    const partitionId = parseNonEmptyId(entry.partitionId, `${pLabel}.partitionId`);
    if (partitionsById.has(partitionId)) {
      invalid(`${label} contains duplicate partitionId ${partitionId}`);
    }

    const schedule = entry.schedule;
    if (schedule !== 'complete' && schedule !== 'partial') {
      invalid(`${pLabel}.schedule must be complete or partial`);
    }

    if (!Array.isArray(entry.intervals)) invalid(`${pLabel}.intervals must be an array`);
    if (entry.intervals.length > QUEUE_PARTITION_REBALANCE_OVERLAP_MAX_INTERVALS_PER_PARTITION) {
      invalid(
        `${pLabel}.intervals must contain at most ${QUEUE_PARTITION_REBALANCE_OVERLAP_MAX_INTERVALS_PER_PARTITION} entries`,
      );
    }

    intervalCounter.total += entry.intervals.length;
    if (intervalCounter.total > QUEUE_PARTITION_REBALANCE_OVERLAP_MAX_TOTAL_INTERVALS) {
      invalid(
        `total intervals across base and head must be at most ${QUEUE_PARTITION_REBALANCE_OVERLAP_MAX_TOTAL_INTERVALS}`,
      );
    }

    const intervals = entry.intervals.map((rawInterval, iIndex) => {
      const iLabel = `${pLabel}.intervals[${iIndex}]`;
      if (!isRecord(rawInterval)) invalid(`${iLabel} must be an object`);
      assertExactKeys(rawInterval, ['owner', 'startMs', 'endMs'], iLabel);
      const owner = parseNonEmptyId(rawInterval.owner, `${iLabel}.owner`);
      const { startMs, endMs } = parseSafeRange(
        { startMs: rawInterval.startMs, endMs: rawInterval.endMs },
        iLabel,
      );
      return { owner, startMs, endMs };
    });

    partitionsById.set(partitionId, { partitionId, schedule, intervals });
  });

  return { queue, revision, ownershipMode, partitionsById };
}

function mergeIntervalsByOwner(
  intervals: readonly QueueOwnershipInterval[],
  window: QueueHandoffWindow,
): QueueOwnershipInterval[] {
  const byOwner = new Map<string, QueueTimeRange[]>();
  for (const interval of intervals) {
    const startMs = Math.max(interval.startMs, window.startMs);
    const endMs = Math.min(interval.endMs, window.endMs);
    if (startMs >= endMs) continue;
    const list = byOwner.get(interval.owner);
    if (list) {
      list.push({ startMs, endMs });
    } else {
      byOwner.set(interval.owner, [{ startMs, endMs }]);
    }
  }

  const merged: QueueOwnershipInterval[] = [];
  const owners = [...byOwner.keys()].sort(compareStrings);
  for (const owner of owners) {
    const ranges = byOwner.get(owner);
    if (!ranges || ranges.length === 0) continue;
    ranges.sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);

    let currentStart = ranges[0]!.startMs;
    let currentEnd = ranges[0]!.endMs;
    for (let i = 1; i < ranges.length; i++) {
      const next = ranges[i]!;
      if (next.startMs <= currentEnd) {
        if (next.endMs > currentEnd) currentEnd = next.endMs;
      } else {
        merged.push({ owner, startMs: currentStart, endMs: currentEnd });
        currentStart = next.startMs;
        currentEnd = next.endMs;
      }
    }
    merged.push({ owner, startMs: currentStart, endMs: currentEnd });
  }

  merged.sort(
    (left, right) =>
      left.startMs - right.startMs ||
      left.endMs - right.endMs ||
      compareStrings(left.owner, right.owner),
  );
  return merged;
}

function ownersEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function analyzeTimeline(
  intervals: readonly QueueOwnershipInterval[],
  window: QueueHandoffWindow,
): PartitionTimelineAnalysis {
  const mergedIntervals = mergeIntervalsByOwner(intervals, window);
  const events: SweepEvent[] = [];
  for (const interval of mergedIntervals) {
    events.push({ at: interval.startMs, delta: 1, owner: interval.owner });
    events.push({ at: interval.endMs, delta: -1, owner: interval.owner });
  }
  events.sort((left, right) => left.at - right.at || left.delta - right.delta);

  const unowned: QueueTimeRange[] = [];
  const overlaps: QueueOverlapRange[] = [];
  const active = new Set<string>();
  let maxOwners = 0;
  let prevAt = window.startMs;
  let index = 0;

  const recordSegment = (startMs: number, endMs: number): void => {
    if (startMs >= endMs) return;
    if (active.size > maxOwners) maxOwners = active.size;
    if (active.size === 0) {
      const prev = unowned[unowned.length - 1];
      if (prev && prev.endMs === startMs) {
        unowned[unowned.length - 1] = { startMs: prev.startMs, endMs };
      } else {
        unowned.push({ startMs, endMs });
      }
    } else if (active.size > 1) {
      const owners = [...active].sort(compareStrings);
      const prev = overlaps[overlaps.length - 1];
      if (prev && prev.endMs === startMs && ownersEqual(prev.owners, owners)) {
        overlaps[overlaps.length - 1] = { startMs: prev.startMs, endMs, owners: prev.owners };
      } else {
        overlaps.push({ startMs, endMs, owners });
      }
    }
  };

  while (index < events.length) {
    const at = events[index]!.at;
    recordSegment(prevAt, at);
    while (index < events.length && events[index]!.at === at) {
      const event = events[index]!;
      if (event.delta === 1) {
        active.add(event.owner);
      } else {
        active.delete(event.owner);
      }
      index++;
    }
    prevAt = at;
  }
  recordSegment(prevAt, window.endMs);

  return { mergedIntervals, unowned, overlaps, maxOwners };
}

function subtractRanges<T extends QueueTimeRange>(
  headRanges: readonly T[],
  baseRanges: readonly QueueTimeRange[],
): T[] {
  const result: T[] = [];
  let baseIndex = 0;

  for (const head of headRanges) {
    let cursor = head.startMs;
    while (baseIndex < baseRanges.length && baseRanges[baseIndex]!.endMs <= cursor) {
      baseIndex++;
    }

    let scan = baseIndex;
    while (scan < baseRanges.length && baseRanges[scan]!.startMs < head.endMs) {
      const base = baseRanges[scan]!;
      if (base.startMs > cursor) {
        result.push({ ...head, startMs: cursor, endMs: base.startMs });
      }
      if (base.endMs >= head.endMs) {
        cursor = head.endMs;
        break;
      }
      if (base.endMs > cursor) {
        cursor = base.endMs;
      }
      scan++;
    }

    if (cursor < head.endMs) {
      result.push({ ...head, startMs: cursor, endMs: head.endMs });
    }
  }

  return result;
}

function sumDuration(ranges: readonly QueueTimeRange[]): number {
  let total = 0;
  for (const range of ranges) {
    total += range.endMs - range.startMs;
  }
  return total;
}

function emptySummary() {
  return {
    newUnownedMs: 0,
    newOverlapMs: 0,
    headUnownedMs: 0,
    headOverlapMs: 0,
    maxHeadOwners: 0,
  };
}

/**
 * Assess declared per-partition consumer ownership intervals across base and head revisions
 * within a finite caller-provided timeline window using an event-sweep algorithm.
 */
export function assessQueuePartitionRebalanceOverlap(
  input: unknown,
): QueuePartitionRebalanceOverlapObservation {
  if (!isRecord(input)) invalid('input must be an object');
  assertExactKeys(input, ['window', 'base', 'head'], 'input');

  const window = parseSafeRange(input.window, 'window');
  const intervalCounter = { total: 0 };
  const base = parseSnapshot(input.base, 'base', intervalCounter);
  const head = parseSnapshot(input.head, 'head', intervalCounter);

  if (base.queue.scope !== head.queue.scope || base.queue.name !== head.queue.name) {
    invalid('base and head queue identity must match');
  }

  if (
    base.ownershipMode !== 'single-active-consumer' ||
    head.ownershipMode !== 'single-active-consumer'
  ) {
    return {
      queue: head.queue,
      baseRevision: base.revision,
      headRevision: head.revision,
      window,
      ownershipMode: { base: base.ownershipMode, head: head.ownershipMode },
      status: 'not-applicable',
      partitions: [],
      regressionPartitionIds: [],
      incompletePartitionIds: [],
      evidenceLevel: 'model_inferred',
      explanation:
        'Ownership analysis applies only when both revisions explicitly declare single-active-consumer mode. No claims are made about actual message delivery or broker behavior.',
    };
  }

  const partitionIds = [
    ...new Set([...base.partitionsById.keys(), ...head.partitionsById.keys()]),
  ].sort(compareStrings);

  const partitions: QueuePartitionHandoffAssessment[] = [];
  const regressionPartitionIds: string[] = [];
  const incompletePartitionIds: string[] = [];

  for (const partitionId of partitionIds) {
    const basePartition = base.partitionsById.get(partitionId);
    const headPartition = head.partitionsById.get(partitionId);

    const scheduleCoverage: QueuePartitionHandoffAssessment['scheduleCoverage'] = !basePartition
      ? 'missing-in-base'
      : !headPartition
        ? 'missing-in-head'
        : basePartition.schedule === 'partial' && headPartition.schedule === 'partial'
          ? 'partial-both'
          : basePartition.schedule === 'partial'
            ? 'partial-base'
            : headPartition.schedule === 'partial'
              ? 'partial-head'
              : 'complete';

    if (scheduleCoverage !== 'complete') {
      incompletePartitionIds.push(partitionId);
      partitions.push({
        partitionId,
        status: 'incomplete-schedule',
        scheduleCoverage,
        baseMergedIntervals: basePartition
          ? mergeIntervalsByOwner(basePartition.intervals, window)
          : [],
        headMergedIntervals: headPartition
          ? mergeIntervalsByOwner(headPartition.intervals, window)
          : [],
        baseUnowned: [],
        headUnowned: [],
        baseOverlaps: [],
        headOverlaps: [],
        newUnowned: [],
        newOverlaps: [],
        summary: emptySummary(),
      });
      continue;
    }

    const baseAnalysis = analyzeTimeline(basePartition!.intervals, window);
    const headAnalysis = analyzeTimeline(headPartition!.intervals, window);
    const newUnowned = subtractRanges(headAnalysis.unowned, baseAnalysis.unowned);
    const newOverlaps = subtractRanges(headAnalysis.overlaps, baseAnalysis.overlaps);

    const hasRegression = newUnowned.length > 0 || newOverlaps.length > 0;
    const hasHeadDefect = headAnalysis.unowned.length > 0 || headAnalysis.overlaps.length > 0;
    const status: QueuePartitionHandoffAssessment['status'] = hasRegression
      ? 'regression'
      : hasHeadDefect
        ? 'pre-existing-only'
        : 'clean';

    if (hasRegression) regressionPartitionIds.push(partitionId);

    partitions.push({
      partitionId,
      status,
      scheduleCoverage,
      baseMergedIntervals: baseAnalysis.mergedIntervals,
      headMergedIntervals: headAnalysis.mergedIntervals,
      baseUnowned: baseAnalysis.unowned,
      headUnowned: headAnalysis.unowned,
      baseOverlaps: baseAnalysis.overlaps,
      headOverlaps: headAnalysis.overlaps,
      newUnowned,
      newOverlaps,
      summary: {
        newUnownedMs: sumDuration(newUnowned),
        newOverlapMs: sumDuration(newOverlaps),
        headUnownedMs: sumDuration(headAnalysis.unowned),
        headOverlapMs: sumDuration(headAnalysis.overlaps),
        maxHeadOwners: headAnalysis.maxOwners,
      },
    });
  }

  return {
    queue: head.queue,
    baseRevision: base.revision,
    headRevision: head.revision,
    window,
    ownershipMode: { base: base.ownershipMode, head: head.ownershipMode },
    status: 'assessed',
    partitions,
    regressionPartitionIds,
    incompletePartitionIds,
    evidenceLevel: 'model_inferred',
    explanation:
      regressionPartitionIds.length > 0
        ? 'Declared single-active-consumer schedules introduce unowned intervals or overlapping owners in the handoff window; this is a model-inferred schedule comparison, not observed message delivery or broker behavior.'
        : 'No newly introduced unowned intervals or overlapping owners were found across complete declared schedules; this does not prove actual message delivery, ordering, or broker behavior.',
  };
}
