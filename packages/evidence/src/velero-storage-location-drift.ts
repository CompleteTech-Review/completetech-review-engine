/** Offline, revision-scoped comparison of normalized Velero storage destinations. */
export const VELERO_STORAGE_LOCATION_DRIFT_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;

export interface VeleroStorageDriftSource {
  readonly file: string;
  readonly line: number;
}

export interface VeleroStorageDriftLocation {
  readonly clusterId: string;
  readonly namespace: string;
  readonly name: string;
  readonly defaultStatus: 'default' | 'not-default' | 'unknown';
}

export interface VeleroStorageDriftInventory {
  readonly revision: string;
  readonly complete: boolean;
  readonly locations: readonly VeleroStorageDriftLocation[];
}

export interface VeleroStorageDriftSchedule {
  readonly clusterId: string;
  readonly namespace: string;
  readonly name: string;
  readonly revision: string;
  readonly source: VeleroStorageDriftSource;
  readonly storageLocationName?: string;
}

export interface VeleroStorageDriftSnapshot {
  readonly inventory?: VeleroStorageDriftInventory;
  readonly schedules: readonly VeleroStorageDriftSchedule[];
}

export interface VeleroStorageLocationDriftInput {
  readonly fromRevision: string;
  readonly toRevision: string;
  readonly from: VeleroStorageDriftSnapshot;
  readonly to: VeleroStorageDriftSnapshot;
}

export interface VeleroStorageDriftScheduleRef {
  readonly clusterId: string;
  readonly namespace: string;
  readonly name: string;
}

export interface VeleroStorageDriftLocationRef {
  readonly clusterId: string;
  readonly namespace: string;
  readonly name: string;
}

export interface VeleroStorageDriftSide {
  readonly declaredLocationName?: string;
  readonly location?: VeleroStorageDriftLocationRef;
  readonly source: VeleroStorageDriftSource;
}

export type VeleroStorageLocationDriftStatus = 'changed' | 'unchanged' | 'unknown';
export type VeleroStorageLocationDriftReason =
  | 'explicit-destination-changed'
  | 'resolved-default-changed'
  | 'effective-location-unchanged'
  | 'declaration-changed-effective-location-unchanged'
  | 'ambiguous-default'
  | 'no-default-evidence'
  | 'incomplete-inventory'
  | 'inventory-unavailable'
  | 'revision-mismatch'
  | 'destination-not-observed'
  | 'duplicate-location-identity'
  | 'duplicate-schedule-identity'
  | 'schedule-missing-from-revision';

