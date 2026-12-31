import {
  reviewVeleroVolumeCoverage,
  type RequiredPersistentVolume,
  type VeleroAlternateVolumeObservation,
  type VeleroScheduleVolumeObservation,
  type VeleroVolumeCoverageStatus,
  type VeleroVolumeRef,
} from './velero-volume-coverage.js';

export type { VeleroScheduleVolumeObservation } from './velero-volume-coverage.js';

export const VELERO_SHARED_CLAIM_COVERAGE_VERSION = '1.0.0';
const ITEM_LIMIT = 1000;
const REF_LIMIT = 10000;

export interface VeleroClaimIdentity {
  readonly namespace: string;
  readonly name: string;
}

/** Aliases are caller-confirmed names used by the schedule's effective volume selection. */
export interface VeleroClaimMount extends RequiredPersistentVolume {
  readonly claim: VeleroClaimIdentity;
  readonly aliases: readonly string[];
}

export interface VeleroSharedClaimInventory {
  readonly inventoryComplete: boolean;
  readonly mounts: readonly VeleroClaimMount[];
  readonly schedules: readonly VeleroScheduleVolumeObservation[];
  readonly alternateMechanisms: readonly VeleroAlternateVolumeObservation[];
}

export interface VeleroSharedClaimCoverageInput {
  readonly baseline: VeleroSharedClaimInventory;
  readonly current: VeleroSharedClaimInventory;
}

export interface VeleroClaimWorkloadCoverage {
  readonly workload: RequiredPersistentVolume['workload'];
  readonly volumeName: string;
  readonly status: VeleroVolumeCoverageStatus;
  readonly workloadDefinitionSchedules: readonly {
    readonly namespace: string;
    readonly name: string;
    readonly id: string;
  }[];
  readonly coveringSchedules: readonly {
    readonly namespace: string;
    readonly name: string;
    readonly id: string;
  }[];
  readonly excludingSchedules: readonly {
    readonly namespace: string;
    readonly name: string;
    readonly id: string;
  }[];
  readonly alternateMechanisms: readonly {
    readonly namespace: string;
    readonly name: string;
    readonly id: string;
  }[];
}

