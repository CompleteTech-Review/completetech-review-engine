/** Offline comparison of normalized Velero hook targets and workload container inventories. */
export const VELERO_HOOK_CONTAINER_LINKS_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const REF_LIMIT = 10000;

export interface VeleroHookWorkloadIdentity {
  readonly namespace: string;
  readonly kind: string;
  readonly name: string;
}

export interface VeleroHookSource {
  readonly file: string;
  readonly line: number;
}

export type VeleroHookTarget =
  | { readonly kind: 'named'; readonly container: string }
  | { readonly kind: 'omitted' }
  | { readonly kind: 'unknown' };

export type VeleroHookSelection =
  | { readonly kind: 'explicit'; readonly workloads: readonly VeleroHookWorkloadIdentity[] }
  | { readonly kind: 'unknown' };

export interface VeleroHookObservation {
  readonly namespace: string;
  readonly name: string;
  readonly phase: string;
  readonly target: VeleroHookTarget;
  readonly selection: VeleroHookSelection;
  readonly source: VeleroHookSource;
}

export type VeleroContainerInventory =
  { readonly kind: 'explicit'; readonly names: readonly string[] } | { readonly kind: 'unknown' };

export interface VeleroHookWorkloadInventory {
  readonly workload: VeleroHookWorkloadIdentity;
  readonly containers: VeleroContainerInventory;
  readonly source?: VeleroHookSource;
}

export interface VeleroHookContainerSnapshot {
  readonly inventoryComplete: boolean;
  readonly hooks: readonly VeleroHookObservation[];
  readonly workloads: readonly VeleroHookWorkloadInventory[];
}

export interface VeleroHookContainerLinksInput {
  readonly before: VeleroHookContainerSnapshot;
  readonly after: VeleroHookContainerSnapshot;
}

export type VeleroHookContainerLinkStatus =
  'missing' | 'unknown' | 'default-omitted' | 'workload-removed';
export type VeleroHookContainerLinkReason =
  | 'unknown-selection'
  | 'unknown-target'
  | 'unknown-container-inventory'
  | 'incomplete-inventory'
  | 'duplicate-identity';

