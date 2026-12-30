/** Offline RecoveryGuard comparison of explicit Velero CSI snapshot class selections. */
export const VELERO_SNAPSHOT_CLASS_DRIFT_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const REF_LIMIT = 10000;

export interface VeleroSnapshotClassSelection {
  readonly volume: string;
  readonly className: string;
}

export interface VeleroSnapshotClassSource {
  readonly file: string;
  readonly line: number;
}

export interface VeleroSnapshotClassSchedule {
  readonly cluster: string;
  readonly namespace: string;
  readonly name: string;
  /** Only explicit per-volume class selections are compared. */
  readonly selections: readonly VeleroSnapshotClassSelection[];
  readonly evidenceComplete: boolean;
  readonly source: VeleroSnapshotClassSource;
}

export interface VeleroSnapshotClassInventory {
  readonly cluster: string;
  readonly complete: boolean;
  readonly classes: readonly { readonly name: string; readonly driver: string }[];
}

export interface VeleroSnapshotClassRevision {
  readonly revision: string;
  readonly schedules: readonly VeleroSnapshotClassSchedule[];
  readonly inventories: readonly VeleroSnapshotClassInventory[];
}

export interface VeleroSnapshotClassDriftInput {
  readonly baseline: VeleroSnapshotClassRevision;
  readonly current: VeleroSnapshotClassRevision;
}

export type VeleroSnapshotClassDriftOutcome = 'absent' | 'driver-changed' | 'unknown';
export type VeleroSnapshotClassDriftReason =
  'incomplete-inventory' | 'incomplete-source-evidence' | 'unresolved-baseline' | 'ambiguous-class';

