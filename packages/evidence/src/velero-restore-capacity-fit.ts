/** Offline comparison of declared backup volume minima with explicitly selected restore claims. */
export const VELERO_RESTORE_CAPACITY_FIT_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const REF_LIMIT = 10000;

export interface VeleroRestoreCapacityWorkload {
  readonly namespace: string;
  readonly kind: string;
  readonly name: string;
}
export interface VeleroRestoreCapacityVolumeRef {
  readonly workload: VeleroRestoreCapacityWorkload;
  readonly volumeName: string;
  readonly claimName?: string;
}
export interface VeleroRestoreCapacitySource {
  readonly file: string;
  readonly line: number;
}
export interface VeleroRestoreCapacityVolume {
  readonly volume: VeleroRestoreCapacityVolumeRef;
  /** Declared minimum bytes; this is not an estimate of used data. */
  readonly minimumCapacityBytes: string;
  readonly source: VeleroRestoreCapacitySource;
}
export interface VeleroTargetClaimIdentity {
  readonly namespace: string;
  readonly name: string;
}
export interface VeleroTargetClaim {
  readonly claim: VeleroTargetClaimIdentity;
  readonly capacityBytes: string;
  readonly source: VeleroRestoreCapacitySource;
}
export interface VeleroRestoreCapacityMapping {
  readonly sourceVolume: VeleroRestoreCapacityVolumeRef;
  readonly targetClaim: VeleroTargetClaimIdentity;
  readonly source: VeleroRestoreCapacitySource;
}
export type VeleroRestoreCapacityCapture =
  | {
      readonly kind: 'captured';
      readonly volumes: readonly VeleroRestoreCapacityVolumeRef[];
      readonly source: VeleroRestoreCapacitySource;
    }
  | {
      readonly kind: 'not-captured';
      readonly volumes: readonly VeleroRestoreCapacityVolumeRef[];
      readonly source: VeleroRestoreCapacitySource;
    }
  | {
      readonly kind: 'unknown';
      readonly volumes: readonly VeleroRestoreCapacityVolumeRef[];
      readonly source: VeleroRestoreCapacitySource;
    };
export type VeleroRestoreCapacityPlan =
  | {
      readonly kind: 'explicit';
      readonly selectedClaims: readonly VeleroTargetClaimIdentity[];
      readonly source: VeleroRestoreCapacitySource;
    }
  | { readonly kind: 'unknown'; readonly source: VeleroRestoreCapacitySource };
export interface VeleroRestoreCapacityFitInput {
  readonly requiredVolumes: readonly VeleroRestoreCapacityVolume[];
  readonly capture: VeleroRestoreCapacityCapture;
  readonly mappings: readonly VeleroRestoreCapacityMapping[];
  readonly restorePlan: VeleroRestoreCapacityPlan;
  readonly targetClaims: readonly VeleroTargetClaim[];
}
export type VeleroRestoreCapacityFitStatus =
  | 'fits'
  | 'undersized'
  | 'missing-source-data'
  | 'unverified-mapping'
  | 'conflicting-target-identity';