export interface VeleroHookContainerLinkAssessment {
  readonly status: VeleroHookContainerLinkStatus;
  readonly reason?: VeleroHookContainerLinkReason;
  readonly hook: { readonly namespace: string; readonly name: string };
  readonly phase: string;
  readonly workload?: VeleroHookWorkloadIdentity;
  readonly targetContainer?: string;
  readonly hookSource: VeleroHookSource;
  readonly workloadSource?: VeleroHookSource;
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroHookContainerLinksReport {
  readonly checkerVersion: typeof VELERO_HOOK_CONTAINER_LINKS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly beforeInventoryComplete: boolean;
  readonly afterInventoryComplete: boolean;
  readonly assessments: readonly VeleroHookContainerLinkAssessment[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Inputs are caller-normalized declarations and inventories; this checker does not authenticate provenance or query a cluster.',
  'A missing named target is a configuration link finding only and does not establish that a hook ran or that a backup failed.',
  'Omitted container targets preserve Velero default behavior without inferring which container the default resolves to.',
  'Command text is neither accepted nor returned by this model.',
]);

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const dense = (value: unknown): value is unknown[] =>
  Array.isArray(value) && Object.keys(value).length === value.length;
const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
const source = (value: unknown): value is VeleroHookSource =>
  record(value) &&
  typeof value.file === 'string' &&
  value.file.length > 0 &&
  !value.file.startsWith('/') &&
  !value.file.includes('..') &&
  Number.isInteger(value.line) &&
  (value.line as number) > 0;
const fail = (): never => {
  throw new Error('invalid normalized input');
};
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const workloadKey = (w: VeleroHookWorkloadIdentity): string =>
  JSON.stringify([w.namespace, w.kind, w.name]);
const hookKey = (h: VeleroHookObservation): string =>
  JSON.stringify([h.namespace, h.name, h.phase]);

function validWorkload(value: unknown): value is VeleroHookWorkloadIdentity {
  return record(value) && id(value.namespace) && id(value.kind) && id(value.name);
}
function validTarget(value: unknown): value is VeleroHookTarget {
  return (
    record(value) &&
    (value.kind === 'omitted' ||
      value.kind === 'unknown' ||
      (value.kind === 'named' && id(value.container)))
  );
}
function validateSnapshot(value: unknown): VeleroHookContainerSnapshot {
  if (
    !record(value) ||
    typeof value.inventoryComplete !== 'boolean' ||
    !dense(value.hooks) ||
    !dense(value.workloads) ||
    value.hooks.length > ITEM_LIMIT ||
    value.workloads.length > ITEM_LIMIT
  )
    fail();
  const snapshot = value as Record<string, unknown> & { hooks: unknown[]; workloads: unknown[] };
  const hookIds = new Set<string>();
  let refs = 0;
  for (const raw of snapshot.hooks) {
    if (
      !record(raw) ||
      !id(raw.namespace) ||
      !id(raw.name) ||
      !id(raw.phase) ||
      !validTarget(raw.target) ||
      !record(raw.selection) ||
      !source(raw.source)
    )
      fail();
    const hookRecord = raw as Record<string, unknown>;
    const selectionRecord = hookRecord.selection as Record<string, unknown>;
    const key = hookKey(raw as unknown as VeleroHookObservation);
    if (hookIds.has(key)) fail();
    hookIds.add(key);
    if (selectionRecord.kind === 'unknown') continue;
    if (
      selectionRecord.kind !== 'explicit' ||
      !dense(selectionRecord.workloads) ||
      selectionRecord.workloads.length > ITEM_LIMIT
    )
      fail();
    const selected = new Set<string>();
    for (const w of selectionRecord.workloads as unknown[]) {
      if (!validWorkload(w)) fail();
      const selectedWorkload = w as VeleroHookWorkloadIdentity;
      if (selected.has(workloadKey(selectedWorkload))) fail();
      selected.add(workloadKey(selectedWorkload));
      refs += 1;
    }
  }
  const workloadIds = new Set<string>();
  for (const raw of snapshot.workloads) {
    if (!record(raw) || !validWorkload(raw.workload) || !record(raw.containers)) fail();
    const workloadRecord = raw as Record<string, unknown>;
    const workloadIdentity = workloadRecord.workload as VeleroHookWorkloadIdentity;
    const containers = workloadRecord.containers as Record<string, unknown>;
    const key = workloadKey(workloadIdentity);
    if (workloadIds.has(key)) fail();
    workloadIds.add(key);
    if (workloadRecord.source !== undefined && !source(workloadRecord.source)) fail();
    if (containers.kind === 'unknown') continue;
    const names = containers.names as unknown[];
    if (
      containers.kind !== 'explicit' ||
      !dense(names) ||
      names.length > ITEM_LIMIT ||
      names.some((name: unknown) => !id(name)) ||
      new Set(names).size !== names.length
    )
      fail();
    refs += names.length;
  }
  if (refs > REF_LIMIT) fail();
  return value as unknown as VeleroHookContainerSnapshot;
}

/** Compare named Velero hook targets against complete before and after workload inventories. */
export function reviewVeleroHookContainerLinks(
  input: VeleroHookContainerLinksInput,
): VeleroHookContainerLinksReport {
  if (!record(input)) fail();
  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);
  const beforeWorkloads = new Map(before.workloads.map((w) => [workloadKey(w.workload), w]));
  const afterWorkloads = new Map(after.workloads.map((w) => [workloadKey(w.workload), w]));
  const afterHooks = new Map(after.hooks.map((h) => [hookKey(h), h]));
  const assessments: VeleroHookContainerLinkAssessment[] = [];

