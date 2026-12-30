/** Offline comparison of caller-normalized Velero schedule activation across revisions. */
export const VELERO_SCHEDULE_PAUSES_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const REF_LIMIT = 10000;

export interface VeleroWorkloadRef {
  readonly scope: 'namespace' | 'cluster';
  readonly namespace?: string;
  readonly name: string;
}

export interface VeleroSchedulePauseObservation {
  readonly namespace: string;
  readonly name: string;
  readonly paused: boolean | 'unknown';
  readonly membership:
    | { readonly status: 'unknown'; readonly revision: string; readonly complete: boolean }
    | {
        readonly status: 'explicit';
        readonly revision: string;
        readonly complete: boolean;
        readonly workloads: readonly VeleroWorkloadRef[];
      };
}

export interface VeleroSchedulePauseSnapshot {
  readonly revision: string;
  readonly complete: boolean;
  readonly schedules: readonly VeleroSchedulePauseObservation[];
}

export interface VeleroSchedulePausesInput {
  readonly beforeRevision: string;
  readonly afterRevision: string;
  readonly before: VeleroSchedulePauseSnapshot;
  readonly after: VeleroSchedulePauseSnapshot;
  readonly protectedWorkloads: readonly VeleroWorkloadRef[];
}

export interface VeleroScheduleRef {
  readonly namespace: string;
  readonly name: string;
  readonly id: string;
}
export type VeleroSchedulePauseFindingStatus = 'uncovered' | 'unknown';
export type VeleroSchedulePauseDiagnostic =
  'incomplete-snapshot' | 'unknown-activation' | 'unknown-membership' | 'stale-membership';