export interface VeleroSnapshotClassDrift {
  readonly schedule: {
    readonly cluster: string;
    readonly namespace: string;
    readonly name: string;
  };
  readonly volume: string;
  readonly selectedClass: string;
  readonly outcome: VeleroSnapshotClassDriftOutcome;
  readonly baselineDriver?: string;
  readonly currentDriver?: string;
  readonly reason?: VeleroSnapshotClassDriftReason;
  readonly sources: readonly VeleroSnapshotClassSource[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroSnapshotClassDriftReport {
  readonly checkerVersion: typeof VELERO_SNAPSHOT_CLASS_DRIFT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly baselineRevision: string;
  readonly currentRevision: string;
  readonly drift: readonly VeleroSnapshotClassDrift[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Only explicit per-volume CSI snapshot class selections are compared; unselected volumes and provider defaults are not inferred.',
  'The caller supplies normalized schedules, source evidence, driver identities, inventories, and completeness assertions; none are authenticated here.',
  'Class configuration does not establish snapshot creation, backup success, data integrity, restore success, or recovery readiness.',
  'No cluster, Velero installation, CSI driver, or storage credential is accessed. All results remain model_inferred.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function dense(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
}
function id(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}
function key(...parts: string[]): string {
  return JSON.stringify(parts);
}
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function source(value: unknown): value is VeleroSnapshotClassSource {
  return (
    record(value) &&
    typeof value.file === 'string' &&
    /^[A-Za-z0-9_./-]{1,256}$/.test(value.file) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0
  );
}

/** Compare explicit snapshot class selections only where cluster, schedule, and volume match. */
export function reviewVeleroSnapshotClassDrift(
  input: VeleroSnapshotClassDriftInput,
): VeleroSnapshotClassDriftReport {
  if (!record(input)) fail();
  const normalizeRevision = (raw: unknown): VeleroSnapshotClassRevision => {
    if (
      !record(raw) ||
      !id(raw.revision) ||
      !dense(raw.schedules) ||
      raw.schedules.length > ITEM_LIMIT ||
      !dense(raw.inventories) ||
      raw.inventories.length > ITEM_LIMIT
    )
      fail();
    const inventories: VeleroSnapshotClassInventory[] = [];
    const inventoryClusters = new Set<string>();
    let refs = 0;
    for (const item of raw.inventories) {
      if (
        !record(item) ||
        !id(item.cluster) ||
        typeof item.complete !== 'boolean' ||
        !dense(item.classes)
      )
        fail();
      if (inventoryClusters.has(item.cluster) || item.classes.length > ITEM_LIMIT) fail();
      inventoryClusters.add(item.cluster);
      const classes: Array<{ name: string; driver: string }> = [];
      for (const klass of item.classes) {
        if (!record(klass) || !id(klass.name) || !id(klass.driver)) fail();
        classes.push({ name: klass.name, driver: klass.driver });
      }
      refs += classes.length;
      inventories.push({ cluster: item.cluster, complete: item.complete, classes });
    }
    const schedules: VeleroSnapshotClassSchedule[] = [];
    for (const item of raw.schedules) {
      if (
        !record(item) ||
        !id(item.cluster) ||
        !id(item.namespace) ||
        !id(item.name) ||
        typeof item.evidenceComplete !== 'boolean' ||
        !source(item.source) ||
        !dense(item.selections) ||
        item.selections.length > ITEM_LIMIT
      )
        fail();
      const selections: VeleroSnapshotClassSelection[] = [];
      const volumes = new Set<string>();
      for (const selected of item.selections) {
        if (!record(selected) || !id(selected.volume) || !id(selected.className)) fail();
        if (volumes.has(selected.volume)) fail();
        volumes.add(selected.volume);
        selections.push({ volume: selected.volume, className: selected.className });
      }
      refs += selections.length;
      schedules.push({
        cluster: item.cluster,
        namespace: item.namespace,
        name: item.name,
        selections,
        evidenceComplete: item.evidenceComplete,
        source: { file: item.source.file, line: item.source.line },
      });
    }
    if (refs > REF_LIMIT) fail();
    return { revision: raw.revision, schedules, inventories };
  };
  const baseline = normalizeRevision(input.baseline);
  const current = normalizeRevision(input.current);
  const inventoryByCluster = (revision: VeleroSnapshotClassRevision) =>
    new Map(revision.inventories.map((item) => [item.cluster, item]));
  const schedulesByKey = (revision: VeleroSnapshotClassRevision) => {
    const result = new Map<string, VeleroSnapshotClassSchedule>();
    for (const schedule of revision.schedules) {
      const scheduleKey = key(schedule.cluster, schedule.namespace, schedule.name);
      if (result.has(scheduleKey)) fail();
      result.set(scheduleKey, schedule);
    }
    return result;
  };
  const beforeSchedules = schedulesByKey(baseline);
  const beforeInventories = inventoryByCluster(baseline);
  const afterInventories = inventoryByCluster(current);
  const drifts: VeleroSnapshotClassDrift[] = [];

  for (const now of current.schedules) {
    const identity = key(now.cluster, now.namespace, now.name);
    const before = beforeSchedules.get(identity);
    if (!before) continue;
    const beforeSelections = new Map(
      before.selections.map((selection) => [selection.volume, selection]),
    );
    const beforeInventory = beforeInventories.get(before.cluster);
    const afterInventory = afterInventories.get(now.cluster);
    for (const selected of now.selections) {
      const prior = beforeSelections.get(selected.volume);
      if (!prior) continue;
      const base = {
        schedule: { cluster: now.cluster, namespace: now.namespace, name: now.name },
        volume: selected.volume,
        selectedClass: selected.className,
        sources: [before.source, now.source].sort((a, b) =>
          cmp(`${a.file}:${a.line}`, `${b.file}:${b.line}`),
        ),
        evidenceLevel: 'model_inferred' as const,
      };
      if (!before.evidenceComplete || !now.evidenceComplete) {
        drifts.push({ ...base, outcome: 'unknown', reason: 'incomplete-source-evidence' });
        continue;
      }
      if (!beforeInventory?.complete || !afterInventory?.complete) {
        drifts.push({ ...base, outcome: 'unknown', reason: 'incomplete-inventory' });
        continue;
      }
      const oldMatches = beforeInventory.classes.filter((item) => item.name === prior.className);
      if (oldMatches.length !== 1) {
        drifts.push({ ...base, outcome: 'unknown', reason: 'unresolved-baseline' });
        continue;
      }
      const matches = afterInventory.classes.filter((item) => item.name === selected.className);
      if (matches.length > 1) {
        drifts.push({
          ...base,
          outcome: 'unknown',
          reason: 'ambiguous-class',
          baselineDriver: oldMatches[0]!.driver,
        });
      } else if (matches.length === 0) {
        drifts.push({ ...base, outcome: 'absent', baselineDriver: oldMatches[0]!.driver });
      } else if (matches[0]!.driver !== oldMatches[0]!.driver) {
        drifts.push({
          ...base,
          outcome: 'driver-changed',
          baselineDriver: oldMatches[0]!.driver,
          currentDriver: matches[0]!.driver,
        });
      }
    }
  }
  drifts.sort((a, b) =>
    cmp(
      key(a.schedule.cluster, a.schedule.namespace, a.schedule.name, a.volume),
      key(b.schedule.cluster, b.schedule.namespace, b.schedule.name, b.volume),
    ),
  );
  return {
    checkerVersion: VELERO_SNAPSHOT_CLASS_DRIFT_VERSION,
    evidenceLevel: 'model_inferred',
    baselineRevision: baseline.revision,
    currentRevision: current.revision,
    drift: drifts,
    limitations: [...LIMITATIONS],
  };
}
