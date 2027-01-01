/** Offline comparison of caller-attested queue retry slot occupancy. */
export const QUEUE_RETRY_SLOT_OCCUPANCY_VERSION = '1.0.0';

const MAX_SNAPSHOTS = 1000;
const MAX_COHORTS = 1000;

export type OccupancyCount =
  { readonly kind: 'known'; readonly value: number } | { readonly kind: 'unknown' };

export interface DelayedRetryCohort {
  readonly id: string;
  readonly count: OccupancyCount;
  readonly holdsInFlightSlot: boolean;
}

export interface QueueRetrySlotSnapshot {
  readonly identity: string;
  readonly revision: string;
  readonly activeWorkerSlots: OccupancyCount;
  readonly delayedRetryCohorts: readonly DelayedRetryCohort[];
}

export interface QueueRetrySlotOccupancyInput {
  readonly capacity: number;
  readonly before: readonly QueueRetrySlotSnapshot[];
  readonly after: readonly QueueRetrySlotSnapshot[];
}

export interface QueueRetrySlotAssessment {
  readonly identity: string;
  readonly revision: string;
  readonly status: 'newly-exceeded' | 'fits' | 'already-exceeded' | 'unknown';
  readonly capacity: number;
  readonly demand?: string;
  readonly contributingCohorts?: readonly string[];
  readonly evidenceLevel: 'model_inferred';
  readonly validatorVersion: typeof QUEUE_RETRY_SLOT_OCCUPANCY_VERSION;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(`Invalid queue retry slot occupancy input: ${message}`);
}

function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function parseString(value: unknown, label: string): string {
  if (
    typeof value !== 'string' ||
    value.trim() !== value ||
    value.length < 1 ||
    value.length > 128
  ) {
    fail(`${label} must be a non-empty trimmed string up to 128 characters`);
  }
  return value;
}

function parseCount(value: unknown, label: string): OccupancyCount {
  if (!record(value) || typeof value.kind !== 'string') fail(`${label} must be a count object`);
  if (value.kind === 'unknown' && onlyKeys(value, ['kind'])) return { kind: 'unknown' };
  if (
    value.kind === 'known' &&
    onlyKeys(value, ['kind', 'value']) &&
    typeof value.value === 'number' &&
    Number.isSafeInteger(value.value) &&
    value.value >= 0
  )
    return { kind: 'known', value: value.value };
  fail(`${label} must be unknown or a non-negative safe integer`);
}

function parseSnapshots(value: unknown, label: string): QueueRetrySlotSnapshot[] {
  if (!Array.isArray(value) || value.length > MAX_SNAPSHOTS) {
    fail(`${label} must contain at most ${MAX_SNAPSHOTS} snapshots`);
  }
  const seen = new Set<string>();
  return value.map((item, index) => {
    if (
      !record(item) ||
      !onlyKeys(item, ['identity', 'revision', 'activeWorkerSlots', 'delayedRetryCohorts'])
    ) {
      fail(`${label}[${index}] has invalid fields`);
    }
    const identity = parseString(item.identity, `${label}[${index}].identity`);
    const revision = parseString(item.revision, `${label}[${index}].revision`);
    if (seen.has(identity)) fail(`${label} contains duplicate identity ${identity}`);
    seen.add(identity);
    const cohorts = item.delayedRetryCohorts;
    if (!Array.isArray(cohorts) || cohorts.length > MAX_COHORTS) {
      fail(`${label}[${index}].delayedRetryCohorts must contain at most ${MAX_COHORTS} cohorts`);
    }
    const cohortIds = new Set<string>();
    const delayedRetryCohorts = cohorts.map((cohort, cohortIndex): DelayedRetryCohort => {
      if (!record(cohort) || !onlyKeys(cohort, ['id', 'count', 'holdsInFlightSlot'])) {
        fail(`${label}[${index}].delayedRetryCohorts[${cohortIndex}] has invalid fields`);
      }
      const id = parseString(cohort.id, 'cohort.id');
      if (cohortIds.has(id)) fail(`${label}[${index}] contains duplicate cohort identity ${id}`);
      if (typeof cohort.holdsInFlightSlot !== 'boolean')
        fail('cohort.holdsInFlightSlot must be boolean');
      cohortIds.add(id);
      return {
        id,
        count: parseCount(cohort.count, 'cohort.count'),
        holdsInFlightSlot: cohort.holdsInFlightSlot,
      };
    });
    return {
      identity,
      revision,
      activeWorkerSlots: parseCount(item.activeWorkerSlots, 'activeWorkerSlots'),
      delayedRetryCohorts,
    };
  });
}

