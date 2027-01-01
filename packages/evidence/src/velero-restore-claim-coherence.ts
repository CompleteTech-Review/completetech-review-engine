/** Offline consistency check for caller-mapped Velero restore volume selections. */
export const VELERO_RESTORE_CLAIM_COHERENCE_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const REF_LIMIT = 10000;

export interface VeleroRestoreVolumeRef {
  readonly workload: { readonly namespace: string; readonly kind: string; readonly name: string };
  readonly volumeName: string;
}

export interface VeleroRestoreClaimObservation {
  readonly volume: VeleroRestoreVolumeRef;
  readonly targetClaim: { readonly namespace: string; readonly name: string };
  /** Null means the caller has no captured volume-data identity for this selection. */
  readonly capturedSnapshot: { readonly namespace: string; readonly name: string } | null;
  readonly source: { readonly file: string; readonly line: number };
}

export interface VeleroRestoreClaimCoherenceInput {
  readonly observations: readonly VeleroRestoreClaimObservation[];
  /** Selected volumes whose target claim could not be resolved from caller input. */
  readonly unresolved: readonly {
    readonly volume: VeleroRestoreVolumeRef;
    readonly source: { readonly file: string; readonly line: number };
  }[];
}

export interface VeleroRestoreClaimReference {
  readonly volume: VeleroRestoreVolumeRef;
  readonly source: { readonly file: string; readonly line: number };
}

export interface VeleroRestoreClaimCoherenceClaim {
  readonly targetClaim: { readonly namespace: string; readonly name: string };
  readonly status: 'consistent' | 'conflict' | 'unknown';
  readonly capturedSnapshots: readonly { readonly namespace: string; readonly name: string }[];
  readonly hasUnknownCapturedIdentity: boolean;
  readonly references: readonly VeleroRestoreClaimReference[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroRestoreClaimCoherenceReport {
  readonly checkerVersion: typeof VELERO_RESTORE_CLAIM_COHERENCE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly claims: readonly VeleroRestoreClaimCoherenceClaim[];
  readonly unresolved: readonly VeleroRestoreClaimReference[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Caller-supplied volume mappings and captured snapshot identities are not authenticated against Velero.',
  'The result identifies inconsistent or unknown declarations only; it does not establish restore behavior or actual data loss.',
  'No cluster reads, backup operations, restore execution, or runtime validation are performed.',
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
function source(value: unknown): value is { file: string; line: number } {
  return (
    record(value) &&
    typeof value.file === 'string' &&
    /^[A-Za-z0-9_./-]{1,256}$/.test(value.file) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0
  );
}
function volume(value: unknown): value is VeleroRestoreVolumeRef {
  return (
    record(value) &&
    record(value.workload) &&
    id(value.workload.namespace) &&
    id(value.workload.kind) &&
    id(value.workload.name) &&
    id(value.volumeName)
  );
}
function identity(value: unknown): value is { namespace: string; name: string } {
  return record(value) && id(value.namespace) && id(value.name);
}
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function volumeKey(value: VeleroRestoreVolumeRef): string {
  return JSON.stringify([
    value.workload.namespace,
    value.workload.kind,
    value.workload.name,
    value.volumeName,
  ]);
}
function targetKey(value: { namespace: string; name: string }): string {
  return JSON.stringify([value.namespace, value.name]);
}
function snapshotKey(value: { namespace: string; name: string }): string {
  return targetKey(value);
}
function normalizedRef(
  value: VeleroRestoreVolumeRef,
  location: { file: string; line: number },
): VeleroRestoreClaimReference {
  return {
    volume: { workload: { ...value.workload }, volumeName: value.volumeName },
    source: { ...location },
  };
}
function refKey(value: VeleroRestoreClaimReference): string {
  return JSON.stringify([volumeKey(value.volume), value.source.file, value.source.line]);
}

/** Groups explicit selections by target claim and compares their captured snapshot identities. */
export function reviewVeleroRestoreClaimCoherence(
  input: VeleroRestoreClaimCoherenceInput,
): VeleroRestoreClaimCoherenceReport {
  if (
    !record(input) ||
    !dense(input.observations) ||
    !dense(input.unresolved) ||
    input.observations.length > ITEM_LIMIT ||
    input.unresolved.length > ITEM_LIMIT
  )
    fail();

  const groups = new Map<
    string,
    {
      targetClaim: { namespace: string; name: string };
      snapshots: Map<string, { namespace: string; name: string }>;
      unknown: boolean;
      refs: Map<string, VeleroRestoreClaimReference>;
    }
  >();
  const mappings = new Map<string, string>();
  let refs = 0;
  for (const item of input.observations) {
    if (
      !record(item) ||
      !volume(item.volume) ||
      !identity(item.targetClaim) ||
      (item.capturedSnapshot !== null && !identity(item.capturedSnapshot)) ||
      !source(item.source)
    )
      fail();
    const v = { workload: { ...item.volume.workload }, volumeName: item.volume.volumeName };
    const claim = { namespace: item.targetClaim.namespace, name: item.targetClaim.name };
    const key = targetKey(claim);
    const mappingKey = volumeKey(v);
    const mapping = JSON.stringify([
      key,
      item.capturedSnapshot === null ? null : snapshotKey(item.capturedSnapshot),
    ]);
    const prior = mappings.get(mappingKey);
    if (prior !== undefined && prior !== mapping) fail();
    mappings.set(mappingKey, mapping);
    let group = groups.get(key);
    if (!group) {
      group = { targetClaim: claim, snapshots: new Map(), unknown: false, refs: new Map() };
      groups.set(key, group);
    }
    if (item.capturedSnapshot === null) group.unknown = true;
    else {
      const snapshot = {
        namespace: item.capturedSnapshot.namespace,
        name: item.capturedSnapshot.name,
      };
      group.snapshots.set(snapshotKey(snapshot), snapshot);
    }
    const ref = normalizedRef(v, item.source);
    group.refs.set(refKey(ref), ref);
    refs++;
  }

  const unresolved = new Map<string, VeleroRestoreClaimReference>();
  for (const item of input.unresolved) {
    if (!record(item) || !volume(item.volume) || !source(item.source)) fail();
    const ref = normalizedRef(item.volume, item.source);
    unresolved.set(refKey(ref), ref);
    refs++;
  }
  if (refs > REF_LIMIT) fail();

  const claims = [...groups.values()]
    .map((group) => {
      const capturedSnapshots = [...group.snapshots.values()].sort((a, b) =>
        cmp(snapshotKey(a), snapshotKey(b)),
      );
      const status: VeleroRestoreClaimCoherenceClaim['status'] =
        capturedSnapshots.length > 1 ? 'conflict' : group.unknown ? 'unknown' : 'consistent';
      return {
        targetClaim: group.targetClaim,
        status,
        capturedSnapshots,
        hasUnknownCapturedIdentity: group.unknown,
        references: [...group.refs.values()].sort((a, b) => cmp(refKey(a), refKey(b))),
        evidenceLevel: 'model_inferred' as const,
      };
    })
    .sort((a, b) => cmp(targetKey(a.targetClaim), targetKey(b.targetClaim)));

  return {
    checkerVersion: VELERO_RESTORE_CLAIM_COHERENCE_VERSION,
    evidenceLevel: 'model_inferred',
    claims,
    unresolved: [...unresolved.values()].sort((a, b) => cmp(refKey(a), refKey(b))),
    limitations: [...LIMITATIONS],
  };
}