export interface VeleroStorageLocationDriftAssessment {
  readonly schedule: VeleroStorageDriftScheduleRef;
  readonly status: VeleroStorageLocationDriftStatus;
  readonly reason: VeleroStorageLocationDriftReason;
  readonly from?: VeleroStorageDriftSide;
  readonly to?: VeleroStorageDriftSide;
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroStorageLocationDriftReport {
  readonly checkerVersion: typeof VELERO_STORAGE_LOCATION_DRIFT_VERSION;
  readonly fromRevision: string;
  readonly toRevision: string;
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly VeleroStorageLocationDriftAssessment[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Inputs are caller-normalized and caller-bound to explicit revisions; this helper does not parse manifests or authenticate provenance.',
  'Observed destination declarations do not establish backup success, geographic policy, object availability, or restore viability.',
  'No cluster or storage service is contacted, and credentials and endpoint details are not accepted or returned.',
]);

const fail = (): never => {
  throw new Error('invalid normalized input');
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isDenseArray = (value: unknown): value is readonly unknown[] => {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
};
const isIdentifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
const isSourceFile = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 256 &&
  /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(value) &&
  value.split('/').every((segment) => segment !== '.' && segment !== '..');
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const scheduleKey = (item: VeleroStorageDriftSchedule): string =>
  JSON.stringify([item.clusterId, item.namespace, item.name]);
const locationKey = (item: VeleroStorageDriftLocationRef): string =>
  JSON.stringify([item.clusterId, item.namespace, item.name]);

interface Resolved {
  readonly side: VeleroStorageDriftSide;
  readonly status: 'observed' | 'unknown';
  readonly reason?: VeleroStorageLocationDriftReason;
}

function normalizeSnapshot(snapshot: unknown): {
  readonly inventory?: VeleroStorageDriftInventory;
  readonly schedules: readonly VeleroStorageDriftSchedule[];
} {
  if (
    !isRecord(snapshot) ||
    !isDenseArray(snapshot.schedules) ||
    snapshot.schedules.length > ITEM_LIMIT
  )
    return fail();

  let inventory: VeleroStorageDriftInventory | undefined;
  if (snapshot.inventory !== undefined) {
    const raw = snapshot.inventory;
    if (
      !isRecord(raw) ||
      !isIdentifier(raw.revision) ||
      typeof raw.complete !== 'boolean' ||
      !isDenseArray(raw.locations) ||
      raw.locations.length > ITEM_LIMIT
    )
      return fail();
    const locations: VeleroStorageDriftLocation[] = [];
    for (const item of raw.locations) {
      if (
        !isRecord(item) ||
        !isIdentifier(item.clusterId) ||
        !isIdentifier(item.namespace) ||
        !isIdentifier(item.name) ||
        (item.defaultStatus !== 'default' &&
          item.defaultStatus !== 'not-default' &&
          item.defaultStatus !== 'unknown')
      )
        return fail();
      locations.push({
        clusterId: item.clusterId,
        namespace: item.namespace,
        name: item.name,
        defaultStatus: item.defaultStatus,
      });
    }
    inventory = { revision: raw.revision, complete: raw.complete, locations };
  }

  const schedules: VeleroStorageDriftSchedule[] = [];
  for (const item of snapshot.schedules) {
    if (
      !isRecord(item) ||
      !isIdentifier(item.clusterId) ||
      !isIdentifier(item.namespace) ||
      !isIdentifier(item.name) ||
      !isIdentifier(item.revision) ||
      !isRecord(item.source) ||
      !isSourceFile(item.source.file) ||
      !Number.isSafeInteger(item.source.line) ||
      (item.source.line as number) < 1 ||
      (item.storageLocationName !== undefined && !isIdentifier(item.storageLocationName))
    )
      return fail();
    schedules.push({
      clusterId: item.clusterId,
      namespace: item.namespace,
      name: item.name,
      revision: item.revision,
      source: { file: item.source.file, line: item.source.line as number },
      ...(item.storageLocationName === undefined
        ? {}
        : { storageLocationName: item.storageLocationName }),
    });
  }
  return { ...(inventory === undefined ? {} : { inventory }), schedules };
}

function resolve(
  schedule: VeleroStorageDriftSchedule,
  snapshot: ReturnType<typeof normalizeSnapshot>,
  revision: string,
): Resolved {
  const side: VeleroStorageDriftSide = {
    source: { file: schedule.source.file, line: schedule.source.line },
    ...(schedule.storageLocationName === undefined
      ? {}
      : { declaredLocationName: schedule.storageLocationName }),
  };
  const unknown = (reason: VeleroStorageLocationDriftReason): Resolved => ({
    side,
    status: 'unknown',
    reason,
  });
  const inventory = snapshot.inventory;
  if (!inventory) return unknown('inventory-unavailable');
  if (inventory.revision !== revision || schedule.revision !== revision)
    return unknown('revision-mismatch');
  const scoped = inventory.locations.filter(
    (item) => item.clusterId === schedule.clusterId && item.namespace === schedule.namespace,
  );
  let selectedName = schedule.storageLocationName;
  if (selectedName === undefined) {
    if (!inventory.complete) return unknown('incomplete-inventory');
    if (scoped.some((item) => item.defaultStatus === 'unknown'))
      return unknown('ambiguous-default');
    const defaults = scoped.filter((item) => item.defaultStatus === 'default');
    if (defaults.length > 1) return unknown('ambiguous-default');
    if (defaults.length === 0) return unknown('no-default-evidence');
    selectedName = defaults[0]!.name;
  }
  const matching = scoped.filter((item) => item.name === selectedName);
  if (matching.length > 1) return unknown('duplicate-location-identity');
  if (matching.length === 0)
    return unknown(inventory.complete ? 'destination-not-observed' : 'incomplete-inventory');
  const location = {
    clusterId: schedule.clusterId,
    namespace: schedule.namespace,
    name: selectedName,
  };
  return { side: { ...side, location }, status: 'observed' };
}

/** Compare normalized schedule destinations by cluster, namespace, name, and revision. */
export function reviewVeleroStorageLocationDrift(
  input: VeleroStorageLocationDriftInput,
): VeleroStorageLocationDriftReport {
  if (!isRecord(input) || !isIdentifier(input.fromRevision) || !isIdentifier(input.toRevision))
    return fail();
  const from = normalizeSnapshot(input.from);
  const to = normalizeSnapshot(input.to);
  const grouped = (schedules: readonly VeleroStorageDriftSchedule[]) => {
    const map = new Map<string, VeleroStorageDriftSchedule[]>();
    for (const item of schedules) {
      const key = scheduleKey(item);
      const values = map.get(key);
      if (values) values.push(item);
      else map.set(key, [item]);
    }
    return map;
  };
  const fromSchedules = grouped(from.schedules);
  const toSchedules = grouped(to.schedules);
  const keys = [...new Set([...fromSchedules.keys(), ...toSchedules.keys()])].sort(compareText);
  const assessments: VeleroStorageLocationDriftAssessment[] = [];
  for (const key of keys) {
    const before = fromSchedules.get(key) ?? [];
    const after = toSchedules.get(key) ?? [];
    const schedule = before[0] ?? after[0]!;
    const ref = {
      clusterId: schedule.clusterId,
      namespace: schedule.namespace,
      name: schedule.name,
    };
    const base = { schedule: ref, evidenceLevel: 'model_inferred' as const };
    if (before.length > 1 || after.length > 1) {
      assessments.push({ ...base, status: 'unknown', reason: 'duplicate-schedule-identity' });
      continue;
    }
    if (before.length === 0 || after.length === 0) {
      assessments.push({ ...base, status: 'unknown', reason: 'schedule-missing-from-revision' });
      continue;
    }
    const oldResolved = resolve(before[0]!, from, input.fromRevision);
    const newResolved = resolve(after[0]!, to, input.toRevision);
    if (oldResolved.status !== 'observed' || newResolved.status !== 'observed') {
      const reason = oldResolved.status !== 'observed' ? oldResolved.reason! : newResolved.reason!;
      assessments.push({
        ...base,
        status: 'unknown',
        reason,
        from: oldResolved.side,
        to: newResolved.side,
      });
      continue;
    }
    const changed =
      locationKey(oldResolved.side.location!) !== locationKey(newResolved.side.location!);
    const declarationChanged = before[0]!.storageLocationName !== after[0]!.storageLocationName;
    const fromDefault = before[0]!.storageLocationName === undefined;
    const toDefault = after[0]!.storageLocationName === undefined;
    const reason: VeleroStorageLocationDriftReason = changed
      ? fromDefault || toDefault
        ? 'resolved-default-changed'
        : 'explicit-destination-changed'
      : declarationChanged
        ? 'declaration-changed-effective-location-unchanged'
        : 'effective-location-unchanged';
    assessments.push({
      ...base,
      status: changed ? 'changed' : 'unchanged',
      reason,
      from: oldResolved.side,
      to: newResolved.side,
    });
  }
  return {
    checkerVersion: VELERO_STORAGE_LOCATION_DRIFT_VERSION,
    fromRevision: input.fromRevision,
    toRevision: input.toRevision,
    evidenceLevel: 'model_inferred',
    assessments,
    limitations: [...LIMITATIONS],
  };
}
