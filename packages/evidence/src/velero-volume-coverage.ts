/**
 * Offline RecoveryGuard assessment of caller-normalized Velero volume-data coverage.
 * Workload object selection is tracked separately from volume data inclusion.
 * No cluster access, backup execution, storage credentials, or restore claims are involved.
 */
export const VELERO_VOLUME_COVERAGE_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const REF_LIMIT = 10000;

export interface VeleroWorkloadIdentity {
  readonly namespace: string;
  readonly kind: string;
  readonly name: string;
}

export interface RequiredPersistentVolume {
  readonly workload: VeleroWorkloadIdentity;
  readonly volumeName: string;
  readonly claimName?: string;
}

export type VeleroVolumeRef = RequiredPersistentVolume;

export type VeleroSelection =
  | { readonly kind: 'explicit'; readonly workloads: readonly VeleroWorkloadIdentity[] }
  | { readonly kind: 'unknown' };

export type VeleroVolumeDataSelection =
  | {
      readonly kind: 'explicit';
      readonly included: readonly VeleroVolumeRef[];
      readonly excluded: readonly VeleroVolumeRef[];
    }
  | { readonly kind: 'unknown' };

export type VeleroScheduleState = 'enabled' | 'disabled' | 'unknown';

export interface VeleroScheduleVolumeObservation {
  readonly namespace: string;
  readonly name: string;
  readonly state: VeleroScheduleState;
  /** Workloads whose object definitions are selected by this schedule. */
  readonly selection: VeleroSelection;
  /** Effective volume-data selection, including snapshot or filesystem backup. */
  readonly volumeData: VeleroVolumeDataSelection;
  readonly source: VeleroVolumeSource;
}

export interface VeleroAlternateVolumeObservation {
  readonly namespace: string;
  readonly name: string;
  readonly state: VeleroScheduleState;
  readonly volumes: VeleroVolumeDataSelection;
  readonly source: VeleroVolumeSource;
}

export interface VeleroVolumeSource {
  readonly file: string;
  readonly line: number;
}

export interface VeleroVolumeCoverageInput {
  readonly inventoryComplete: boolean;
  readonly requiredVolumes: readonly RequiredPersistentVolume[];
  readonly schedules: readonly VeleroScheduleVolumeObservation[];
  /** Explicitly established non-schedule mechanisms, such as an enabled filesystem backup. */
  readonly alternateMechanisms: readonly VeleroAlternateVolumeObservation[];
}

export type VeleroVolumeCoverageStatus =
  'covered' | 'excluded' | 'disabled-only' | 'absent' | 'unknown';
export type VeleroVolumeUncertaintyReason =
  | 'incomplete-inventory'
  | 'unknown-workload-selection'
  | 'unknown-volume-data-selection'
  | 'unknown-enabled-state'
  | 'conflicting-declarations'
  | 'volume-identity-mismatch';
export type VeleroVolumeConflictReason =
  'state-mismatch' | 'workload-selection-mismatch' | 'volume-data-mismatch';

export interface VeleroScheduleRef {
  readonly namespace: string;
  readonly name: string;
  readonly id: string;
}

