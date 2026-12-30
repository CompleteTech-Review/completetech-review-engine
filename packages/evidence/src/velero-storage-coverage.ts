/** Offline check that normalized Velero schedules reference observed storage locations. */
export const VELERO_STORAGE_COVERAGE_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;

export interface VeleroStorageLocation {
  readonly namespace: string;
  readonly name: string;
  readonly defaultStatus: 'default' | 'not-default' | 'unknown';
}

export interface VeleroStorageInventory {
  readonly revision: string;
  readonly complete: boolean;
  readonly locations: readonly VeleroStorageLocation[];
}

export interface VeleroStorageSchedule {
  readonly namespace: string;
  readonly name: string;
  readonly revision: string;
  readonly paused: boolean | 'unknown';
  readonly storageLocationName?: string;
}

export interface VeleroStorageCoverageInput {
  readonly revision: string;
  readonly inventory?: VeleroStorageInventory;
  readonly schedules: readonly VeleroStorageSchedule[];
}

export interface VeleroStorageLocationRef {
  readonly namespace: string;
  readonly name: string;
}

export interface VeleroStorageScheduleRef extends VeleroStorageLocationRef {
  readonly id: string;
}

export type VeleroStorageCoverageStatus = 'observed' | 'missing' | 'unknown' | 'unresolved';
export type VeleroStorageCoverageReason =
  | 'inventory-unavailable'
  | 'revision-mismatch'
  | 'incomplete-inventory'
  | 'location-not-in-complete-inventory'
  | 'ambiguous-default'
  | 'no-default-evidence';

export interface VeleroStorageCoverageAssessment {
  readonly schedule: VeleroStorageScheduleRef;
  readonly paused: boolean | 'unknown';
  readonly status: VeleroStorageCoverageStatus;
  readonly location?: VeleroStorageLocationRef;
  readonly reason?: VeleroStorageCoverageReason;
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroStorageCoverageReport {
  readonly checkerVersion: typeof VELERO_STORAGE_COVERAGE_VERSION;
  readonly agentId: 'recovery-guard';
  readonly revision: string;
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly VeleroStorageCoverageAssessment[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Observed storage location configuration does not establish backup success, object availability, or recoverability.',
  'The caller supplies normalized observations and revision identity; this check does not contact a cluster or inspect credentials.',
  'No backup execution or restore drill is run or implied. All results remain model_inferred configuration evidence.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function key(namespace: string, name: string): string {
  return JSON.stringify([namespace, name]);
}

function ref(namespace: string, name: string): VeleroStorageScheduleRef {
  return { namespace, name, id: `${namespace}/${name}` };
}

/** Compare normalized schedule references with a storage location inventory at one revision. */
export function reviewVeleroStorageCoverage(
  input: VeleroStorageCoverageInput,
): VeleroStorageCoverageReport {
  if (!isRecord(input) || !isIdentifier(input.revision) || !isDenseArray(input.schedules)) fail();
  if (input.schedules.length > ITEM_LIMIT) fail();

  let inventory: VeleroStorageInventory | undefined;
  if (input.inventory !== undefined) {
    const raw = input.inventory;
    if (
      !isRecord(raw) ||
      !isIdentifier(raw.revision) ||
      typeof raw.complete !== 'boolean' ||
      !isDenseArray(raw.locations) ||
      raw.locations.length > ITEM_LIMIT
    )
      fail();
    const seen = new Set<string>();
    const locations: VeleroStorageLocation[] = [];
    for (const entry of raw.locations) {
      if (
        !isRecord(entry) ||
        !isIdentifier(entry.namespace) ||
        !isIdentifier(entry.name) ||
        (entry.defaultStatus !== 'default' &&
          entry.defaultStatus !== 'not-default' &&
          entry.defaultStatus !== 'unknown')
      )
        fail();
      const locationKey = key(entry.namespace, entry.name);
      if (seen.has(locationKey)) fail();
      seen.add(locationKey);
      locations.push({
        namespace: entry.namespace,
        name: entry.name,
        defaultStatus: entry.defaultStatus,
      });
    }
    inventory = { revision: raw.revision, complete: raw.complete, locations };
  }

  const schedules = input.schedules.map((entry): VeleroStorageSchedule => {
    if (
      !isRecord(entry) ||
      !isIdentifier(entry.namespace) ||
      !isIdentifier(entry.name) ||
      !isIdentifier(entry.revision) ||
      (entry.paused !== true && entry.paused !== false && entry.paused !== 'unknown') ||
      (entry.storageLocationName !== undefined && !isIdentifier(entry.storageLocationName))
    )
      fail();
    return {
      namespace: entry.namespace,
      name: entry.name,
      revision: entry.revision,
      paused: entry.paused,
      ...(entry.storageLocationName === undefined
        ? {}
        : { storageLocationName: entry.storageLocationName }),
    };
  });

  const assessments = schedules.map((schedule): VeleroStorageCoverageAssessment => {
    const scheduleRef = ref(schedule.namespace, schedule.name);
    const base = {
      schedule: scheduleRef,
      paused: schedule.paused,
      evidenceLevel: 'model_inferred' as const,
    };
    if (!inventory) return { ...base, status: 'unknown', reason: 'inventory-unavailable' };
    if (inventory.revision !== input.revision || schedule.revision !== input.revision) {
      return { ...base, status: 'unknown', reason: 'revision-mismatch' };
    }
    const namespaceLocations = inventory.locations.filter(
      (entry) => entry.namespace === schedule.namespace,
    );
    if (schedule.storageLocationName !== undefined) {
      const location = namespaceLocations.find(
        (entry) => entry.name === schedule.storageLocationName,
      );
      if (location) {
        return {
          ...base,
          status: 'observed',
          location: { namespace: location.namespace, name: location.name },
        };
      }
      return inventory.complete
        ? { ...base, status: 'missing', reason: 'location-not-in-complete-inventory' }
        : { ...base, status: 'unknown', reason: 'incomplete-inventory' };
    }

    if (!inventory.complete)
      return { ...base, status: 'unresolved', reason: 'incomplete-inventory' };
    if (namespaceLocations.some((entry) => entry.defaultStatus === 'unknown')) {
      return { ...base, status: 'unresolved', reason: 'ambiguous-default' };
    }
    const defaults = namespaceLocations.filter((entry) => entry.defaultStatus === 'default');
    if (defaults.length === 1) {
      const location = defaults[0]!;
      return {
        ...base,
        status: 'observed',
        location: { namespace: location.namespace, name: location.name },
      };
    }
    return {
      ...base,
      status: 'unresolved',
      reason: defaults.length > 1 ? 'ambiguous-default' : 'no-default-evidence',
    };
  });

  assessments.sort((a, b) => compareText(a.schedule.id, b.schedule.id));
  return {
    checkerVersion: VELERO_STORAGE_COVERAGE_VERSION,
    agentId: 'recovery-guard',
    revision: input.revision,
    evidenceLevel: 'model_inferred',
    assessments,
    limitations: [...LIMITATIONS],
  };
}
