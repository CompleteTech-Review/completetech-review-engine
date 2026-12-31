import {
  reviewVeleroVolumeCoverage,
  type RequiredPersistentVolume,
  type VeleroVolumeAssessment,
  type VeleroVolumeCoverageInput,
  type VeleroVolumeCoverageStatus,
  type VeleroVolumeUncertaintyReason,
} from './velero-volume-coverage.js';

/** Compares retained workload volumes whose persistent volume claim identity changed. */
export const VELERO_CLAIM_REPLACEMENT_VERSION = '1.0.0';

export interface VeleroClaimReplacementInput {
  readonly baseline: VeleroVolumeCoverageInput;
  readonly current: VeleroVolumeCoverageInput;
}

export interface VeleroStaleClaimReference {
  readonly kind: 'schedule' | 'alternate-mechanism';
  readonly namespace: string;
  readonly name: string;
  readonly selection: 'included' | 'excluded';
  readonly state: 'enabled' | 'disabled' | 'unknown';
  readonly source: { readonly file: string; readonly line: number };
}

export interface VeleroClaimReplacement {
  readonly workload: RequiredPersistentVolume['workload'];
  readonly volumeName: string;
  readonly beforeClaimName: string | null;
  readonly afterClaimName: string | null;
  readonly status: VeleroVolumeCoverageStatus | 'unknown-claim-identity';
  readonly baselineStatus: VeleroVolumeCoverageStatus | 'unknown-claim-identity';
  readonly baselineCoverage: VeleroVolumeAssessment | null;
  readonly currentCoverage: VeleroVolumeAssessment | null;
  readonly staleClaimReferences: readonly VeleroStaleClaimReference[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroClaimReplacementReport {
  readonly checkerVersion: typeof VELERO_CLAIM_REPLACEMENT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly baselineInventoryComplete: boolean;
  readonly currentInventoryComplete: boolean;
  readonly replacements: readonly VeleroClaimReplacement[];
  readonly limitations: readonly string[];
}

function fail(): never {
  throw new Error('invalid normalized input');
}

function workloadKey(volume: RequiredPersistentVolume): string {
  return JSON.stringify([
    volume.workload.namespace,
    volume.workload.kind,
    volume.workload.name,
    volume.volumeName,
  ]);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareStale(left: VeleroStaleClaimReference, right: VeleroStaleClaimReference): number {
  return (
    compareText(left.kind, right.kind) ||
    compareText(`${left.namespace}/${left.name}`, `${right.namespace}/${right.name}`) ||
    compareText(left.selection, right.selection) ||
    compareText(
      `${left.source.file}:${left.source.line}`,
      `${right.source.file}:${right.source.line}`,
    )
  );
}

function claimAssessment(
  snapshot: VeleroVolumeCoverageInput,
  required: RequiredPersistentVolume,
): VeleroVolumeAssessment {
  const sameVolume = (candidate: RequiredPersistentVolume) =>
    workloadKey(candidate) === workloadKey(required);
  const omitOtherClaims = (values: readonly RequiredPersistentVolume[]) =>
    values.filter(
      (candidate) =>
        !sameVolume(candidate) ||
        candidate.claimName === undefined ||
        candidate.claimName === required.claimName,
    );
  const scoped: VeleroVolumeCoverageInput = {
    ...snapshot,
    requiredVolumes: [required],
    schedules: snapshot.schedules.map((schedule) =>
      schedule.volumeData.kind === 'explicit'
        ? {
            ...schedule,
            volumeData: {
              kind: 'explicit',
              included: omitOtherClaims(schedule.volumeData.included),
              excluded: omitOtherClaims(schedule.volumeData.excluded),
            },
          }
        : schedule,
    ),
    alternateMechanisms: snapshot.alternateMechanisms.map((alternate) =>
      alternate.volumes.kind === 'explicit'
        ? {
            ...alternate,
            volumes: {
              kind: 'explicit',
              included: omitOtherClaims(alternate.volumes.included),
              excluded: omitOtherClaims(alternate.volumes.excluded),
            },
          }
        : alternate,
    ),
  };
  const assessment = reviewVeleroVolumeCoverage(scoped).assessments[0];
  if (!assessment) fail();
  const unscopedAssessment = reviewVeleroVolumeCoverage(snapshot).assessments.find(
    (candidate) =>
      workloadKey(candidate.volume) === workloadKey(required) &&
      candidate.volume.claimName === required.claimName,
  );
  if (!unscopedAssessment) fail();
  if (unscopedAssessment.uncertaintyReasons.includes('conflicting-declarations'))
    return unscopedAssessment;
  return assessment;
}

function staleReferences(
  snapshot: VeleroVolumeCoverageInput,
  previous: RequiredPersistentVolume,
): VeleroStaleClaimReference[] {
  const result: VeleroStaleClaimReference[] = [];
  const matches = (value: RequiredPersistentVolume) =>
    workloadKey(value) === workloadKey(previous) && value.claimName === previous.claimName;
  for (const schedule of snapshot.schedules) {
    if (schedule.volumeData.kind !== 'explicit') continue;
    for (const [selection, values] of [
      ['included', schedule.volumeData.included],
      ['excluded', schedule.volumeData.excluded],
    ] as const) {
      if (values.some(matches))
        result.push({
          kind: 'schedule',
          namespace: schedule.namespace,
          name: schedule.name,
          selection,
          state: schedule.state,
          source: schedule.source,
        });
    }
  }
  for (const alternate of snapshot.alternateMechanisms) {
    if (alternate.volumes.kind !== 'explicit') continue;
    for (const [selection, values] of [
      ['included', alternate.volumes.included],
      ['excluded', alternate.volumes.excluded],
    ] as const) {
      if (values.some(matches))
        result.push({
          kind: 'alternate-mechanism',
          namespace: alternate.namespace,
          name: alternate.name,
          selection,
          state: alternate.state,
          source: alternate.source,
        });
    }
  }
  return result.sort(compareStale);
}

/** Uses the existing volume coverage assessment on both snapshots, then compares stable volume identities. */
export function reviewVeleroClaimReplacement(
  input: VeleroClaimReplacementInput,
): VeleroClaimReplacementReport {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail();
  const baseline = reviewVeleroVolumeCoverage(input.baseline);
  const current = reviewVeleroVolumeCoverage(input.current);
  const beforeByIdentity = new Map<string, RequiredPersistentVolume>();
  const afterByIdentity = new Map<string, RequiredPersistentVolume>();
  for (const volume of input.baseline.requiredVolumes) {
    const key = workloadKey(volume);
    if (beforeByIdentity.has(key)) fail();
    beforeByIdentity.set(key, volume);
  }
  for (const volume of input.current.requiredVolumes) {
    const key = workloadKey(volume);
    if (afterByIdentity.has(key)) fail();
    afterByIdentity.set(key, volume);
  }
  const replacements: VeleroClaimReplacement[] = [];
  for (const [key, before] of beforeByIdentity) {
    const after = afterByIdentity.get(key);
    if (!after) continue;
    if (before.claimName === after.claimName && before.claimName !== undefined) continue;
    if (before.claimName === undefined && after.claimName === undefined) continue;
    const identityKnown = before.claimName !== undefined && after.claimName !== undefined;
    const beforeAssessment = claimAssessment(input.baseline, before);
    const afterAssessment = claimAssessment(input.current, after);
    const stale = before.claimName === undefined ? [] : staleReferences(input.current, before);
    const staleIncluded = stale.some((reference) => reference.selection === 'included');
    const status =
      afterAssessment.status === 'absent' && staleIncluded ? 'unknown' : afterAssessment.status;
    const currentCoverage: VeleroVolumeAssessment =
      status === 'unknown' && afterAssessment.status === 'absent'
        ? {
            ...afterAssessment,
            status,
            uncertaintyReasons: [
              ...new Set<VeleroVolumeUncertaintyReason>([
                ...afterAssessment.uncertaintyReasons,
                'volume-identity-mismatch',
              ]),
            ].sort(),
          }
        : afterAssessment;
    replacements.push({
      workload: before.workload,
      volumeName: before.volumeName,
      beforeClaimName: before.claimName ?? null,
      afterClaimName: after.claimName ?? null,
      status: identityKnown ? status : 'unknown-claim-identity',
      baselineStatus: identityKnown ? beforeAssessment.status : 'unknown-claim-identity',
      baselineCoverage: identityKnown ? beforeAssessment : null,
      currentCoverage,
      staleClaimReferences: stale,
      evidenceLevel: 'model_inferred',
    });
  }
  replacements.sort((left, right) =>
    compareText(
      workloadKey({ workload: left.workload, volumeName: left.volumeName }),
      workloadKey({ workload: right.workload, volumeName: right.volumeName }),
    ),
  );
  return {
    checkerVersion: VELERO_CLAIM_REPLACEMENT_VERSION,
    evidenceLevel: 'model_inferred',
    baselineInventoryComplete: baseline.inventoryComplete,
    currentInventoryComplete: current.inventoryComplete,
    replacements,
    limitations: [
      'Claim replacement compares caller-normalized configuration declarations and does not prove that backups ran or contain either claim’s data.',
      'Workload, volume, claim, schedule, source, and completeness identities are caller supplied and are not authenticated here.',
      'Unknown, disabled, or incomplete coverage remains configuration uncertainty; no restore, data-loss, or recoverability conclusion is made.',
    ],
  };
}