export interface VeleroVolumeAssessment {
  readonly volume: RequiredPersistentVolume;
  readonly status: VeleroVolumeCoverageStatus;
  readonly workloadDefinitionSchedules: readonly VeleroScheduleRef[];
  readonly coveringSchedules: readonly VeleroScheduleRef[];
  readonly excludingSchedules: readonly VeleroScheduleRef[];
  readonly alternateMechanisms: readonly VeleroScheduleRef[];
  readonly sources: readonly VeleroVolumeSource[];
  readonly uncertaintyReasons: readonly VeleroVolumeUncertaintyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroVolumeConflict {
  readonly id: string;
  readonly namespace: string;
  readonly name: string;
  readonly reasons: readonly VeleroVolumeConflictReason[];
  readonly sources: readonly VeleroVolumeSource[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroVolumeCoverageReport {
  readonly checkerVersion: typeof VELERO_VOLUME_COVERAGE_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly inventoryComplete: boolean;
  readonly assessments: readonly VeleroVolumeAssessment[];
  readonly conflicts: readonly VeleroVolumeConflict[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Declared volume-data coverage does not demonstrate backup execution, snapshot or filesystem data existence, integrity, recoverability, or RPO compliance.',
  'Backing up a workload object definition is not treated as backing up its persistent volume data.',
  'Unknown selectors, inherited defaults, and unresolved effective inclusion remain unknown; no Velero defaults are inferred.',
  'Only alternate mechanisms explicitly supplied as enabled and explicitly including a required volume count as coverage.',
  'No cluster was inspected, no backup or restore was run, and no storage credentials were accessed.',
  'All outputs are model_inferred configuration observations only.',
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
function source(value: unknown): value is VeleroVolumeSource {
  return (
    record(value) &&
    typeof value.file === 'string' &&
    /^[A-Za-z0-9_./-]{1,256}$/.test(value.file) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0
  );
}
function workload(value: unknown): value is VeleroWorkloadIdentity {
  return record(value) && id(value.namespace) && id(value.kind) && id(value.name);
}
function volume(value: unknown): value is VeleroVolumeRef {
  return (
    record(value) &&
    workload(value.workload) &&
    id(value.volumeName) &&
    (value.claimName === undefined || id(value.claimName))
  );
}
function workloadKey(w: VeleroWorkloadIdentity): string {
  return JSON.stringify([w.namespace, w.kind, w.name]);
}
function volumeKey(v: VeleroVolumeRef): string {
  return JSON.stringify([workloadKey(v.workload), v.volumeName, v.claimName ?? null]);
}
function volumeBaseKey(v: VeleroVolumeRef): string {
  return JSON.stringify([workloadKey(v.workload), v.volumeName]);
}
function hasClaimMismatch(keys: readonly string[], required: RequiredPersistentVolume): boolean {
  const base = volumeBaseKey(required);
  const key = volumeKey(required);
  return keys.some((candidate) => {
    const [workload, volumeName] = JSON.parse(candidate) as [string, string, string | null];
    return JSON.stringify([workload, volumeName]) === base && candidate !== key;
  });
}
function scheduleKey(ns: string, name: string): string {
  return JSON.stringify([ns, name]);
}
function ref(ns: string, name: string): VeleroScheduleRef {
  return { namespace: ns, name, id: `${ns}/${name}` };
}
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function cmpRef(a: VeleroScheduleRef, b: VeleroScheduleRef): number {
  return cmp(a.id, b.id);
}
function cmpVolume(a: RequiredPersistentVolume, b: RequiredPersistentVolume): number {
  return cmp(volumeKey(a), volumeKey(b));
}
function normSelection(value: unknown): {
  kind: 'explicit' | 'unknown';
  keys: readonly string[];
  signature: string;
} {
  if (!record(value)) fail();
  if (value.kind === 'unknown') return { kind: 'unknown', keys: [], signature: 'unknown' };
  if (value.kind !== 'explicit' || !dense(value.workloads) || value.workloads.length > ITEM_LIMIT)
    fail();
  const keys = new Set<string>();
  for (const entry of value.workloads) {
    if (!workload(entry)) fail();
    keys.add(workloadKey(entry));
  }
  const sorted = [...keys].sort(cmp);
  return { kind: 'explicit', keys: sorted, signature: JSON.stringify(sorted) };
}
function normData(value: unknown): {
  kind: 'explicit' | 'unknown';
  included: readonly string[];
  excluded: readonly string[];
  signature: string;
} {
  if (!record(value)) fail();
  if (value.kind === 'unknown')
    return { kind: 'unknown', included: [], excluded: [], signature: 'unknown' };
  if (
    value.kind !== 'explicit' ||
    !dense(value.included) ||
    !dense(value.excluded) ||
    value.included.length + value.excluded.length > ITEM_LIMIT
  )
    fail();
  const included = new Set<string>();
  const excluded = new Set<string>();
  for (const entry of value.included) {
    if (!volume(entry)) fail();
    included.add(volumeKey(entry));
  }
  for (const entry of value.excluded) {
    if (!volume(entry)) fail();
    const key = volumeKey(entry);
    if (included.has(key)) fail();
    excluded.add(key);
  }
  const inc = [...included].sort(cmp);
  const exc = [...excluded].sort(cmp);
  return { kind: 'explicit', included: inc, excluded: exc, signature: JSON.stringify([inc, exc]) };
}

/** Evaluates required volume identities against normalized schedule and alternate-mechanism declarations. */
export function reviewVeleroVolumeCoverage(
  input: VeleroVolumeCoverageInput,
): VeleroVolumeCoverageReport {
  if (
    !record(input) ||
    typeof input.inventoryComplete !== 'boolean' ||
    !dense(input.requiredVolumes) ||
    !dense(input.schedules) ||
    !dense(input.alternateMechanisms)
  )
    fail();
  if (
    [input.requiredVolumes.length, input.schedules.length, input.alternateMechanisms.length].some(
      (n) => n > ITEM_LIMIT,
    )
  )
    fail();
  const requirements = new Map<string, RequiredPersistentVolume>();
  for (const item of input.requiredVolumes) {
    if (!volume(item)) fail();
    const normalized: RequiredPersistentVolume = {
      workload: {
        namespace: item.workload.namespace,
        kind: item.workload.kind,
        name: item.workload.name,
      },
      volumeName: item.volumeName,
      ...(item.claimName === undefined ? {} : { claimName: item.claimName }),
    };
    const key = volumeKey(normalized);
    if (requirements.has(key)) fail();
    requirements.set(key, normalized);
  }
  const schedules = new Map<
    string,
    Array<{
      state: VeleroScheduleState;
      selection: ReturnType<typeof normSelection>;
      data: ReturnType<typeof normData>;
      source: VeleroVolumeSource;
    }>
  >();
  const alternates = new Map<
    string,
    Array<{
      state: VeleroScheduleState;
      data: ReturnType<typeof normData>;
      source: VeleroVolumeSource;
    }>
  >();
  let refs = 0;
  for (const item of input.schedules) {
    if (
      !record(item) ||
      !id(item.namespace) ||
      !id(item.name) ||
      !['enabled', 'disabled', 'unknown'].includes(item.state as string) ||
      !source(item.source)
    )
      fail();
    const selection = normSelection(item.selection);
    const data = normData(item.volumeData);
    refs += selection.keys.length + data.included.length + data.excluded.length;
    const key = scheduleKey(item.namespace, item.name);
    const bucket = schedules.get(key) ?? [];
    bucket.push({
      state: item.state as VeleroScheduleState,
      selection,
      data,
      source: { file: item.source.file, line: item.source.line },
    });
    schedules.set(key, bucket);
  }
  for (const item of input.alternateMechanisms) {
    if (
      !record(item) ||
      !id(item.namespace) ||
      !id(item.name) ||
      !['enabled', 'disabled', 'unknown'].includes(item.state as string) ||
      !source(item.source)
    )
      fail();
    const data = normData(item.volumes);
    refs += data.included.length + data.excluded.length;
    const key = scheduleKey(item.namespace, item.name);
    const bucket = alternates.get(key) ?? [];
    bucket.push({
      state: item.state as VeleroScheduleState,
      data,
      source: { file: item.source.file, line: item.source.line },
    });
    alternates.set(key, bucket);
  }
  if (refs > REF_LIMIT) fail();
  const conflicts: VeleroVolumeConflict[] = [];
  const conflicted = new Map<string, readonly string[]>();
  const conflictedAlternates = new Map<string, readonly string[]>();
  for (const [key, observations] of schedules) {
    const a = observations[0]!;
    const reasons: VeleroVolumeConflictReason[] = [];
    if (observations.some((x) => x.state !== a.state)) reasons.push('state-mismatch');
    if (observations.some((x) => x.selection.signature !== a.selection.signature))
      reasons.push('workload-selection-mismatch');
    if (observations.some((x) => x.data.signature !== a.data.signature))
      reasons.push('volume-data-mismatch');
    if (reasons.length) {
      const [namespace, name] = JSON.parse(key) as [string, string];
      conflicted.set(key, reasons);
      conflicts.push({
        id: `${namespace}/${name}`,
        namespace,
        name,
        reasons,
        sources: observations
          .map((x) => x.source)
          .sort((x, y) => cmp(`${x.file}:${x.line}`, `${y.file}:${y.line}`)),
        evidenceLevel: 'model_inferred',
      });
    }
  }
  for (const [key, observations] of alternates) {
    const a = observations[0]!;
    const reasons: VeleroVolumeConflictReason[] = [];
    if (observations.some((x) => x.state !== a.state)) reasons.push('state-mismatch');
    if (observations.some((x) => x.data.signature !== a.data.signature))
      reasons.push('volume-data-mismatch');
    if (reasons.length) {
      const [namespace, name] = JSON.parse(key) as [string, string];
      conflictedAlternates.set(key, reasons);
      conflicts.push({
        id: `${namespace}/${name}`,
        namespace,
        name,
        reasons,
        sources: observations
          .map((x) => x.source)
          .sort((x, y) => cmp(`${x.file}:${x.line}`, `${y.file}:${y.line}`)),
        evidenceLevel: 'model_inferred',
      });
    }
  }
  const assessments = [...requirements.entries()]
    .map(([key, required]) => {
      const definition: VeleroScheduleRef[] = [];
      const covered: VeleroScheduleRef[] = [];
      const excluded: VeleroScheduleRef[] = [];
      const alt: VeleroScheduleRef[] = [];
      const unknown: VeleroVolumeUncertaintyReason[] = [];
      const sources: VeleroVolumeSource[] = [];
      let disabled = false;
      let active = false;
      for (const [sid, observations] of schedules) {
        const first = observations[0]!;
        const [ns, name] = JSON.parse(sid) as [string, string];
        const scheduleRef = ref(ns, name);
        if (conflicted.has(sid)) {
          const implicated = observations.some(
            (x) =>
              x.selection.kind === 'unknown' ||
              x.selection.keys.includes(workloadKey(required.workload)) ||
              x.data.kind === 'unknown' ||
              x.data.included.includes(key) ||
              x.data.excluded.includes(key),
          );
          if (implicated) {
            unknown.push('conflicting-declarations');
            sources.push(...observations.map((x) => x.source));
          }
          continue;
        }
        const selected =
          first.selection.kind === 'explicit' &&
          first.selection.keys.includes(workloadKey(required.workload));
        if (selected) {
          definition.push(scheduleRef);
          sources.push(first.source);
        }
        if (first.selection.kind === 'unknown') {
          unknown.push('unknown-workload-selection');
          sources.push(first.source);
          continue;
        }
        if (!selected) continue;
        if (first.data.kind === 'unknown') {
          unknown.push('unknown-volume-data-selection');
          sources.push(first.source);
          continue;
        }
        if (hasClaimMismatch([...first.data.included, ...first.data.excluded], required)) {
          unknown.push('volume-identity-mismatch');
          sources.push(first.source);
          continue;
        }
        if (first.state === 'unknown') {
          unknown.push('unknown-enabled-state');
          sources.push(first.source);
          continue;
        }
        if (first.data.included.includes(key)) {
          if (first.state === 'enabled') {
            covered.push(scheduleRef);
            active = true;
          } else disabled = true;
        }
        if (first.data.excluded.includes(key)) {
          if (first.state === 'enabled') excluded.push(scheduleRef);
          else if (first.state === 'disabled') disabled = true;
        }
      }
      for (const [sid, observations] of alternates) {
        const first = observations[0]!;
        const [ns, name] = JSON.parse(sid) as [string, string];
        const r = ref(ns, name);
        if (conflictedAlternates.has(sid)) {
          const implicated = observations.some(
            (x) =>
              x.data.kind === 'unknown' ||
              x.data.included.includes(key) ||
              x.data.excluded.includes(key),
          );
          if (implicated) {
            unknown.push('conflicting-declarations');
            sources.push(...observations.map((x) => x.source));
          }
          continue;
        }
        if (first.data.kind === 'unknown') {
          unknown.push('unknown-volume-data-selection');
          sources.push(first.source);
          continue;
        }
        if (hasClaimMismatch([...first.data.included, ...first.data.excluded], required)) {
          unknown.push('volume-identity-mismatch');
          sources.push(first.source);
          continue;
        }
        if (first.data.included.includes(key)) {
          sources.push(first.source);
          if (first.state === 'enabled') {
            alt.push(r);
            active = true;
          } else if (first.state === 'unknown') unknown.push('unknown-enabled-state');
          else disabled = true;
        }
      }
      const reasons = [...new Set(unknown)];
      if (!input.inventoryComplete && (!active || reasons.length))
        reasons.push('incomplete-inventory');
      const status: VeleroVolumeCoverageStatus = active
        ? 'covered'
        : reasons.length
          ? 'unknown'
          : excluded.length
            ? 'excluded'
            : disabled
              ? 'disabled-only'
              : input.inventoryComplete
                ? 'absent'
                : 'unknown';
      return {
        volume: required,
        status,
        workloadDefinitionSchedules: definition.sort(cmpRef),
        coveringSchedules: covered.sort(cmpRef),
        excludingSchedules: excluded.sort(cmpRef),
        alternateMechanisms: alt.sort(cmpRef),
        sources: [...new Map(sources.map((s) => [`${s.file}:${s.line}`, s])).values()].sort(
          (a, b) => cmp(`${a.file}:${a.line}`, `${b.file}:${b.line}`),
        ),
        uncertaintyReasons: reasons.sort(cmp),
        evidenceLevel: 'model_inferred' as const,
      };
    })
    .sort((a, b) => cmpVolume(a.volume, b.volume));
  return {
    checkerVersion: VELERO_VOLUME_COVERAGE_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    inventoryComplete: input.inventoryComplete,
    assessments,
    conflicts: conflicts.sort((a, b) => cmp(a.id, b.id)),
    limitations: LIMITATIONS,
  };
}