export interface VeleroRestoreCapacityFitAssessment {
  readonly volume: VeleroRestoreCapacityVolumeRef;
  readonly status: VeleroRestoreCapacityFitStatus;
  readonly minimumCapacityBytes: string;
  readonly targetClaim?: VeleroTargetClaimIdentity;
  readonly targetCapacityBytes?: string;
  readonly evidenceLevel: 'model_inferred';
  readonly sources: readonly VeleroRestoreCapacitySource[];
}
export interface VeleroRestoreCapacityMismatch {
  readonly volume: VeleroRestoreCapacityVolumeRef;
  readonly targetClaim: VeleroTargetClaimIdentity;
  readonly minimumCapacityBytes: string;
  readonly targetCapacityBytes: string;
  readonly shortfallBytes: string;
  readonly evidenceLevel: 'model_inferred';
  readonly sources: readonly VeleroRestoreCapacitySource[];
}
export interface VeleroRestoreCapacityFitReport {
  readonly checkerVersion: typeof VELERO_RESTORE_CAPACITY_FIT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly VeleroRestoreCapacityFitAssessment[];
  /** Contains only explicit target-capacity mismatches against declared minima. */
  readonly mismatches: readonly VeleroRestoreCapacityMismatch[];
  readonly limitations: readonly string[];
}
const LIMITATIONS = Object.freeze([
  'Inputs are caller-normalized declarations; identities, capacities, capture evidence, and restore-plan selection are not authenticated against Velero or Kubernetes.',
  'A declared minimum capacity is a configuration floor, not measured used space or proof that captured data fits or can be restored.',
  'Only explicitly selected target claims with one consistent mapping and capacity are compared; unknown or conflicting evidence produces no capacity mismatch.',
  'The comparison does not run a backup or restore and does not establish disaster recovery readiness, data integrity, or recoverability.',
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
function bytes(value: unknown): value is string {
  return typeof value === 'string' && /^(0|[1-9][0-9]{0,99})$/.test(value);
}
function source(value: unknown): value is VeleroRestoreCapacitySource {
  return (
    record(value) &&
    typeof value.file === 'string' &&
    /^[A-Za-z0-9_./-]{1,256}$/.test(value.file) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0
  );
}
function workload(value: unknown): value is VeleroRestoreCapacityWorkload {
  return record(value) && id(value.namespace) && id(value.kind) && id(value.name);
}
function volume(value: unknown): value is VeleroRestoreCapacityVolumeRef {
  return (
    record(value) &&
    workload(value.workload) &&
    id(value.volumeName) &&
    (value.claimName === undefined || id(value.claimName))
  );
}
function claim(value: unknown): value is VeleroTargetClaimIdentity {
  return record(value) && id(value.namespace) && id(value.name);
}
function volumeKey(value: VeleroRestoreCapacityVolumeRef): string {
  return JSON.stringify([
    value.workload.namespace,
    value.workload.kind,
    value.workload.name,
    value.volumeName,
    value.claimName ?? null,
  ]);
}
function claimKey(value: VeleroTargetClaimIdentity): string {
  return JSON.stringify([value.namespace, value.name]);
}
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function copySource(s: VeleroRestoreCapacitySource): VeleroRestoreCapacitySource {
  return { file: s.file, line: s.line };
}
function checkedList(value: unknown, limit = ITEM_LIMIT): readonly unknown[] {
  if (!dense(value) || value.length > limit) fail();
  return value;
}

/** Compares declared source minima only with target PVCs explicitly selected by a normalized restore plan. */
export function reviewVeleroRestoreCapacityFit(
  input: VeleroRestoreCapacityFitInput,
): VeleroRestoreCapacityFitReport {
  if (!record(input)) fail();
  const requiredInput = checkedList(input.requiredVolumes);
  const mappingInput = checkedList(input.mappings);
  const targetsInput = checkedList(input.targetClaims);
  if (requiredInput.length + mappingInput.length + targetsInput.length > REF_LIMIT) fail();
  const required = new Map<string, VeleroRestoreCapacityVolume>();
  for (const item of requiredInput) {
    if (
      !record(item) ||
      !volume(item.volume) ||
      !bytes(item.minimumCapacityBytes) ||
      !source(item.source)
    )
      fail();
    const key = volumeKey(item.volume);
    if (required.has(key)) fail();
    required.set(key, {
      volume: structuredClone(item.volume),
      minimumCapacityBytes: item.minimumCapacityBytes,
      source: copySource(item.source),
    });
  }
  if (
    !record(input.capture) ||
    !['captured', 'not-captured', 'unknown'].includes(input.capture.kind) ||
    !source(input.capture.source)
  )
    fail();
  const captureRefs = checkedList(input.capture.volumes);
  const captured = new Set<string>();
  for (const item of captureRefs) {
    if (!volume(item)) fail();
    captured.add(volumeKey(item));
  }
  const mappings = new Map<string, Set<string>>();
  const mappingSources = new Map<string, VeleroRestoreCapacitySource[]>();
  for (const item of mappingInput) {
    if (
      !record(item) ||
      !volume(item.sourceVolume) ||
      !claim(item.targetClaim) ||
      !source(item.source)
    )
      fail();
    const key = volumeKey(item.sourceVolume);
    const set = mappings.get(key) ?? new Set<string>();
    set.add(claimKey(item.targetClaim));
    mappings.set(key, set);
    const refs = mappingSources.get(key) ?? [];
    refs.push(copySource(item.source));
    mappingSources.set(key, refs);
  }
  const targets = new Map<
    string,
    {
      identity: VeleroTargetClaimIdentity;
      capacity: string;
      source: VeleroRestoreCapacitySource;
      conflict: boolean;
    }
  >();
  for (const item of targetsInput) {
    if (!record(item) || !claim(item.claim) || !bytes(item.capacityBytes) || !source(item.source))
      fail();
    const key = claimKey(item.claim);
    const previous = targets.get(key);
    if (previous) previous.conflict = true;
    else
      targets.set(key, {
        identity: structuredClone(item.claim),
        capacity: item.capacityBytes,
        source: copySource(item.source),
        conflict: false,
      });
  }
  if (!record(input.restorePlan)) fail();
  let selected = new Set<string>();
  if (input.restorePlan.kind === 'explicit') {
    const entries = checkedList(input.restorePlan.selectedClaims);
    selected = new Set(
      entries.map((item) => {
        if (!claim(item)) fail();
        return claimKey(item);
      }),
    );
  } else if (input.restorePlan.kind !== 'unknown') fail();
  if (!source(input.restorePlan.source)) fail();

  const assessments: VeleroRestoreCapacityFitAssessment[] = [];
  const mismatches: VeleroRestoreCapacityMismatch[] = [];
  for (const [key, requirement] of [...required.entries()].sort(([a], [b]) => cmp(a, b))) {
    const ids = mappings.get(key);
    const targetId = ids?.size === 1 ? [...ids][0]! : undefined;
    const targetEntry = targetId === undefined ? undefined : targets.get(targetId);
    const refs = [
      copySource(input.capture.source),
      copySource(requirement.source),
      ...(mappingSources.get(key) ?? []).map(copySource),
      copySource(input.restorePlan.source),
      ...(targetEntry ? [copySource(targetEntry.source)] : []),
    ];
    const sources = [
      ...new Map(refs.map((item) => [`${item.file}:${item.line}`, item])).values(),
    ].sort((a, b) => cmp(`${a.file}:${a.line}`, `${b.file}:${b.line}`));
    let status: VeleroRestoreCapacityFitStatus;
    if (
      input.capture.kind === 'not-captured' ||
      (input.capture.kind === 'captured' && !captured.has(key))
    )
      status = 'missing-source-data';
    else if (input.capture.kind !== 'captured') status = 'unverified-mapping';
    else if (ids && ids.size > 1) status = 'conflicting-target-identity';
    else if (
      !targetEntry ||
      targetEntry.conflict ||
      input.restorePlan.kind !== 'explicit' ||
      !selected.has(targetId!)
    )
      status = 'unverified-mapping';
    else if (BigInt(targetEntry.capacity) < BigInt(requirement.minimumCapacityBytes))
      status = 'undersized';
    else status = 'fits';
    const assessment: VeleroRestoreCapacityFitAssessment = {
      volume: structuredClone(requirement.volume),
      status,
      minimumCapacityBytes: requirement.minimumCapacityBytes,
      ...(targetEntry && targetId
        ? {
            targetClaim: structuredClone(targetEntry.identity),
            targetCapacityBytes: targetEntry.capacity,
          }
        : {}),
      evidenceLevel: 'model_inferred',
      sources,
    };
    assessments.push(assessment);
    if (status === 'undersized' && targetEntry)
      mismatches.push({
        volume: structuredClone(requirement.volume),
        targetClaim: structuredClone(targetEntry.identity),
        minimumCapacityBytes: requirement.minimumCapacityBytes,
        targetCapacityBytes: targetEntry.capacity,
        shortfallBytes: (
          BigInt(requirement.minimumCapacityBytes) - BigInt(targetEntry.capacity)
        ).toString(),
        evidenceLevel: 'model_inferred',
        sources,
      });
  }
  return {
    checkerVersion: VELERO_RESTORE_CAPACITY_FIT_VERSION,
    evidenceLevel: 'model_inferred',
    assessments,
    mismatches,
    limitations: [...LIMITATIONS],
  };
}
