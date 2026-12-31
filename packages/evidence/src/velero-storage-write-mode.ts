import {
  reviewVeleroStorageCoverage,
  type VeleroStorageCoverageInput,
  type VeleroStorageCoverageStatus,
} from './velero-storage-coverage.js';

/** Offline join of Velero schedule coverage with observed storage access modes. */
export const VELERO_STORAGE_WRITE_MODE_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;

export interface VeleroStorageModeObservation {
  readonly revision: string;
  readonly namespace: string;
  readonly locationName: string;
  readonly accessMode: 'read-only' | 'read-write' | 'unknown';
  readonly use: 'backup' | 'restore-only';
}

export interface VeleroStorageWriteModeInput extends VeleroStorageCoverageInput {
  readonly modes: readonly VeleroStorageModeObservation[];
}

export type VeleroStorageWriteModeStatus =
  | 'read-only-destination'
  | 'writable-destination'
  | 'paused'
  | 'missing-location'
  | 'uncertain-location'
  | 'uncertain-mode'
  | 'conflicting-mode'
  | 'stale-mode-evidence'
  | 'restore-only';

export interface VeleroStorageWriteModeObservation {
  readonly schedule: { readonly namespace: string; readonly name: string; readonly id: string };
  readonly status: VeleroStorageWriteModeStatus;
  readonly locationStatus: VeleroStorageCoverageStatus;
  readonly location?: { readonly namespace: string; readonly name: string };
  readonly reason?: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroStorageWriteModeReport {
  readonly checkerVersion: typeof VELERO_STORAGE_WRITE_MODE_VERSION;
  readonly agentId: 'recovery-guard';
  readonly revision: string;
  readonly evidenceLevel: 'model_inferred';
  readonly observations: readonly VeleroStorageWriteModeObservation[];
  readonly limitations: readonly string[];
}

function fail(): never {
  throw new Error('invalid normalized input');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index++) if (!(index in value)) return false;
  return true;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Join bounded, caller-normalized mode evidence to Velero schedule coverage.
 * This function is deterministic and performs no cluster or storage access.
 */
export function reviewVeleroStorageWriteMode(
  input: VeleroStorageWriteModeInput,
): VeleroStorageWriteModeReport {
  if (!isRecord(input) || !isIdentifier(input.revision) || !isDenseArray(input.modes)) fail();
  if (input.modes.length > ITEM_LIMIT) fail();

  const modes = input.modes.map((entry): VeleroStorageModeObservation => {
    if (
      !isRecord(entry) ||
      !isIdentifier(entry.revision) ||
      !isIdentifier(entry.namespace) ||
      !isIdentifier(entry.locationName) ||
      (entry.accessMode !== 'read-only' &&
        entry.accessMode !== 'read-write' &&
        entry.accessMode !== 'unknown') ||
      (entry.use !== 'backup' && entry.use !== 'restore-only')
    )
      fail();
    return {
      revision: entry.revision,
      namespace: entry.namespace,
      locationName: entry.locationName,
      accessMode: entry.accessMode,
      use: entry.use,
    };
  });

  const coverage = reviewVeleroStorageCoverage(input);
  const observations = coverage.assessments.map((assessment): VeleroStorageWriteModeObservation => {
    const base = {
      schedule: assessment.schedule,
      locationStatus: assessment.status,
      ...(assessment.location ? { location: assessment.location } : {}),
      evidenceLevel: 'model_inferred' as const,
    };
    if (assessment.status !== 'observed') {
      if (assessment.paused === true)
        return { ...base, status: 'paused', reason: 'schedule-paused' };
      if (assessment.status === 'missing')
        return { ...base, status: 'missing-location', reason: 'location-not-observed' };
      return {
        ...base,
        status: 'uncertain-location',
        reason: assessment.reason ?? 'location-unresolved',
      };
    }

    if (assessment.paused === true) return { ...base, status: 'paused', reason: 'schedule-paused' };
    if (assessment.paused === 'unknown')
      return { ...base, status: 'uncertain-mode', reason: 'schedule-pause-state-unknown' };

    const candidates = modes.filter(
      (entry) =>
        entry.namespace === assessment.location!.namespace &&
        entry.locationName === assessment.location!.name,
    );
    const current = candidates.filter((entry) => entry.revision === input.revision);
    if (current.length === 0) {
      return candidates.length > 0
        ? { ...base, status: 'stale-mode-evidence', reason: 'no-mode-observation-for-revision' }
        : { ...base, status: 'uncertain-mode', reason: 'mode-not-observed' };
    }

    const signatures = new Set(current.map((entry) => `${entry.accessMode}\u0000${entry.use}`));
    if (signatures.size > 1)
      return { ...base, status: 'conflicting-mode', reason: 'contradictory-mode-observations' };
    const observed = current[0]!;
    if (observed.use === 'restore-only')
      return { ...base, status: 'restore-only', reason: 'location-observed-for-restore-only-use' };
    if (observed.accessMode === 'unknown')
      return { ...base, status: 'uncertain-mode', reason: 'mode-observation-unknown' };
    return observed.accessMode === 'read-only'
      ? { ...base, status: 'read-only-destination' }
      : { ...base, status: 'writable-destination' };
  });
  observations.sort((left, right) => compareText(left.schedule.id, right.schedule.id));

  return {
    checkerVersion: VELERO_STORAGE_WRITE_MODE_VERSION,
    agentId: 'recovery-guard',
    revision: input.revision,
    evidenceLevel: 'model_inferred',
    observations,
    limitations: [
      'Mode and schedule inputs are caller-normalized observations; this checker does not contact a cluster or storage destination.',
      'A read-only backup storage location blocks backup writes by configuration but may still support restore reads; no successful write or recovery is inferred.',
      'Inputs are limited to 1,000 schedules, 1,000 locations, and 1,000 mode observations; observations must be bound by the caller to the stated revision.',
      'Results are deterministic model_inferred configuration evidence. No backup execution, storage probe, or restore drill is performed.',
    ],
  };
}