export interface VeleroSharedClaimAssessment {
  readonly claim: VeleroClaimIdentity;
  readonly status: 'covered' | 'partially-covered' | 'uncovered' | 'unknown';
  readonly workloads: readonly VeleroClaimWorkloadCoverage[];
  readonly coveringWorkloads: readonly RequiredPersistentVolume['workload'][];
  readonly coveringSchedules: readonly {
    readonly namespace: string;
    readonly name: string;
    readonly id: string;
  }[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroSharedClaimChange {
  readonly claim: VeleroClaimIdentity;
  readonly outcome:
    'coverage-lost' | 'coverage-reduced' | 'coverage-preserved' | 'coverage-gained' | 'unknown';
  readonly baseline: VeleroSharedClaimAssessment;
  readonly current: VeleroSharedClaimAssessment;
  readonly missingWorkloadSchedules: readonly RequiredPersistentVolume['workload'][];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroSharedClaimCoverageReport {
  readonly checkerVersion: typeof VELERO_SHARED_CLAIM_COVERAGE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly baselineInventoryComplete: boolean;
  readonly currentInventoryComplete: boolean;
  readonly changes: readonly VeleroSharedClaimChange[];
  readonly limitations: readonly string[];
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const identifier = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v);
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const dense = (v: unknown): v is readonly unknown[] =>
  Array.isArray(v) && Array.from({ length: v.length }, (_, i) => i in v).every(Boolean);
const workloadKey = (v: RequiredPersistentVolume['workload']) =>
  JSON.stringify([v.namespace, v.kind, v.name]);
const mountKey = (v: VeleroClaimMount) =>
  JSON.stringify([v.claim.namespace, v.claim.name, workloadKey(v.workload), v.volumeName]);
const claimKey = (v: VeleroClaimIdentity) => JSON.stringify([v.namespace, v.name]);
const refKey = (v: { readonly id: string }) => v.id;

function invalid(): never {
  throw new Error('invalid normalized input');
}
function validateInventory(v: unknown): asserts v is VeleroSharedClaimInventory {
  if (
    !record(v) ||
    typeof v.inventoryComplete !== 'boolean' ||
    !dense(v.mounts) ||
    !dense(v.schedules) ||
    !dense(v.alternateMechanisms)
  )
    invalid();
  if (
    v.mounts.length > ITEM_LIMIT ||
    v.schedules.length > ITEM_LIMIT ||
    v.alternateMechanisms.length > ITEM_LIMIT
  )
    invalid();
  const seen = new Set<string>();
  let refs = 0;
  for (const mount of v.mounts) {
    if (
      !record(mount) ||
      !record(mount.claim) ||
      !identifier(mount.claim.namespace) ||
      !identifier(mount.claim.name) ||
      !identifier(mount.volumeName) ||
      (mount.claimName !== undefined && mount.claimName !== mount.claim.name) ||
      !record(mount.workload) ||
      !identifier(mount.workload.namespace) ||
      !identifier(mount.workload.kind) ||
      !identifier(mount.workload.name) ||
      !dense(mount.aliases) ||
      mount.aliases.length === 0 ||
      mount.aliases.length > ITEM_LIMIT
    )
      invalid();
    const key = mountKey(mount as unknown as VeleroClaimMount);
    if (seen.has(key)) invalid();
    seen.add(key);
    const aliases = new Set<string>();
    for (const alias of mount.aliases) {
      if (!identifier(alias) || aliases.has(alias)) invalid();
      aliases.add(alias);
    }
    refs += mount.aliases.length;
  }
  if (refs > REF_LIMIT) invalid();
}

function evaluate(inventory: VeleroSharedClaimInventory): Map<string, VeleroSharedClaimAssessment> {
  const required: RequiredPersistentVolume[] = inventory.mounts.map(
    ({ claim, aliases: _aliases, ...mount }) => ({ ...mount, claimName: claim.name }),
  );
  const aliasToMount = new Map<string, VeleroClaimMount>();
  for (const mount of inventory.mounts)
    for (const alias of mount.aliases) {
      const key = JSON.stringify([workloadKey(mount.workload), alias]);
      if (aliasToMount.has(key)) invalid();
      aliasToMount.set(key, mount);
    }
  const translate = (volume: VeleroVolumeRef): VeleroVolumeRef => {
    const mount = aliasToMount.get(
      JSON.stringify([workloadKey(volume.workload), volume.volumeName]),
    );
    return mount
      ? {
          workload: mount.workload,
          volumeName: mount.volumeName,
          claimName:
            volume.claimName !== undefined && volume.claimName !== mount.claim.name
              ? volume.claimName
              : mount.claim.name,
        }
      : volume;
  };
  const schedules = inventory.schedules.map((schedule) =>
    schedule.volumeData.kind === 'unknown'
      ? schedule
      : {
          ...schedule,
          volumeData: {
            kind: 'explicit' as const,
            included: schedule.volumeData.included.map(translate),
            excluded: schedule.volumeData.excluded.map(translate),
          },
        },
  );
  const alternates = inventory.alternateMechanisms.map((alt) =>
    alt.volumes.kind === 'unknown'
      ? alt
      : {
          ...alt,
          volumes: {
            kind: 'explicit' as const,
            included: alt.volumes.included.map(translate),
            excluded: alt.volumes.excluded.map(translate),
          },
        },
  );
  const result = reviewVeleroVolumeCoverage({
    inventoryComplete: inventory.inventoryComplete,
    requiredVolumes: required,
    schedules,
    alternateMechanisms: alternates,
  });
  const byClaim = new Map<string, VeleroClaimWorkloadCoverage[]>();
  for (const assessment of result.assessments) {
    const mount = inventory.mounts.find(
      (m) =>
        mountKey(m) ===
        JSON.stringify([
          m.claim.namespace,
          m.claim.name,
          workloadKey(assessment.volume.workload),
          assessment.volume.volumeName,
        ]),
    );
    if (!mount) continue;
    const key = claimKey(mount.claim);
    const rows = byClaim.get(key) ?? [];
    rows.push({
      workload: assessment.volume.workload,
      volumeName: assessment.volume.volumeName,
      status: assessment.status,
      workloadDefinitionSchedules: assessment.workloadDefinitionSchedules,
      coveringSchedules: assessment.coveringSchedules,
      excludingSchedules: assessment.excludingSchedules,
      alternateMechanisms: assessment.alternateMechanisms,
    });
    byClaim.set(key, rows);
  }
  const output = new Map<string, VeleroSharedClaimAssessment>();
  for (const mount of inventory.mounts) {
    const key = claimKey(mount.claim);
    if (output.has(key)) continue;
    const workloads = (byClaim.get(key) ?? []).sort(
      (a, b) =>
        cmp(workloadKey(a.workload), workloadKey(b.workload)) || cmp(a.volumeName, b.volumeName),
    );
    const covered = workloads.filter((w) => w.status === 'covered');
    const uncertain = workloads.some((w) => w.status === 'unknown');
    const status =
      covered.length === workloads.length
        ? 'covered'
        : covered.length
          ? 'partially-covered'
          : uncertain
            ? 'unknown'
            : 'uncovered';
    const refs = new Map<string, { namespace: string; name: string; id: string }>();
    for (const w of covered)
      for (const ref of [...w.coveringSchedules, ...w.alternateMechanisms])
        refs.set(refKey(ref), ref);
    output.set(key, {
      claim: mount.claim,
      status,
      workloads,
      coveringWorkloads: covered.map((w) => w.workload),
      coveringSchedules: [...refs.values()].sort((a, b) => cmp(a.id, b.id)),
      evidenceLevel: 'model_inferred',
    });
  }
  return output;
}

/** Reconciles per-mount volume declarations by explicit PVC identity across two revisions. */
export function reviewVeleroSharedClaimCoverage(
  input: VeleroSharedClaimCoverageInput,
): VeleroSharedClaimCoverageReport {
  if (!record(input)) invalid();
  validateInventory(input.baseline);
  validateInventory(input.current);
  const baseline = evaluate(input.baseline);
  const current = evaluate(input.current);
  const keys = [...new Set([...baseline.keys(), ...current.keys()])].sort(cmp);
  const changes: VeleroSharedClaimChange[] = [];
  for (const key of keys) {
    const before = baseline.get(key);
    const now = current.get(key);
    if (!before || !now) continue;
    const lost = before.coveringWorkloads.filter(
      (w) => !now.coveringWorkloads.some((n) => workloadKey(n) === workloadKey(w)),
    );
    const outcome =
      now.status === 'unknown' || before.status === 'unknown'
        ? 'unknown'
        : before.coveringWorkloads.length > 0 && now.coveringWorkloads.length === 0
          ? 'coverage-lost'
          : now.coveringWorkloads.length < before.coveringWorkloads.length
            ? 'coverage-reduced'
            : now.coveringWorkloads.length > before.coveringWorkloads.length
              ? 'coverage-gained'
              : 'coverage-preserved';
    changes.push({
      claim: now.claim,
      outcome,
      baseline: before,
      current: now,
      missingWorkloadSchedules: lost,
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    checkerVersion: VELERO_SHARED_CLAIM_COVERAGE_VERSION,
    evidenceLevel: 'model_inferred',
    baselineInventoryComplete: input.baseline.inventoryComplete,
    currentInventoryComplete: input.current.inventoryComplete,
    changes,
    limitations: [
      'Claim identity and workload mount aliases are caller supplied and not authenticated.',
      'Declared coverage does not demonstrate backup success, data integrity, restoration, or recovery readiness.',
      'No cluster, Velero tool, or external system is accessed; outputs are model_inferred configuration observations only.',
    ],
  };
}
