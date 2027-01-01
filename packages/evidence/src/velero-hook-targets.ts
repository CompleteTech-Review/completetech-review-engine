/** Offline check that normalized Velero backup hooks target containers in a workload snapshot. */
export const VELERO_HOOK_TARGETS_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const CONTAINER_REF_LIMIT = 10000;
const EXPANSION_LIMIT = 5000;

export interface VeleroHookScheduleRef {
  readonly namespace: string;
  readonly name: string;
}

export interface VeleroHookSource {
  readonly file: string;
  readonly line: number;
}

export interface VeleroHookWorkloadTarget {
  readonly namespace: string;
  readonly kind: string;
  readonly name: string;
  readonly podTemplateId: string;
}

export type VeleroHookSelection =
  | {
      readonly status: 'resolved';
      readonly targets: readonly VeleroHookWorkloadTarget[];
    }
  | { readonly status: 'ambiguous' }
  | { readonly status: 'unresolved' };

export type VeleroHookContainerTarget =
  | { readonly mode: 'explicit'; readonly container: string }
  | { readonly mode: 'default' }
  | { readonly mode: 'ambiguous' };

export interface VeleroHookDeclaration {
  readonly schedule: VeleroHookScheduleRef;
  readonly hookName: string;
  readonly source: VeleroHookSource;
  readonly selection: VeleroHookSelection;
  readonly containerTarget: VeleroHookContainerTarget;
}

export interface VeleroSnapshotWorkload extends VeleroHookWorkloadTarget {
  readonly containersComplete: boolean;
  readonly containers: readonly string[];
}

export interface VeleroWorkloadSnapshot {
  readonly revision: string;
  readonly complete: boolean;
  readonly workloads: readonly VeleroSnapshotWorkload[];
}

export interface VeleroHookTargetsInput {
  readonly snapshot: VeleroWorkloadSnapshot;
  readonly hooks: readonly VeleroHookDeclaration[];
}

export type VeleroHookTargetStatus =
  | 'matched'
  | 'missing-container'
  | 'missing-workload'
  | 'no-targets'
  | 'ambiguous'
  | 'unresolved'
  | 'unknown';

export type VeleroHookTargetReason =
  | 'ambiguous-container'
  | 'ambiguous-selection'
  | 'container-not-in-complete-inventory'
  | 'duplicate-workload-identity'
  | 'empty-selection'
  | 'incomplete-inventory'
  | 'partial-workload-data'
  | 'unresolved-default-container'
  | 'unresolved-selection'
  | 'workload-not-in-complete-inventory';

