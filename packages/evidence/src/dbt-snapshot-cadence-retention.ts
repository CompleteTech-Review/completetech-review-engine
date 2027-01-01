import { type DbtSnapshotDeletionSource } from './dbt-snapshot-deletion-coverage.js';

/** Offline comparison of planned dbt snapshot read schedules against source tombstone lifetimes. */
export const DBT_SNAPSHOT_CADENCE_RETENTION_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const ID_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./-]{0,511}$/;
const FILE_PATTERN = /^[A-Za-z0-9_./-]{1,256}$/;
const BOUNDARIES = ['exclusive', 'inclusive'] as const;

/**
 * Whether a consecutive gap equal to the supplied tombstone lifetime counts as expired.
 * - `exclusive`: gap > lifetimeMs expires (exact equality remains covered)
 * - `inclusive`: gap >= lifetimeMs expires (exact equality is exposed)
 */
export type DbtTombstoneExpiryBoundary = (typeof BOUNDARIES)[number];

export interface DbtSnapshotCadenceInterval {
  readonly startMs: number;
  readonly endMs: number;
}

export interface DbtTombstoneLifetimePolicy {
  readonly sourceId: string;
  /** Positive safe integer lifetime in milliseconds; null or undefined means unspecified. */
  readonly lifetimeMs?: number | null;
  /** Stated boundary comparison semantics; null or undefined means unspecified. */
  readonly expiryBoundary?: DbtTombstoneExpiryBoundary | null;
  readonly source: DbtSnapshotDeletionSource;
}

export interface DbtSnapshotCadenceNode {
  readonly unique_id: string;
  readonly enabled: boolean;
  /** Explicit resolved source identity; null or undefined means the source link is unknown. */
  readonly sourceId?: string | null;
  /** Whether the snapshot declares a dependency on reading source tombstones. */
  readonly readsTombstones: boolean;
  readonly source: DbtSnapshotDeletionSource;
}

export interface DbtSnapshotReadSchedule {
  readonly snapshotId: string;
  /** False means the schedule may be incomplete and cannot prove absence of gaps. */
  readonly complete: boolean;
  /** Bounded scheduled read instants (epoch ms, safe integers) within the declared interval. */
  readonly readInstantsMs: readonly number[];
  readonly source: DbtSnapshotDeletionSource;
}

export interface DbtSnapshotCadenceState {
  readonly nodes: readonly DbtSnapshotCadenceNode[];
  readonly schedules: readonly DbtSnapshotReadSchedule[];
}

export interface DbtSnapshotCadenceRetentionInput {
  readonly interval: DbtSnapshotCadenceInterval;
  readonly tombstoneLifetimes: readonly DbtTombstoneLifetimePolicy[];
  readonly before: DbtSnapshotCadenceState;
  readonly after: DbtSnapshotCadenceState;
}

export interface DbtSnapshotCadenceGap {
  readonly previousReadMs: number;
  readonly nextReadMs: number;
  readonly gapMs: number;
  readonly lifetimeMs: number;
  readonly expiryBoundary: DbtTombstoneExpiryBoundary;
}

export type DbtSnapshotCadenceRetentionStatus =
  | 'newly-exposed-gap'
  | 'existing-gap'
  | 'gap-resolved'
  | 'no-gap'
  | 'disabled'
  | 'no-tombstone-dependency'
  | 'uncertain';

export type DbtSnapshotCadenceUncertaintyReason =
  | 'missing-schedule'
  | 'incomplete-schedule'
  | 'missing-endpoints'
  | 'unknown-source-link'
  | 'missing-tombstone-lifetime'
  | 'unspecified-lifetime-semantics'
  | 'source-changed';

