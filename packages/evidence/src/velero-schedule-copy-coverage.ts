/** Offline review of one workload and its required volume data per Velero schedule. */
export const VELERO_SCHEDULE_COPY_COVERAGE_VERSION = '1.0.0';
const LIMIT = 1000;
const REF_LIMIT = 10000;

export interface VeleroWorkloadIdentity {
  readonly namespace: string;
  readonly kind: string;
  readonly name: string;
}
export interface VeleroRequiredVolume {
  readonly name: string;
  readonly claimName?: string;
}
export type VeleroWorkloadSelection =
  | { readonly kind: 'explicit'; readonly workloads: readonly VeleroWorkloadIdentity[] }
  | { readonly kind: 'unknown' };
export type VeleroVolumeSelection =
  | { readonly kind: 'explicit'; readonly included: readonly VeleroRequiredVolume[] }
  | { readonly kind: 'unknown' };
export interface VeleroScheduleCopyObservation {
  readonly namespace: string;
  readonly name: string;
  readonly state: 'enabled' | 'paused' | 'unknown';
  readonly workloadSelection: VeleroWorkloadSelection;
  readonly volumeSelection: VeleroVolumeSelection;
  readonly source: { readonly file: string; readonly line: number };
}
export interface VeleroScheduleCopyCoverageInput {
  readonly inventoryComplete: boolean;
  readonly workload: VeleroWorkloadIdentity;
  readonly requiredVolumes: readonly VeleroRequiredVolume[];
  /** When true, one active schedule must select the workload and every required volume. */
  readonly requireCoSelection: boolean;
  readonly schedules: readonly VeleroScheduleCopyObservation[];
}
export interface VeleroScheduleRef {
  readonly namespace: string;
  readonly name: string;
  readonly id: string;
}
export interface VeleroScheduleCandidate {
  readonly schedule: VeleroScheduleRef;
  readonly state: 'enabled' | 'paused' | 'unknown';
  readonly workloadSelected: boolean | 'unknown';
  readonly selectedVolumes: readonly VeleroRequiredVolume[];
  readonly missingVolumes: readonly VeleroRequiredVolume[];
  readonly uncertaintyReasons: readonly (
    | 'unknown-workload-selection'
    | 'unknown-volume-selection'
    | 'unknown-enabled-state'
    | 'conflicting-declarations'
  )[];
}
export interface VeleroScheduleCopyCoverageReport {
  readonly checkerVersion: typeof VELERO_SCHEDULE_COPY_COVERAGE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly inventoryComplete: boolean;
  readonly requireCoSelection: boolean;
  readonly satisfied: boolean | 'unknown';
  readonly jointlySelectedSchedules: readonly VeleroScheduleRef[];
  readonly independentlyProtectedVolumes: readonly VeleroRequiredVolume[];
  readonly candidates: readonly VeleroScheduleCandidate[];
  readonly limitations: readonly string[];
}

const fail = (): never => {
  throw new Error('invalid normalized input');
};
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const dense = (v: unknown): v is readonly unknown[] =>
  Array.isArray(v) && v.every((_, i) => i in v);
const id = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v);
const workload = (v: unknown): v is VeleroWorkloadIdentity =>
  record(v) && id(v.namespace) && id(v.kind) && id(v.name);
const volume = (v: unknown): v is VeleroRequiredVolume =>
  record(v) && id(v.name) && (v.claimName === undefined || id(v.claimName));
const wk = (v: VeleroWorkloadIdentity) => JSON.stringify([v.namespace, v.kind, v.name]);
const vk = (v: VeleroRequiredVolume) => JSON.stringify([v.name, v.claimName ?? null]);
const sk = (ns: string, name: string) => JSON.stringify([ns, name]);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const ref = (namespace: string, name: string): VeleroScheduleRef => ({
  namespace,
  name,
  id: `${namespace}/${name}`,
});