export interface VeleroHookTargetAssessment {
  readonly schedule: VeleroHookScheduleRef;
  readonly hookName: string;
  readonly source: VeleroHookSource;
  readonly target?: VeleroHookWorkloadTarget;
  readonly container?: string;
  readonly status: VeleroHookTargetStatus;
  readonly reason?: VeleroHookTargetReason;
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroHookTargetsReport {
  readonly checkerVersion: typeof VELERO_HOOK_TARGETS_VERSION;
  readonly agentId: 'recovery-guard';
  readonly revision: string;
  readonly inventoryComplete: boolean;
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly VeleroHookTargetAssessment[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Inputs are caller-normalized declarations; selector parsing, manifest loading, and provenance authentication are outside this check.',
  'Command arguments and environment data are discarded and never included in the report.',
  'Default containers are not inferred; unresolved default targets, ambiguous selections, duplicated workload identities, and partial inventories stay separated from confirmed missing containers.',
  'Results are model_inferred configuration observations; they do not establish command execution, backup success, or restore drill evidence.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) if (!(i in value)) return false;
  return true;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function isSourceFile(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_./-]{1,256}$/.test(value);
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function workloadKey(target: VeleroHookWorkloadTarget): string {
  return JSON.stringify([target.namespace, target.kind, target.name, target.podTemplateId]);
}

function parseWorkloadTarget(value: unknown): VeleroHookWorkloadTarget {
  if (
    !isRecord(value) ||
    !isIdentifier(value.namespace) ||
    !isIdentifier(value.kind) ||
    !isIdentifier(value.name) ||
    !isIdentifier(value.podTemplateId)
  ) {
    fail();
  }
  return {
    namespace: value.namespace,
    kind: value.kind,
    name: value.name,
    podTemplateId: value.podTemplateId,
  };
}

function parseScheduleRef(value: unknown): VeleroHookScheduleRef {
  if (!isRecord(value) || !isIdentifier(value.namespace) || !isIdentifier(value.name)) fail();
  return { namespace: value.namespace, name: value.name };
}

function parseSourceRef(value: unknown): VeleroHookSource {
  if (!isRecord(value) || !isSourceFile(value.file) || !isPositiveSafeInt(value.line)) fail();
  return { file: value.file, line: value.line };
}

function parseSelection(value: unknown): VeleroHookSelection {
  if (!isRecord(value)) fail();
  if (value.status === 'ambiguous' || value.status === 'unresolved') {
    return { status: value.status };
  }
  if (value.status !== 'resolved' || !isDenseArray(value.targets)) fail();
  if (value.targets.length > ITEM_LIMIT) fail();
  const seen = new Set<string>();
  const targets: VeleroHookWorkloadTarget[] = [];
  for (const rawTarget of value.targets) {
    const target = parseWorkloadTarget(rawTarget);
    const key = workloadKey(target);
    if (!seen.has(key)) {
      seen.add(key);
      targets.push(target);
    }
  }
  targets.sort((a, b) => compareText(workloadKey(a), workloadKey(b)));
  return { status: 'resolved', targets };
}

function parseContainerTarget(value: unknown): VeleroHookContainerTarget {
  if (!isRecord(value)) fail();
  if (value.mode === 'default' || value.mode === 'ambiguous') {
    return { mode: value.mode };
  }
  if (value.mode !== 'explicit' || !isIdentifier(value.container)) fail();
  return { mode: 'explicit', container: value.container };
}

interface NormalizedWorkload {
  readonly target: VeleroHookWorkloadTarget;
  readonly containersComplete: boolean;
  readonly containers: ReadonlySet<string>;
}

function compareAssessments(a: VeleroHookTargetAssessment, b: VeleroHookTargetAssessment): number {
  return (
    compareText(a.schedule.namespace, b.schedule.namespace) ||
    compareText(a.schedule.name, b.schedule.name) ||
    compareText(a.hookName, b.hookName) ||
    compareText(a.source.file, b.source.file) ||
    a.source.line - b.source.line ||
    compareText(a.target ? workloadKey(a.target) : '', b.target ? workloadKey(b.target) : '') ||
    compareText(a.container ?? '', b.container ?? '')
  );
}

/**
 * Checks whether caller-normalized Velero backup hooks still target containers present
 * in the supplied workload snapshot. Command arguments and environment fields are discarded.
 */
export function reviewVeleroHookTargets(input: VeleroHookTargetsInput): VeleroHookTargetsReport {
  if (!isRecord(input) || !isRecord(input.snapshot) || !isDenseArray(input.hooks)) fail();
  const { snapshot } = input;
  if (
    !isIdentifier(snapshot.revision) ||
    typeof snapshot.complete !== 'boolean' ||
    !isDenseArray(snapshot.workloads)
  ) {
    fail();
  }
  if (snapshot.workloads.length > ITEM_LIMIT || input.hooks.length > ITEM_LIMIT) fail();

  const workloadsByIdentity = new Map<string, NormalizedWorkload[]>();
  let containerRefCount = 0;
  for (const rawWorkload of snapshot.workloads) {
    const target = parseWorkloadTarget(rawWorkload);
    const record = rawWorkload as unknown as Record<string, unknown>;
    if (typeof record.containersComplete !== 'boolean' || !isDenseArray(record.containers)) {
      fail();
    }
    if (record.containers.length > ITEM_LIMIT) fail();
    containerRefCount += record.containers.length;
    if (containerRefCount > CONTAINER_REF_LIMIT) fail();

    const containers = new Set<string>();
    for (const container of record.containers) {
      if (!isIdentifier(container)) fail();
      containers.add(container);
    }

    const entry: NormalizedWorkload = {
      target,
      containersComplete: record.containersComplete,
      containers,
    };
    const key = workloadKey(target);
    const bucket = workloadsByIdentity.get(key);
    if (bucket) bucket.push(entry);
    else workloadsByIdentity.set(key, [entry]);
  }

  const assessments: VeleroHookTargetAssessment[] = [];
  let expandedCount = 0;
  const reserveExpansion = (count: number) => {
    expandedCount += count;
    if (expandedCount > EXPANSION_LIMIT) fail();
  };

  for (const rawHook of input.hooks) {
    if (!isRecord(rawHook) || !isIdentifier(rawHook.hookName)) fail();
    // Explicitly project only safe fields so any command, args, or env data is discarded.
    const schedule = parseScheduleRef(rawHook.schedule);
    const source = parseSourceRef(rawHook.source);
    const selection = parseSelection(rawHook.selection);
    const containerTarget = parseContainerTarget(rawHook.containerTarget);
    const base = {
      schedule,
      hookName: rawHook.hookName,
      source,
      evidenceLevel: 'model_inferred' as const,
      ...(containerTarget.mode === 'explicit' ? { container: containerTarget.container } : {}),
    };

    if (selection.status === 'ambiguous') {
      reserveExpansion(1);
      assessments.push({ ...base, status: 'ambiguous', reason: 'ambiguous-selection' });
      continue;
    }
    if (selection.status === 'unresolved') {
      reserveExpansion(1);
      assessments.push({ ...base, status: 'unresolved', reason: 'unresolved-selection' });
      continue;
    }
    if (selection.targets.length === 0) {
      reserveExpansion(1);
      assessments.push({ ...base, status: 'no-targets', reason: 'empty-selection' });
      continue;
    }

    reserveExpansion(selection.targets.length);
    for (const target of selection.targets) {
      if (containerTarget.mode === 'default') {
        assessments.push({
          ...base,
          target,
          status: 'unresolved',
          reason: 'unresolved-default-container',
        });
        continue;
      }
      if (containerTarget.mode === 'ambiguous') {
        assessments.push({
          ...base,
          target,
          status: 'ambiguous',
          reason: 'ambiguous-container',
        });
        continue;
      }

      const matches = workloadsByIdentity.get(workloadKey(target)) ?? [];
      if (matches.length > 1) {
        assessments.push({
          ...base,
          target,
          status: 'ambiguous',
          reason: 'duplicate-workload-identity',
        });
        continue;
      }
      if (matches.length === 0) {
        assessments.push({
          ...base,
          target,
          ...(snapshot.complete
            ? { status: 'missing-workload', reason: 'workload-not-in-complete-inventory' }
            : { status: 'unknown', reason: 'incomplete-inventory' }),
        });
        continue;
      }

      const workload = matches[0]!;
      if (workload.containers.has(containerTarget.container)) {
        assessments.push({ ...base, target, status: 'matched' });
      } else if (!workload.containersComplete) {
        assessments.push({
          ...base,
          target,
          status: 'unknown',
          reason: 'partial-workload-data',
        });
      } else if (!snapshot.complete) {
        assessments.push({
          ...base,
          target,
          status: 'unknown',
          reason: 'incomplete-inventory',
        });
      } else {
        assessments.push({
          ...base,
          target,
          status: 'missing-container',
          reason: 'container-not-in-complete-inventory',
        });
      }
    }
  }

  assessments.sort(compareAssessments);
  return {
    checkerVersion: VELERO_HOOK_TARGETS_VERSION,
    agentId: 'recovery-guard',
    revision: snapshot.revision,
    inventoryComplete: snapshot.complete,
    evidenceLevel: 'model_inferred',
    assessments,
    limitations: [...LIMITATIONS],
  };
}
