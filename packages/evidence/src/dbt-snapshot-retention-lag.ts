/** Offline check that dbt snapshot collection gaps fit their upstream retention windows. */
export const DBT_SNAPSHOT_RETENTION_LAG_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const ID_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./-]{0,511}$/;
const FILE_PATTERN = /^[A-Za-z0-9_./-]{1,256}$/;
const FIXED_UNITS = {
  millisecond: 1n,
  second: 1_000n,
  minute: 60_000n,
  hour: 3_600_000n,
  day: 86_400_000n,
  week: 604_800_000n,
} as const;
const CALENDAR_UNITS = ['month', 'year'] as const;

type FixedUnit = keyof typeof FIXED_UNITS;
type CalendarUnit = (typeof CALENDAR_UNITS)[number];
export type DbtSnapshotRetentionDuration = {
  readonly value: number;
  readonly unit: FixedUnit | CalendarUnit;
};

export interface DbtSnapshotRetentionSourceLocation {
  readonly file: string;
  readonly line: number;
}

export interface DbtSnapshotRetentionSnapshot {
  readonly unique_id: string;
  readonly max_collection_gap: DbtSnapshotRetentionDuration | null;
  readonly dynamic_schedule: boolean;
  /** Exact dbt source unique_ids this snapshot reads from. */
  readonly source_ids: readonly string[];
  readonly source: DbtSnapshotRetentionSourceLocation;
}

export interface DbtSnapshotRetentionSource {
  readonly unique_id: string;
  readonly retention: DbtSnapshotRetentionDuration | null;
  readonly source: DbtSnapshotRetentionSourceLocation;
}

export interface DbtSnapshotRetentionLagInput {
  readonly snapshots: readonly DbtSnapshotRetentionSnapshot[];
  readonly sources: readonly DbtSnapshotRetentionSource[];
}

export type DbtSnapshotRetentionLagStatus = 'fits' | 'boundary' | 'exceeds' | 'inconclusive';