  for (const oldHook of before.hooks) {
    const currentHook = afterHooks.get(hookKey(oldHook));
    if (oldHook.target.kind === 'omitted') {
      const selected = oldHook.selection.kind === 'explicit' ? oldHook.selection.workloads : [];
      if (oldHook.selection.kind === 'unknown' || currentHook?.selection.kind === 'unknown') {
        assessments.push({
          status: 'unknown',
          reason: 'unknown-selection',
          hook: { namespace: oldHook.namespace, name: oldHook.name },
          phase: oldHook.phase,
          hookSource: currentHook?.source ?? oldHook.source,
          evidenceLevel: 'model_inferred',
        });
      } else {
        for (const workload of selected) {
          assessments.push({
            status: 'default-omitted',
            hook: { namespace: oldHook.namespace, name: oldHook.name },
            phase: oldHook.phase,
            workload,
            hookSource: currentHook?.source ?? oldHook.source,
            ...(afterWorkloads.get(workloadKey(workload))?.source
              ? { workloadSource: afterWorkloads.get(workloadKey(workload))!.source }
              : {}),
            evidenceLevel: 'model_inferred',
          });
        }
      }
      continue;
    }
    if (oldHook.target.kind === 'unknown') {
      assessments.push({
        status: 'unknown',
        reason: 'unknown-target',
        hook: { namespace: oldHook.namespace, name: oldHook.name },
        phase: oldHook.phase,
        hookSource: currentHook?.source ?? oldHook.source,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (
      oldHook.selection.kind === 'unknown' ||
      !currentHook ||
      currentHook.selection.kind === 'unknown'
    ) {
      assessments.push({
        status: 'unknown',
        reason: 'unknown-selection',
        hook: { namespace: oldHook.namespace, name: oldHook.name },
        phase: oldHook.phase,
        targetContainer: oldHook.target.container,
        hookSource: currentHook?.source ?? oldHook.source,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    for (const selected of oldHook.selection.workloads) {
      const selectedKey = workloadKey(selected);
      const stillSelected = currentHook.selection.workloads.some(
        (w) => workloadKey(w) === selectedKey,
      );
      if (!stillSelected) continue;
      // A coordinated rename changes the configured target and is not a retained target regression.
      if (
        currentHook.target.kind !== 'named' ||
        currentHook.target.container !== oldHook.target.container
      )
        continue;
      const base: Omit<VeleroHookContainerLinkAssessment, 'status' | 'reason'> = {
        hook: { namespace: oldHook.namespace, name: oldHook.name },
        phase: oldHook.phase,
        workload: selected,
        targetContainer: oldHook.target.container,
        hookSource: currentHook.source,
        ...(afterWorkloads.get(selectedKey)?.source
          ? { workloadSource: afterWorkloads.get(selectedKey)!.source }
          : {}),
        evidenceLevel: 'model_inferred',
      };
      const originalInventory = beforeWorkloads.get(selectedKey);
      if (!before.inventoryComplete) {
        assessments.push({ ...base, status: 'unknown', reason: 'incomplete-inventory' });
        continue;
      }
      if (!originalInventory || originalInventory.containers.kind === 'unknown') {
        assessments.push({ ...base, status: 'unknown', reason: 'unknown-container-inventory' });
        continue;
      }
      if (!originalInventory.containers.names.includes(oldHook.target.container)) continue;
      const inventory = afterWorkloads.get(selectedKey);
      if (!inventory) {
        assessments.push({ ...base, status: 'workload-removed' });
      } else if (!after.inventoryComplete) {
        assessments.push({ ...base, status: 'unknown', reason: 'incomplete-inventory' });
      } else if (inventory.containers.kind === 'unknown') {
        assessments.push({ ...base, status: 'unknown', reason: 'unknown-container-inventory' });
      } else if (!inventory.containers.names.includes(oldHook.target.container)) {
        assessments.push({ ...base, status: 'missing' });
      }
    }
  }
  assessments.sort((a, b) =>
    cmp(
      JSON.stringify([
        a.hook.namespace,
        a.hook.name,
        a.phase,
        a.workload ? workloadKey(a.workload) : '',
        a.targetContainer ?? '',
        a.status,
      ]),
      JSON.stringify([
        b.hook.namespace,
        b.hook.name,
        b.phase,
        b.workload ? workloadKey(b.workload) : '',
        b.targetContainer ?? '',
        b.status,
      ]),
    ),
  );
  return {
    checkerVersion: VELERO_HOOK_CONTAINER_LINKS_VERSION,
    evidenceLevel: 'model_inferred',
    beforeInventoryComplete: before.inventoryComplete,
    afterInventoryComplete: after.inventoryComplete,
    assessments,
    limitations: LIMITATIONS,
  };
}
