/** Offline daily-bucket comparison over caller-normalized restic snapshot history. */
export const RESTIC_RETENTION_TIMEZONE_BUCKETS_VERSION = '1.0.0';

const SNAPSHOT_LIMIT = 10_000;

export interface ResticRetentionTimezoneSnapshot {
  readonly id: string;
  /** Stable caller-resolved retention group shared by both configurations. */
  readonly groupId: string;
  /** RFC 3339 instant with an explicit UTC offset. */
  readonly timestamp: string;
  /** Caller-resolved local calendar day for each configuration. */
  readonly beforeDayKey: string;
  readonly afterDayKey: string;
}
export interface ResticRetentionTimezoneBucketsInput {
  readonly historyComplete: boolean;
  readonly snapshots: readonly ResticRetentionTimezoneSnapshot[];
}
export interface ResticRetentionTimezoneSelection {
  readonly groupId: string;
  readonly dayKey: string;
  readonly snapshotId: string;
  readonly timestamp: string;
}
export interface ResticRetentionTimezoneAmbiguity {
  readonly groupId: string;
  readonly dayKey: string;
  readonly snapshotIds: readonly string[];
  readonly timestamp: string;
  readonly evidenceLevel: 'model_inferred';
}
export interface ResticRetentionTimezoneDisplacement {
  readonly groupId: string;
  readonly snapshotId: string;
  readonly beforeDayKey: string;
  readonly afterDayKey: string;
  readonly timestamp: string;
  readonly replacementSnapshotId?: string;
  readonly replacementTimestamp?: string;
  readonly certainty: 'observed' | 'incomplete-history' | 'ambiguous-after-bucket';
  readonly evidenceLevel: 'model_inferred';
}
export interface ResticRetentionTimezoneBucketsReport {
  readonly checkerVersion: typeof RESTIC_RETENTION_TIMEZONE_BUCKETS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly historyComplete: boolean;
  readonly beforeSelections: readonly ResticRetentionTimezoneSelection[];
  readonly afterSelections: readonly ResticRetentionTimezoneSelection[];
  readonly ambiguities: readonly ResticRetentionTimezoneAmbiguity[];
  readonly displaced: readonly ResticRetentionTimezoneDisplacement[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Day keys are caller-resolved local calendar labels; this helper does not choose a timezone, interpret daylight-saving rules, or parse retention configuration.',
  'The comparison models only the daily rule over the supplied unchanged synthetic snapshot history and stable caller-resolved groups.',
  'Incomplete history and timestamp ties prevent a definitive daily representative comparison where noted.',
  'No restic command or repository is accessed. Findings do not establish actual pruning, snapshot availability, integrity, or restore success; all evidence is model_inferred.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function dense(value: unknown): value is readonly unknown[] {
  return Array.isArray(value) && value.every((_, index) => index in value);
}
function label(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:@+-]{0,127}$/.test(value);
}
function dayKey(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function instant(value: unknown): bigint | undefined {
  if (typeof value !== 'string') return undefined;
  const match =
    /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(
      value,
    );
  if (
    !match ||
    !dayKey(match[1]) ||
    Number(match[2]) > 23 ||
    Number(match[3]) > 59 ||
    Number(match[4]) > 59
  )
    return undefined;
  if (match[7] !== undefined && (Number(match[8]) > 23 || Number(match[9]) > 59)) return undefined;
  const base = Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}${match[6]}`);
  if (!Number.isFinite(base)) return undefined;
  const fraction = BigInt((match[5] ?? '').padEnd(9, '0') || '0');
  return BigInt(base) * 1_000_000n + fraction;
}
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function bucketKey(groupId: string, day: string): string {
  return JSON.stringify([groupId, day]);
}

/** Compare daily representatives using exact instants and explicit local day keys. */
export function compareResticRetentionTimezoneBuckets(
  input: ResticRetentionTimezoneBucketsInput,
): ResticRetentionTimezoneBucketsReport {
  if (
    !isRecord(input) ||
    typeof input.historyComplete !== 'boolean' ||
    !dense(input.snapshots) ||
    input.snapshots.length > SNAPSHOT_LIMIT
  )
    fail();

  const ids = new Set<string>();
  const normalized = input.snapshots.map((raw) => {
    if (
      !isRecord(raw) ||
      !label(raw.id) ||
      !label(raw.groupId) ||
      instant(raw.timestamp) === undefined ||
      !dayKey(raw.beforeDayKey) ||
      !dayKey(raw.afterDayKey) ||
      ids.has(raw.id)
    )
      fail();
    ids.add(raw.id);
    return {
      id: raw.id,
      groupId: raw.groupId,
      timestamp: raw.timestamp,
      instant: instant(raw.timestamp)!,
      beforeDayKey: raw.beforeDayKey,
      afterDayKey: raw.afterDayKey,
    };
  });

  const ambiguities: ResticRetentionTimezoneAmbiguity[] = [];
  const select = (side: 'before' | 'after'): ResticRetentionTimezoneSelection[] => {
    const buckets = new Map<string, typeof normalized>();
    for (const snapshot of normalized) {
      const day = side === 'before' ? snapshot.beforeDayKey : snapshot.afterDayKey;
      const key = bucketKey(snapshot.groupId, day);
      const bucket = buckets.get(key) ?? [];
      bucket.push(snapshot);
      buckets.set(key, bucket);
    }
    const selections: ResticRetentionTimezoneSelection[] = [];
    for (const [key, bucket] of buckets) {
      const latest = bucket.reduce(
        (max, item) => (item.instant > max ? item.instant : max),
        bucket[0]!.instant,
      );
      const tied = bucket
        .filter((item) => item.instant === latest)
        .sort((a, b) => compare(a.id, b.id));
      const [groupId, dayKeyValue] = JSON.parse(key) as [string, string];
      if (tied.length > 1) {
        ambiguities.push({
          groupId,
          dayKey: dayKeyValue,
          snapshotIds: tied.map((item) => item.id),
          timestamp: tied[0]!.timestamp,
          evidenceLevel: 'model_inferred',
        });
      } else {
        const item = tied[0]!;
        selections.push({
          groupId,
          dayKey: dayKeyValue,
          snapshotId: item.id,
          timestamp: item.timestamp,
        });
      }
    }
    return selections.sort((a, b) => compare(a.groupId, b.groupId) || compare(a.dayKey, b.dayKey));
  };

  const beforeSelections = select('before');
  const afterSelections = select('after');
  const afterSelectedIds = new Set(afterSelections.map((item) => item.snapshotId));
  const afterAmbiguous = new Set(
    ambiguities.filter((item) => item.dayKey).map((item) => bucketKey(item.groupId, item.dayKey)),
  );
  const afterByBucket = new Map(
    afterSelections.map((item) => [bucketKey(item.groupId, item.dayKey), item]),
  );
  const snapshotById = new Map(normalized.map((item) => [item.id, item]));
  const displaced = beforeSelections
    .filter((selected) => !afterSelectedIds.has(selected.snapshotId))
    .map((selected): ResticRetentionTimezoneDisplacement => {
      const item = snapshotById.get(selected.snapshotId)!;
      const key = bucketKey(item.groupId, item.afterDayKey);
      const replacement = afterByBucket.get(key);
      return {
        groupId: item.groupId,
        snapshotId: item.id,
        beforeDayKey: item.beforeDayKey,
        afterDayKey: item.afterDayKey,
        timestamp: item.timestamp,
        ...(replacement === undefined
          ? {}
          : {
              replacementSnapshotId: replacement.snapshotId,
              replacementTimestamp: replacement.timestamp,
            }),
        certainty: afterAmbiguous.has(key)
          ? 'ambiguous-after-bucket'
          : !input.historyComplete
            ? 'incomplete-history'
            : 'observed',
        evidenceLevel: 'model_inferred',
      };
    });

  ambiguities.sort((a, b) => compare(a.groupId, b.groupId) || compare(a.dayKey, b.dayKey));
  return {
    checkerVersion: RESTIC_RETENTION_TIMEZONE_BUCKETS_VERSION,
    evidenceLevel: 'model_inferred',
    historyComplete: input.historyComplete,
    beforeSelections,
    afterSelections,
    ambiguities,
    displaced,
    limitations: [...LIMITATIONS],
  };
}