export interface VeleroSchedulePauseFinding {
  readonly workload: VeleroWorkloadRef;
  readonly status: VeleroSchedulePauseFindingStatus;
  readonly pausedSchedules: readonly VeleroScheduleRef[];
  readonly activeSchedules: readonly VeleroScheduleRef[];
  readonly diagnostics: readonly VeleroSchedulePauseDiagnostic[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroSchedulePausesReport {
  readonly checkerVersion: typeof VELERO_SCHEDULE_PAUSES_VERSION;
  readonly agentId: 'recovery-guard';
  readonly beforeRevision: string;
  readonly afterRevision: string;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly VeleroSchedulePauseFinding[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Caller-provided normalized configuration does not establish schedule execution, backup success, or recoverability.',
  'Schedule membership, pause state, revision identity, and observation completeness are caller claims; no cluster is queried.',
  'Only explicit namespace-scoped and cluster-scoped workload references are compared; Velero selector semantics and defaults are not inferred.',
  'All findings are model_inferred configuration evidence. No backup or restore is asserted to have completed.',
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
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function workloadKey(w: VeleroWorkloadRef): string {
  return JSON.stringify([w.scope, w.namespace ?? null, w.name]);
}
function scheduleRef(namespace: string, name: string): VeleroScheduleRef {
  return { namespace, name, id: `${namespace}/${name}` };
}
function normalizeWorkload(value: unknown): VeleroWorkloadRef {
  if (!record(value) || !id(value.name)) fail();
  if (value.scope === 'cluster' && value.namespace === undefined)
    return { scope: 'cluster', name: value.name };
  if (value.scope === 'namespace' && id(value.namespace))
    return { scope: 'namespace', namespace: value.namespace, name: value.name };
  fail();
}

interface Schedule {
  ref: VeleroScheduleRef;
  paused: boolean | 'unknown';
  membership: 'unknown' | 'explicit';
  complete: boolean;
  revision: string;
  workloads: Set<string>;
}
function normalizeSnapshot(
  value: unknown,
  expectedRevision: string,
): { complete: boolean; schedules: Map<string, Schedule> } {
  if (
    !record(value) ||
    value.revision !== expectedRevision ||
    typeof value.complete !== 'boolean' ||
    !dense(value.schedules) ||
    value.schedules.length > ITEM_LIMIT
  )
    fail();
  const schedules = new Map<string, Schedule>();
  let refs = 0;
  for (const raw of value.schedules) {
    if (
      !record(raw) ||
      !id(raw.namespace) ||
      !id(raw.name) ||
      (raw.paused !== true && raw.paused !== false && raw.paused !== 'unknown') ||
      !record(raw.membership)
    )
      fail();
    const m = raw.membership;
    if (
      typeof m.complete !== 'boolean' ||
      !id(m.revision) ||
      (m.status !== 'unknown' && m.status !== 'explicit')
    )
      fail();
    const workloads = new Set<string>();
    if (m.status === 'explicit') {
      if (!dense(m.workloads) || m.workloads.length > ITEM_LIMIT) fail();
      refs += m.workloads.length;
      if (refs > REF_LIMIT) fail();
      for (const entry of m.workloads) {
        const normalized = normalizeWorkload(entry);
        const key = workloadKey(normalized);
        if (workloads.has(key)) fail();
        workloads.add(key);
      }
    }
    const ref = scheduleRef(raw.namespace, raw.name);
    if (schedules.has(ref.id)) fail();
    schedules.set(ref.id, {
      ref,
      paused: raw.paused,
      membership: m.status,
      complete: m.complete,
      revision: m.revision,
      workloads,
    });
  }
  return { complete: value.complete, schedules };
}

/** Compare effective pause and explicit workload membership across two caller-supplied revisions. */
export function reviewVeleroSchedulePauses(
  input: VeleroSchedulePausesInput,
): VeleroSchedulePausesReport {
  if (
    !record(input) ||
    !id(input.beforeRevision) ||
    !id(input.afterRevision) ||
    input.beforeRevision === input.afterRevision ||
    !dense(input.protectedWorkloads) ||
    input.protectedWorkloads.length > ITEM_LIMIT
  )
    fail();
  const before = normalizeSnapshot(input.before, input.beforeRevision);
  const after = normalizeSnapshot(input.after, input.afterRevision);
  const protectedByKey = new Map<string, VeleroWorkloadRef>();
  for (const raw of input.protectedWorkloads) {
    const w = normalizeWorkload(raw);
    const key = workloadKey(w);
    if (protectedByKey.has(key)) fail();
    protectedByKey.set(key, w);
  }
  const findings: VeleroSchedulePauseFinding[] = [];
  for (const [key, workload] of [...protectedByKey].sort(([a], [b]) => cmp(a, b))) {
    const priorActive = [...before.schedules.values()].filter(
      (s) =>
        s.paused === false &&
        s.membership === 'explicit' &&
        s.complete &&
        s.revision === input.beforeRevision &&
        s.workloads.has(key),
    );
    if (priorActive.length === 0) continue;
    const newlyPaused = priorActive.flatMap((old) => {
      const current = after.schedules.get(old.ref.id);
      return current?.paused === true &&
        current.membership === 'explicit' &&
        current.workloads.has(key)
        ? [current.ref]
        : [];
    });
    if (newlyPaused.length === 0) continue;
    const diagnostics = new Set<VeleroSchedulePauseDiagnostic>();
    if (!before.complete || !after.complete) diagnostics.add('incomplete-snapshot');
    const active: VeleroScheduleRef[] = [];
    for (const schedule of after.schedules.values()) {
      if (
        schedule.paused === false &&
        schedule.membership === 'explicit' &&
        schedule.complete &&
        schedule.revision === input.afterRevision &&
        schedule.workloads.has(key)
      )
        active.push(schedule.ref);
      if (schedule.membership === 'unknown') diagnostics.add('unknown-membership');
      else if (schedule.revision !== input.afterRevision || !schedule.complete)
        diagnostics.add(
          schedule.revision !== input.afterRevision ? 'stale-membership' : 'unknown-membership',
        );
      if (schedule.paused === 'unknown') diagnostics.add('unknown-activation');
    }
    newlyPaused.sort((a, b) => cmp(a.id, b.id));
    active.sort((a, b) => cmp(a.id, b.id));
    if (active.length) continue;
    findings.push({
      workload,
      status: diagnostics.size ? 'unknown' : 'uncovered',
      pausedSchedules: newlyPaused,
      activeSchedules: active,
      diagnostics: [...diagnostics].sort(cmp),
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    checkerVersion: VELERO_SCHEDULE_PAUSES_VERSION,
    agentId: 'recovery-guard',
    beforeRevision: input.beforeRevision,
    afterRevision: input.afterRevision,
    evidenceLevel: 'model_inferred',
    findings,
    limitations: [...LIMITATIONS],
  };
}
