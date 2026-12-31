/** Offline comparison of one selected Velero backup's captured volume data with restore selection. */
export const VELERO_RESTORE_VOLUME_FIT_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const REF_LIMIT = 10000;

export interface VeleroRestoreWorkloadIdentity {
  readonly namespace: string;
  readonly kind: string;
  readonly name: string;
}

export interface VeleroRestoreVolumeRef {
  readonly workload: VeleroRestoreWorkloadIdentity;
  readonly volumeName: string;
  readonly claimName?: string;
}

export interface VeleroRestoreSource {
  readonly file: string;
  readonly line: number;
}

export interface VeleroBackupVolumeCapture {
  readonly namespace: string;
  readonly name: string;
  readonly captureStatus: 'known' | 'unknown';
  /** Workload object metadata is reported separately and never proves volume data exists. */
  readonly workloadMetadata: readonly VeleroRestoreWorkloadIdentity[];
  /** Normalized actual volume data captured by this backup. */
  readonly volumeData: readonly VeleroRestoreVolumeRef[];
  readonly source: VeleroRestoreSource;
}

export type VeleroRestoreSelection =
  | {
      readonly kind: 'explicit';
      readonly included: readonly VeleroRestoreVolumeRef[];
      readonly excluded: readonly VeleroRestoreVolumeRef[];
      readonly source: VeleroRestoreSource;
    }
  | { readonly kind: 'unknown'; readonly source: VeleroRestoreSource };

export interface VeleroRestoreVolumeFitInput {
  readonly requiredVolumes: readonly VeleroRestoreVolumeRef[];
  readonly selectedBackup: { readonly namespace: string; readonly name: string };
  readonly backups: readonly VeleroBackupVolumeCapture[];
  readonly restoreSelection: VeleroRestoreSelection;
}

export type VeleroRestoreVolumeFitStatus =
  'fits' | 'missing-source-data' | 'excluded-by-restore' | 'unknown';

export interface VeleroRestoreVolumeFitAssessment {
  readonly volume: VeleroRestoreVolumeRef;
  readonly status: VeleroRestoreVolumeFitStatus;
  readonly sourceDataPresent: boolean | 'unknown';
  readonly selectedForRestore: boolean | 'unknown';
  readonly workloadMetadataPresent: boolean;
  readonly evidenceLevel: 'model_inferred';
  readonly sources: readonly VeleroRestoreSource[];
}