export interface DbtSnapshotCadenceRetentionAssessment {
  readonly snapshotId: string;
  readonly sourceId: string | null;
  readonly status: DbtSnapshotCadenceRetentionStatus;
  readonly uncertaintyReasons: readonly DbtSnapshotCadenceUncertaintyReason[];
  readonly lifetimeMs: number | null;
  readonly expiryBoundary: DbtTombstoneExpiryBoundary | null;
  readonly newlyExposedGaps: readonly DbtSnapshotCadenceGap[];
  readonly beforeSnapshotSource: DbtSnapshotDeletionSource;
  readonly afterSnapshotSource: DbtSnapshotDeletionSource;
  readonly beforeScheduleSource: DbtSnapshotDeletionSource | null;
  readonly afterScheduleSource: DbtSnapshotDeletionSource | null;
  readonly lifetimeSource: DbtSnapshotDeletionSource | null;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSnapshotCadenceRetentionReport {
  readonly validatorVersion: typeof DBT_SNAPSHOT_CADENCE_RETENTION_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly interval: DbtSnapshotCadenceInterval;
  readonly assessments: readonly DbtSnapshotCadenceRetentionAssessment[];
}

const fail = (): never => {
  throw new Error('invalid normalized input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const dense = (value: unknown): value is readonly unknown[] => {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index++) if (!(index in value)) return false;
  return true;
};
const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  ID_PATTERN.test(value) &&
  !value.split('/').some((part) => !part || part === '.' || part === '..');
const validSource = (value: unknown): value is DbtSnapshotDeletionSource =>
  record(value) &&
  typeof value.file === 'string' &&
  FILE_PATTERN.test(value.file) &&
  Number.isSafeInteger(value.line) &&
  (value.line as number) >= 1;
const validBoundary = (value: unknown): value is DbtTombstoneExpiryBoundary =>
  typeof value === 'string' && BOUNDARIES.some((boundary) => boundary === value);

function normalizeInterval(value: unknown): DbtSnapshotCadenceInterval {
  if (
    !record(value) ||
    !Number.isSafeInteger(value.startMs) ||
    !Number.isSafeInteger(value.endMs) ||
    (value.startMs as number) < 0 ||
    (value.startMs as number) >= (value.endMs as number)
  )
    fail();
  return {
    startMs: (value as Record<string, unknown>).startMs as number,
    endMs: (value as Record<string, unknown>).endMs as number,
  };
}

function normalizeLifetimes(value: unknown): Map<string, DbtTombstoneLifetimePolicy> {
  if (!dense(value) || value.length > ITEM_LIMIT) fail();
  const policies = new Map<string, DbtTombstoneLifetimePolicy>();
  for (const item of value as readonly unknown[]) {
    if (
      !record(item) ||
      !validId(item.sourceId) ||
      policies.has(item.sourceId) ||
      !validSource(item.source) ||
      (item.lifetimeMs !== undefined &&
        item.lifetimeMs !== null &&
        (!Number.isSafeInteger(item.lifetimeMs) || (item.lifetimeMs as number) <= 0)) ||
      (item.expiryBoundary !== undefined &&
        item.expiryBoundary !== null &&
        !validBoundary(item.expiryBoundary))
    )
      fail();
    const candidate = item as Record<string, unknown>;
    const sourceId = candidate.sourceId as string;
    const source = candidate.source as DbtSnapshotDeletionSource;
    policies.set(sourceId, {
      sourceId,
      ...(candidate.lifetimeMs !== undefined
        ? { lifetimeMs: candidate.lifetimeMs as number | null }
        : {}),
      ...(candidate.expiryBoundary !== undefined
        ? { expiryBoundary: candidate.expiryBoundary as DbtTombstoneExpiryBoundary | null }
        : {}),
      source: { file: source.file, line: source.line },
    });
  }
  return policies;
}

function normalizeState(
  value: unknown,
  interval: DbtSnapshotCadenceInterval,
): {
  nodes: Map<string, DbtSnapshotCadenceNode>;
  schedules: Map<string, DbtSnapshotReadSchedule>;
} {
  if (!record(value) || !dense(value.nodes) || !dense(value.schedules)) fail();
  const state = value as Record<string, unknown>;
  const rawNodes = state.nodes as readonly unknown[];
  const rawSchedules = state.schedules as readonly unknown[];
  if (rawNodes.length > ITEM_LIMIT || rawSchedules.length > ITEM_LIMIT) fail();

  const nodes = new Map<string, DbtSnapshotCadenceNode>();
  for (const item of rawNodes) {
    if (
      !record(item) ||
      !validId(item.unique_id) ||
      nodes.has(item.unique_id) ||
      typeof item.enabled !== 'boolean' ||
      typeof item.readsTombstones !== 'boolean' ||
      (item.sourceId !== undefined && item.sourceId !== null && !validId(item.sourceId)) ||
      !validSource(item.source)
    )
      fail();
    const candidate = item as Record<string, unknown>;
    const uniqueId = candidate.unique_id as string;
    const source = candidate.source as DbtSnapshotDeletionSource;
    nodes.set(uniqueId, {
      unique_id: uniqueId,
      enabled: candidate.enabled as boolean,
      ...(candidate.sourceId !== undefined
        ? { sourceId: candidate.sourceId as string | null }
        : {}),
      readsTombstones: candidate.readsTombstones as boolean,
      source: { file: source.file, line: source.line },
    });
  }

  const schedules = new Map<string, DbtSnapshotReadSchedule>();
  for (const item of rawSchedules) {
    if (
      !record(item) ||
      !validId(item.snapshotId) ||
      schedules.has(item.snapshotId) ||
      typeof item.complete !== 'boolean' ||
      !dense(item.readInstantsMs) ||
      item.readInstantsMs.length > ITEM_LIMIT ||
      !validSource(item.source)
    )
      fail();
    const candidate = item as Record<string, unknown>;
    const instants: number[] = [];
    for (const instant of candidate.readInstantsMs as readonly unknown[]) {
      if (
        !Number.isSafeInteger(instant) ||
        (instant as number) < interval.startMs ||
        (instant as number) > interval.endMs
      )
        fail();
      instants.push(instant as number);
    }
    const sortedUnique = [...new Set(instants)].sort((a, b) => a - b);
    const snapshotId = candidate.snapshotId as string;
    const source = candidate.source as DbtSnapshotDeletionSource;
    schedules.set(snapshotId, {
      snapshotId,
      complete: candidate.complete as boolean,
      readInstantsMs: sortedUnique,
      source: { file: source.file, line: source.line },
    });
  }

  return { nodes, schedules };
}

const hasEndpoints = (
  schedule: DbtSnapshotReadSchedule,
  interval: DbtSnapshotCadenceInterval,
): boolean =>
  schedule.readInstantsMs.length >= 2 &&
  schedule.readInstantsMs[0] === interval.startMs &&
  schedule.readInstantsMs[schedule.readInstantsMs.length - 1] === interval.endMs;

const isExpired = (
  gapMs: number,
  lifetimeMs: number,
  expiryBoundary: DbtTombstoneExpiryBoundary,
): boolean => (expiryBoundary === 'inclusive' ? gapMs >= lifetimeMs : gapMs > lifetimeMs);

function exposedGaps(
  schedule: DbtSnapshotReadSchedule,
  lifetimeMs: number,
  expiryBoundary: DbtTombstoneExpiryBoundary,
): DbtSnapshotCadenceGap[] {
  const gaps: DbtSnapshotCadenceGap[] = [];
  for (let index = 1; index < schedule.readInstantsMs.length; index++) {
    const previousReadMs = schedule.readInstantsMs[index - 1]!;
    const nextReadMs = schedule.readInstantsMs[index]!;
    const gapMs = nextReadMs - previousReadMs;
    if (isExpired(gapMs, lifetimeMs, expiryBoundary)) {
      gaps.push({ previousReadMs, nextReadMs, gapMs, lifetimeMs, expiryBoundary });
    }
  }
  return gaps;
}

/**
 * Compares consecutive planned read gaps of enabled dbt snapshots that declare a tombstone
 * dependency against supplied source tombstone lifetimes within a caller-declared interval.
 * Every assessment is `model_inferred` and makes no claims about actual data loss.
 */
export function reviewDbtSnapshotCadenceRetention(
  input: DbtSnapshotCadenceRetentionInput,
): DbtSnapshotCadenceRetentionReport {
  if (!record(input)) fail();
  const interval = normalizeInterval(input.interval);
  const lifetimes = normalizeLifetimes(input.tombstoneLifetimes);
  const before = normalizeState(input.before, interval);
  const after = normalizeState(input.after, interval);

  const ids = [...before.nodes.keys()].filter((id) => after.nodes.has(id)).sort(compareText);
  const assessments: DbtSnapshotCadenceRetentionAssessment[] = ids.map((snapshotId) => {
    const prior = before.nodes.get(snapshotId)!;
    const current = after.nodes.get(snapshotId)!;
    const beforeSchedule = before.schedules.get(snapshotId) ?? null;
    const afterSchedule = after.schedules.get(snapshotId) ?? null;
    const priorSourceId = prior.sourceId ?? null;
    const currentSourceId = current.sourceId ?? null;
    const stableSourceId =
      priorSourceId !== null && currentSourceId !== null && priorSourceId === currentSourceId
        ? currentSourceId
        : null;
    const policy = stableSourceId !== null ? (lifetimes.get(stableSourceId) ?? null) : null;

    const base = (
      status: DbtSnapshotCadenceRetentionStatus,
      uncertaintyReasons: readonly DbtSnapshotCadenceUncertaintyReason[] = [],
      newlyExposedGaps: readonly DbtSnapshotCadenceGap[] = [],
    ): DbtSnapshotCadenceRetentionAssessment => ({
      snapshotId,
      sourceId: stableSourceId ?? currentSourceId ?? priorSourceId,
      status,
      uncertaintyReasons: [...uncertaintyReasons].sort(compareText),
      lifetimeMs: policy?.lifetimeMs ?? null,
      expiryBoundary: policy?.expiryBoundary ?? null,
      newlyExposedGaps,
      beforeSnapshotSource: { ...prior.source },
      afterSnapshotSource: { ...current.source },
      beforeScheduleSource: beforeSchedule ? { ...beforeSchedule.source } : null,
      afterScheduleSource: afterSchedule ? { ...afterSchedule.source } : null,
      lifetimeSource: policy ? { ...policy.source } : null,
      evidenceLevel: 'model_inferred',
    });

    if (!prior.enabled || !current.enabled) return base('disabled');
    if (!prior.readsTombstones || !current.readsTombstones) return base('no-tombstone-dependency');

    const reasons = new Set<DbtSnapshotCadenceUncertaintyReason>();
    if (priorSourceId === null || currentSourceId === null) {
      reasons.add('unknown-source-link');
    } else if (priorSourceId !== currentSourceId) {
      reasons.add('source-changed');
    } else if (!policy) {
      reasons.add('missing-tombstone-lifetime');
    } else if (
      policy.lifetimeMs === undefined ||
      policy.lifetimeMs === null ||
      policy.expiryBoundary === undefined ||
      policy.expiryBoundary === null
    ) {
      reasons.add('unspecified-lifetime-semantics');
    }

    if (!beforeSchedule || !afterSchedule) {
      reasons.add('missing-schedule');
    }
    if (
      (beforeSchedule && !beforeSchedule.complete) ||
      (afterSchedule && !afterSchedule.complete)
    ) {
      reasons.add('incomplete-schedule');
    }
    if (
      (beforeSchedule && !hasEndpoints(beforeSchedule, interval)) ||
      (afterSchedule && !hasEndpoints(afterSchedule, interval))
    ) {
      reasons.add('missing-endpoints');
    }

    if (reasons.size > 0) return base('uncertain', [...reasons]);

    const lifetimeMs = policy!.lifetimeMs!;
    const expiryBoundary = policy!.expiryBoundary!;
    const beforeExposed = exposedGaps(beforeSchedule!, lifetimeMs, expiryBoundary);
    const afterExposed = exposedGaps(afterSchedule!, lifetimeMs, expiryBoundary);
    const priorKeys = new Set(
      beforeExposed.map((gap) => `${gap.previousReadMs}:${gap.nextReadMs}`),
    );
    const newlyExposed = afterExposed.filter(
      (gap) => !priorKeys.has(`${gap.previousReadMs}:${gap.nextReadMs}`),
    );

    let status: DbtSnapshotCadenceRetentionStatus;
    if (newlyExposed.length > 0) status = 'newly-exposed-gap';
    else if (afterExposed.length > 0) status = 'existing-gap';
    else if (beforeExposed.length > 0) status = 'gap-resolved';
    else status = 'no-gap';

    return base(status, [], newlyExposed);
  });

  return {
    validatorVersion: DBT_SNAPSHOT_CADENCE_RETENTION_VERSION,
    evidenceLevel: 'model_inferred',
    interval: { ...interval },
    assessments,
  };
}