/** Compare caller-attested simultaneous snapshots; this makes no runtime or load claim. */
export function assessQueueRetrySlotOccupancy(input: QueueRetrySlotOccupancyInput): {
  readonly validatorVersion: typeof QUEUE_RETRY_SLOT_OCCUPANCY_VERSION;
  readonly assessments: readonly QueueRetrySlotAssessment[];
} {
  if (!record(input) || !onlyKeys(input, ['capacity', 'before', 'after']))
    fail('invalid top-level fields');
  if (
    typeof input.capacity !== 'number' ||
    !Number.isSafeInteger(input.capacity) ||
    input.capacity < 0
  ) {
    fail('capacity must be a non-negative safe integer');
  }
  const before = parseSnapshots(input.before, 'before');
  const after = parseSnapshots(input.after, 'after');
  const baseline = new Map(before.map((snapshot) => [snapshot.identity, snapshot]));
  const capacity = BigInt(input.capacity);
  const assessments = after.map((snapshot): QueueRetrySlotAssessment => {
    const counts = [
      snapshot.activeWorkerSlots,
      ...snapshot.delayedRetryCohorts
        .filter((cohort) => cohort.holdsInFlightSlot)
        .map((cohort) => cohort.count),
    ];
    const unresolved = counts.some((count) => count.kind === 'unknown');
    const knownCounts = counts.filter(
      (count): count is Extract<OccupancyCount, { readonly kind: 'known' }> =>
        count.kind === 'known',
    );
    const demand = unresolved
      ? undefined
      : knownCounts.reduce((sum, count) => sum + BigInt(count.value), 0n);
    const prior = baseline.get(snapshot.identity);
    const priorCounts = prior
      ? [
          prior.activeWorkerSlots,
          ...prior.delayedRetryCohorts
            .filter((cohort) => cohort.holdsInFlightSlot)
            .map((cohort) => cohort.count),
        ]
      : [];
    const knownPriorCounts = priorCounts.filter(
      (count): count is Extract<OccupancyCount, { readonly kind: 'known' }> =>
        count.kind === 'known',
    );
    const priorDemand =
      prior && knownPriorCounts.length === priorCounts.length
        ? knownPriorCounts.reduce((sum, count) => sum + BigInt(count.value), 0n)
        : undefined;
    const status: QueueRetrySlotAssessment['status'] =
      demand === undefined
        ? 'unknown'
        : demand <= capacity
          ? 'fits'
          : priorDemand !== undefined && priorDemand > capacity
            ? 'already-exceeded'
            : priorDemand !== undefined
              ? 'newly-exceeded'
              : 'unknown';
    const contributingCohorts = snapshot.delayedRetryCohorts
      .filter(
        (cohort) =>
          cohort.holdsInFlightSlot && cohort.count.kind === 'known' && cohort.count.value > 0,
      )
      .map((cohort) => cohort.id)
      .sort();
    return {
      identity: snapshot.identity,
      revision: snapshot.revision,
      status,
      capacity: input.capacity,
      ...(demand === undefined ? {} : { demand: demand.toString() }),
      ...(status === 'newly-exceeded' ? { contributingCohorts } : {}),
      evidenceLevel: 'model_inferred',
      validatorVersion: QUEUE_RETRY_SLOT_OCCUPANCY_VERSION,
    };
  });
  assessments.sort((a, b) => a.identity.localeCompare(b.identity));
  return { validatorVersion: QUEUE_RETRY_SLOT_OCCUPANCY_VERSION, assessments };
}