export interface VeleroRestoreVolumeFitReport {
  readonly checkerVersion: typeof VELERO_RESTORE_VOLUME_FIT_VERSION;
  readonly selectedBackup: { readonly namespace: string; readonly name: string };
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly VeleroRestoreVolumeFitAssessment[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Caller-normalized backup inventory and restore selections are not authenticated or verified against Velero.',
  'Captured volume data does not prove a successful backup, data integrity, restore execution, or recoverability.',
  'No sandbox integration, cluster access, backup inspection, or restore was performed.',
  'Storage class remapping and schedule configuration are outside this comparison.',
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
function source(value: unknown): value is VeleroRestoreSource {
  return (
    record(value) &&
    typeof value.file === 'string' &&
    /^[A-Za-z0-9_./-]{1,256}$/.test(value.file) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0
  );
}
function workload(value: unknown): value is VeleroRestoreWorkloadIdentity {
  return record(value) && id(value.namespace) && id(value.kind) && id(value.name);
}
function volume(value: unknown): value is VeleroRestoreVolumeRef {
  return (
    record(value) &&
    workload(value.workload) &&
    id(value.volumeName) &&
    (value.claimName === undefined || id(value.claimName))
  );
}
function workloadKey(value: VeleroRestoreWorkloadIdentity): string {
  return JSON.stringify([value.namespace, value.kind, value.name]);
}
function volumeKey(value: VeleroRestoreVolumeRef): string {
  return JSON.stringify([workloadKey(value.workload), value.volumeName, value.claimName ?? null]);
}
function volumeBaseKey(value: VeleroRestoreVolumeRef): string {
  return JSON.stringify([workloadKey(value.workload), value.volumeName]);
}
function backupKey(namespace: string, name: string): string {
  return JSON.stringify([namespace, name]);
}
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function hasIdentityMismatch(keys: readonly string[], required: VeleroRestoreVolumeRef): boolean {
  const base = volumeBaseKey(required);
  const exact = volumeKey(required);
  return keys.some((key) => {
    const [workloadIdentity, volumeName] = JSON.parse(key) as [string, string, string | null];
    return JSON.stringify([workloadIdentity, volumeName]) === base && key !== exact;
  });
}
function normalizeRefs(value: unknown): readonly string[] {
  if (!dense(value) || value.length > ITEM_LIMIT) fail();
  const result = new Set<string>();
  for (const entry of value) {
    if (!volume(entry)) fail();
    result.add(volumeKey(entry));
  }
  return [...result].sort(cmp);
}

/** Compares required volume data against exactly one bound backup and explicit restore selection. */
export function reviewVeleroRestoreVolumeFit(
  input: VeleroRestoreVolumeFitInput,
): VeleroRestoreVolumeFitReport {
  if (
    !record(input) ||
    !dense(input.requiredVolumes) ||
    !dense(input.backups) ||
    input.requiredVolumes.length > ITEM_LIMIT ||
    input.backups.length > ITEM_LIMIT ||
    !record(input.selectedBackup) ||
    !id(input.selectedBackup.namespace) ||
    !id(input.selectedBackup.name)
  )
    fail();
  const requirements = new Map<string, VeleroRestoreVolumeRef>();
  for (const entry of input.requiredVolumes) {
    if (!volume(entry)) fail();
    const normalized = {
      workload: { ...entry.workload },
      volumeName: entry.volumeName,
      ...(entry.claimName === undefined ? {} : { claimName: entry.claimName }),
    };
    const key = volumeKey(normalized);
    if (requirements.has(key)) fail();
    requirements.set(key, normalized);
  }

  const backupMap = new Map<
    string,
    {
      captureStatus: 'known' | 'unknown';
      metadata: Set<string>;
      data: readonly string[];
      source: VeleroRestoreSource;
    }
  >();
  let refs = 0;
  for (const backup of input.backups) {
    if (
      !record(backup) ||
      !id(backup.namespace) ||
      !id(backup.name) ||
      !['known', 'unknown'].includes(backup.captureStatus as string) ||
      !dense(backup.workloadMetadata) ||
      backup.workloadMetadata.length > ITEM_LIMIT ||
      !source(backup.source)
    )
      fail();
    const key = backupKey(backup.namespace, backup.name);
    if (backupMap.has(key)) fail();
    const metadata = new Set<string>();
    for (const item of backup.workloadMetadata) {
      if (!workload(item)) fail();
      metadata.add(workloadKey(item));
    }
    const data = normalizeRefs(backup.volumeData);
    refs += metadata.size + data.length;
    backupMap.set(key, {
      captureStatus: backup.captureStatus as 'known' | 'unknown',
      metadata,
      data,
      source: { ...backup.source },
    });
  }
  if (!record(input.restoreSelection)) fail();
  let included: readonly string[] = [];
  let excluded: readonly string[] = [];
  let selectionSource: VeleroRestoreSource;
  if (input.restoreSelection.kind === 'unknown') {
    if (!source(input.restoreSelection.source)) fail();
    selectionSource = { ...input.restoreSelection.source };
  } else if (input.restoreSelection.kind === 'explicit') {
    if (!source(input.restoreSelection.source)) fail();
    included = normalizeRefs(input.restoreSelection.included);
    excluded = normalizeRefs(input.restoreSelection.excluded);
    if (included.some((key) => excluded.includes(key))) fail();
    refs += included.length + excluded.length;
    selectionSource = { ...input.restoreSelection.source };
  } else fail();
  if (refs > REF_LIMIT) fail();

  const bound = backupMap.get(backupKey(input.selectedBackup.namespace, input.selectedBackup.name));
  const assessments = [...requirements.entries()]
    .map(([key, required]) => {
      const sourceKeys = bound?.data ?? [];
      const sourceMismatch = hasIdentityMismatch(sourceKeys, required);
      const selectionMismatch =
        input.restoreSelection.kind === 'explicit' &&
        hasIdentityMismatch([...included, ...excluded], required);
      const sourceDataPresent: boolean | 'unknown' =
        !bound || bound.captureStatus === 'unknown'
          ? 'unknown'
          : sourceMismatch
            ? 'unknown'
            : sourceKeys.includes(key);
      const selectedForRestore: boolean | 'unknown' =
        input.restoreSelection.kind === 'unknown'
          ? 'unknown'
          : selectionMismatch
            ? 'unknown'
            : included.includes(key);
      const metadata = bound?.metadata.has(workloadKey(required.workload)) ?? false;
      let status: VeleroRestoreVolumeFitStatus;
      if (sourceDataPresent === 'unknown' || selectedForRestore === 'unknown') status = 'unknown';
      else if (!sourceDataPresent) status = 'missing-source-data';
      else if (excluded.includes(key) || !selectedForRestore) status = 'excluded-by-restore';
      else status = 'fits';
      const sources = bound ? [bound.source] : [];
      if (input.restoreSelection.kind === 'explicit' || input.restoreSelection.kind === 'unknown')
        sources.push(selectionSource);
      return {
        volume: required,
        status,
        sourceDataPresent,
        selectedForRestore,
        workloadMetadataPresent: metadata,
        evidenceLevel: 'model_inferred' as const,
        sources: [
          ...new Map(sources.map((item) => [`${item.file}:${item.line}`, item])).values(),
        ].sort((a, b) => cmp(`${a.file}:${a.line}`, `${b.file}:${b.line}`)),
      };
    })
    .sort((a, b) => cmp(volumeKey(a.volume), volumeKey(b.volume)));

  return {
    checkerVersion: VELERO_RESTORE_VOLUME_FIT_VERSION,
    selectedBackup: { namespace: input.selectedBackup.namespace, name: input.selectedBackup.name },
    evidenceLevel: 'model_inferred',
    assessments,
    limitations: [...LIMITATIONS],
  };
}