/** Composes evidence inside each schedule so separate backups never imply one joint recovery point. */
export function reviewVeleroScheduleCopyCoverage(
  input: VeleroScheduleCopyCoverageInput,
): VeleroScheduleCopyCoverageReport {
  if (
    !record(input) ||
    typeof input.inventoryComplete !== 'boolean' ||
    !workload(input.workload) ||
    typeof input.requireCoSelection !== 'boolean' ||
    !dense(input.requiredVolumes) ||
    !dense(input.schedules) ||
    input.requiredVolumes.length > LIMIT ||
    input.schedules.length > LIMIT
  )
    fail();
  const requirements = new Map<string, VeleroRequiredVolume>();
  for (const v of input.requiredVolumes) {
    if (!volume(v)) fail();
    const normalized = {
      name: v.name,
      ...(v.claimName === undefined ? {} : { claimName: v.claimName }),
    };
    if (requirements.has(vk(normalized))) fail();
    requirements.set(vk(normalized), normalized);
  }
  let refs = 0;
  const grouped = new Map<string, VeleroScheduleCopyObservation[]>();
  for (const s of input.schedules) {
    if (
      !record(s) ||
      !id(s.namespace) ||
      !id(s.name) ||
      !['enabled', 'paused', 'unknown'].includes(s.state as string) ||
      !record(s.source) ||
      typeof s.source.file !== 'string' ||
      !/^[A-Za-z0-9_./-]{1,256}$/.test(s.source.file) ||
      !Number.isSafeInteger(s.source.line) ||
      s.source.line <= 0
    )
      fail();
    if (
      !record(s.workloadSelection) ||
      !['explicit', 'unknown'].includes(s.workloadSelection.kind as string) ||
      !record(s.volumeSelection) ||
      !['explicit', 'unknown'].includes(s.volumeSelection.kind as string)
    )
      fail();
    if (s.workloadSelection.kind === 'explicit') {
      if (
        !dense(s.workloadSelection.workloads) ||
        s.workloadSelection.workloads.length > LIMIT ||
        !s.workloadSelection.workloads.every(workload)
      )
        fail();
      refs += s.workloadSelection.workloads.length;
    }
    if (s.volumeSelection.kind === 'explicit') {
      if (
        !dense(s.volumeSelection.included) ||
        s.volumeSelection.included.length > LIMIT ||
        !s.volumeSelection.included.every(volume)
      )
        fail();
      refs += s.volumeSelection.included.length;
    }
    const key = sk(s.namespace, s.name);
    grouped.set(key, [...(grouped.get(key) ?? []), s]);
  }
  if (refs > REF_LIMIT) fail();

  const candidates: VeleroScheduleCandidate[] = [];
  const jointlySelectedSchedules: VeleroScheduleRef[] = [];
  const independently = new Map<string, VeleroRequiredVolume>();
  let unresolved = false;
  let activeWorkload = false;
  for (const observations of grouped.values()) {
    const first = observations[0]!;
    const scheduleRef = ref(first.namespace, first.name);
    const signature = (s: VeleroScheduleCopyObservation) =>
      JSON.stringify([
        s.state,
        s.workloadSelection.kind === 'unknown'
          ? 'unknown'
          : [...new Set(s.workloadSelection.workloads.map(wk))].sort(),
        s.volumeSelection.kind === 'unknown'
          ? 'unknown'
          : [...new Set(s.volumeSelection.included.map(vk))].sort(),
      ]);
    const conflict = observations.some((s) => signature(s) !== signature(first));
    const reasons: VeleroScheduleCandidate['uncertaintyReasons'][number][] = [];
    if (conflict) reasons.push('conflicting-declarations');
    const selection = first.workloadSelection;
    const selected =
      !conflict &&
      selection.kind === 'explicit' &&
      selection.workloads.some((w) => wk(w) === wk(input.workload));
    const unknownWorkload = conflict || selection.kind === 'unknown';
    if (unknownWorkload)
      reasons.push(conflict ? 'conflicting-declarations' : 'unknown-workload-selection');
    let selectedVolumes: VeleroRequiredVolume[] = [];
    let missingVolumes: VeleroRequiredVolume[] = [...requirements.values()];
    if (selected && first.state === 'enabled') activeWorkload = true;
    if (selected && first.volumeSelection.kind === 'explicit') {
      const included = new Set(first.volumeSelection.included.map(vk));
      selectedVolumes = [...requirements].filter(([vkey]) => included.has(vkey)).map(([, v]) => v);
      missingVolumes = [...requirements].filter(([vkey]) => !included.has(vkey)).map(([, v]) => v);
      if (first.state === 'enabled') for (const v of selectedVolumes) independently.set(vk(v), v);
      if (first.state === 'enabled' && missingVolumes.length === 0)
        jointlySelectedSchedules.push(scheduleRef);
    } else if (selected && first.volumeSelection.kind === 'unknown') {
      reasons.push('unknown-volume-selection');
    }
    if (selected && first.state === 'unknown') reasons.push('unknown-enabled-state');
    if (
      unknownWorkload ||
      (selected && (first.volumeSelection.kind === 'unknown' || first.state === 'unknown'))
    )
      unresolved = true;
    candidates.push({
      schedule: scheduleRef,
      state: first.state,
      workloadSelected: unknownWorkload ? 'unknown' : selected,
      selectedVolumes: selectedVolumes.sort((a, b) => cmp(vk(a), vk(b))),
      missingVolumes: missingVolumes.sort((a, b) => cmp(vk(a), vk(b))),
      uncertaintyReasons: [...new Set(reasons)],
    });
  }
  candidates.sort((a, b) => cmp(a.schedule.id, b.schedule.id));
  jointlySelectedSchedules.sort((a, b) => cmp(a.id, b.id));
  const activeIndividual =
    activeWorkload && [...independently.values()].length === requirements.size;
  const complete = jointlySelectedSchedules.length > 0;
  const satisfied: boolean | 'unknown' = input.requireCoSelection
    ? complete || !input.inventoryComplete || unresolved
      ? complete
        ? true
        : 'unknown'
      : false
    : activeIndividual || complete || !input.inventoryComplete || unresolved
      ? activeIndividual || complete
        ? true
        : 'unknown'
      : false;
  return {
    checkerVersion: VELERO_SCHEDULE_COPY_COVERAGE_VERSION,
    evidenceLevel: 'model_inferred',
    inventoryComplete: input.inventoryComplete,
    requireCoSelection: input.requireCoSelection,
    satisfied,
    jointlySelectedSchedules,
    independentlyProtectedVolumes: [...independently.values()].sort((a, b) => cmp(vk(a), vk(b))),
    candidates,
    limitations: [
      'The assessment uses caller supplied normalized declarations and remains model_inferred.',
      'Schedule selection does not demonstrate backup execution, data existence, integrity, recoverability, or point-in-time consistency.',
      'No cluster was inspected, Velero command was run, or retention policy was changed.',
    ],
  };
}