export interface DbtSnapshotRetentionLagAssessment {
  readonly snapshot_id: string;
  readonly source_id: string | null;
  readonly status: DbtSnapshotRetentionLagStatus;
  readonly snapshot_gap: DbtSnapshotRetentionDuration | null;
  readonly source_retention: DbtSnapshotRetentionDuration | null;
  /** Positive only for a definite excess, in exact milliseconds. */
  readonly deficit_milliseconds: string | null;
  readonly snapshot_source: DbtSnapshotRetentionSourceLocation;
  readonly upstream_source: DbtSnapshotRetentionSourceLocation | null;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSnapshotRetentionLagReport {
  readonly validatorVersion: typeof DBT_SNAPSHOT_RETENTION_LAG_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly DbtSnapshotRetentionLagAssessment[];
}

const fail = (): never => {
  throw new Error('invalid dbt snapshot retention-lag input');
};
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
const validLocation = (value: unknown): value is DbtSnapshotRetentionSourceLocation =>
  record(value) &&
  typeof value.file === 'string' &&
  FILE_PATTERN.test(value.file) &&
  Number.isSafeInteger(value.line) &&
  (value.line as number) >= 1;
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function normalizeDuration(value: unknown): DbtSnapshotRetentionDuration | null {
  if (value === null) return null;
  if (
    !record(value) ||
    !Number.isSafeInteger(value.value) ||
    (value.value as number) < 0 ||
    typeof value.unit !== 'string' ||
    ![...Object.keys(FIXED_UNITS), ...CALENDAR_UNITS].includes(value.unit)
  )
    fail();
  const duration = value as Record<string, unknown>;
  return { value: duration.value as number, unit: duration.unit as FixedUnit | CalendarUnit };
}

function normalizeInput(value: unknown): {
  snapshots: DbtSnapshotRetentionSnapshot[];
  sources: Map<string, DbtSnapshotRetentionSource>;
} {
  if (!record(value) || !dense(value.snapshots) || !dense(value.sources)) fail();
  const input = value as Record<string, unknown>;
  const rawSnapshots = input.snapshots as readonly unknown[];
  const rawSources = input.sources as readonly unknown[];
  if (rawSnapshots.length > ITEM_LIMIT || rawSources.length > ITEM_LIMIT) fail();
  const snapshots: DbtSnapshotRetentionSnapshot[] = [];
  const snapshotIds = new Set<string>();
  for (const raw of rawSnapshots) {
    if (
      !record(raw) ||
      !validId(raw.unique_id) ||
      typeof raw.dynamic_schedule !== 'boolean' ||
      !dense(raw.source_ids) ||
      raw.source_ids.length > ITEM_LIMIT ||
      !validLocation(raw.source) ||
      snapshotIds.has(raw.unique_id)
    )
      fail();
    const snapshotRecord = raw as Record<string, unknown>;
    const sourceIds = snapshotRecord.source_ids as unknown[];
    if (sourceIds.some((id) => !validId(id)) || new Set(sourceIds).size !== sourceIds.length)
      fail();
    snapshotIds.add(snapshotRecord.unique_id as string);
    snapshots.push({
      unique_id: snapshotRecord.unique_id as string,
      max_collection_gap: normalizeDuration(snapshotRecord.max_collection_gap),
      dynamic_schedule: snapshotRecord.dynamic_schedule as boolean,
      source_ids: [...(sourceIds as string[])],
      source: {
        file: (snapshotRecord.source as Record<string, unknown>).file as string,
        line: (snapshotRecord.source as Record<string, unknown>).line as number,
      },
    });
  }
  const sources = new Map<string, DbtSnapshotRetentionSource>();
  for (const raw of rawSources) {
    if (
      !record(raw) ||
      !validId(raw.unique_id) ||
      !validLocation(raw.source) ||
      sources.has(raw.unique_id)
    )
      fail();
    const sourceRecord = raw as Record<string, unknown>;
    sources.set(sourceRecord.unique_id as string, {
      unique_id: sourceRecord.unique_id as string,
      retention: normalizeDuration(sourceRecord.retention),
      source: {
        file: (sourceRecord.source as Record<string, unknown>).file as string,
        line: (sourceRecord.source as Record<string, unknown>).line as number,
      },
    });
  }
  return { snapshots, sources };
}

function milliseconds(duration: DbtSnapshotRetentionDuration): bigint | null {
  if (CALENDAR_UNITS.some((unit) => unit === duration.unit)) return null;
  return BigInt(duration.value) * FIXED_UNITS[duration.unit as FixedUnit];
}

/** Compares each declared snapshot collection gap with each explicitly named upstream source. */
export function reviewDbtSnapshotRetentionLag(
  input: DbtSnapshotRetentionLagInput,
): DbtSnapshotRetentionLagReport {
  const { snapshots, sources } = normalizeInput(input);
  const assessments: DbtSnapshotRetentionLagAssessment[] = [];
  for (const snapshot of snapshots.sort((a, b) => compareText(a.unique_id, b.unique_id))) {
    const sourceIds = [...snapshot.source_ids].sort(compareText);
    if (sourceIds.length === 0) {
      assessments.push({
        snapshot_id: snapshot.unique_id,
        source_id: null,
        status: 'inconclusive',
        snapshot_gap: snapshot.max_collection_gap,
        source_retention: null,
        deficit_milliseconds: null,
        snapshot_source: { ...snapshot.source },
        upstream_source: null,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    for (const sourceId of sourceIds) {
      const upstream = sources.get(sourceId);
      const gap = snapshot.max_collection_gap;
      const retention = upstream?.retention ?? null;
      let status: DbtSnapshotRetentionLagStatus = 'inconclusive';
      let deficit: string | null = null;
      const gapMs = gap ? milliseconds(gap) : null;
      const retentionMs = retention ? milliseconds(retention) : null;
      if (!snapshot.dynamic_schedule && gapMs !== null && retentionMs !== null) {
        if (gapMs < retentionMs) status = 'fits';
        else if (gapMs === retentionMs) status = 'boundary';
        else {
          status = 'exceeds';
          deficit = (gapMs - retentionMs).toString();
        }
      }
      assessments.push({
        snapshot_id: snapshot.unique_id,
        source_id: sourceId,
        status,
        snapshot_gap: gap,
        source_retention: retention,
        deficit_milliseconds: deficit,
        snapshot_source: { ...snapshot.source },
        upstream_source: upstream ? { ...upstream.source } : null,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return {
    validatorVersion: DBT_SNAPSHOT_RETENTION_LAG_VERSION,
    evidenceLevel: 'model_inferred',
    assessments,
  };
}
