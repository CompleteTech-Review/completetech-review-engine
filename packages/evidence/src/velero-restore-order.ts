/** Advisory comparison of caller-supplied Velero restore ordering and prerequisites. */
export const VELERO_RESTORE_ORDER_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const REF_LIMIT = 10000;

export interface VeleroRestoreResource {
  readonly group: string;
  readonly resource: string;
  readonly namespace?: string;
  readonly name: string;
}

export interface VeleroRestorePriorityEntry {
  readonly revision: string;
  readonly resource: VeleroRestoreResource;
}

export interface VeleroRestorePrerequisite {
  readonly revision: string;
  readonly dependent: VeleroRestoreResource;
  readonly prerequisite: VeleroRestoreResource;
}

export interface VeleroRestoreOrderInput {
  readonly cluster: string;
  readonly revision: string;
  /** Earlier entries have higher restore priority. */
  readonly priority: readonly VeleroRestorePriorityEntry[];
  readonly prerequisites: readonly VeleroRestorePrerequisite[];
}

export type VeleroRestoreOrderStatus =
  | 'dependent-before-prerequisite'
  | 'prerequisite-before-dependent'
  | 'priority-unknown'
  | 'conflict'
  | 'cycle';
export type VeleroRestoreOrderReason =
  | 'revision-mismatch'
  | 'duplicate-priority-entry'
  | 'prerequisite-not-listed'
  | 'conflicting-declarations'
  | 'dependency-cycle';

export interface VeleroRestoreOrderObservation {
  readonly dependent: VeleroRestoreResource;
  readonly prerequisite: VeleroRestoreResource;
  readonly status: VeleroRestoreOrderStatus;
  readonly reason?: VeleroRestoreOrderReason;
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroRestoreOrderReport {
  readonly checkerVersion: typeof VELERO_RESTORE_ORDER_VERSION;
  readonly agentId: 'recovery-guard';
  readonly cluster: string;
  readonly revision: string;
  readonly evidenceLevel: 'model_inferred';
  readonly observations: readonly VeleroRestoreOrderObservation[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Priority is caller supplied and is compared only with supplied prerequisite relationships; omitted effective priorities remain unknown.',
  'Resource identity uses normalized API group, resource name, optional namespace, and object name within one stated cluster and revision.',
  'This advisory comparison does not establish API readiness, restore execution order, successful restore, or resource health.',
  'No cluster was contacted and no Velero execution was performed; all observations are model_inferred.',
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
function resourceKey(resource: VeleroRestoreResource): string {
  return JSON.stringify([
    resource.group,
    resource.resource,
    resource.namespace ?? null,
    resource.name,
  ]);
}
function resource(value: unknown): value is VeleroRestoreResource {
  return (
    record(value) &&
    id(value.group) &&
    id(value.resource) &&
    id(value.name) &&
    (value.namespace === undefined || id(value.namespace))
  );
}
function copyResource(value: VeleroRestoreResource): VeleroRestoreResource {
  return {
    group: value.group,
    resource: value.resource,
    ...(value.namespace === undefined ? {} : { namespace: value.namespace }),
    name: value.name,
  };
}
function reaches(
  edges: ReadonlyMap<string, ReadonlySet<string>>,
  from: string,
  target: string,
): boolean {
  const seen = new Set<string>();
  const pending = [from];
  while (pending.length) {
    const node = pending.pop()!;
    if (node === target) return true;
    if (seen.has(node)) continue;
    seen.add(node);
    pending.push(...(edges.get(node) ?? []));
  }
  return false;
}

/** Compares explicit restore priorities with normalized prerequisite declarations. */
export function reviewVeleroRestoreOrder(input: VeleroRestoreOrderInput): VeleroRestoreOrderReport {
  if (
    !record(input) ||
    !id(input.cluster) ||
    !id(input.revision) ||
    !dense(input.priority) ||
    !dense(input.prerequisites) ||
    input.priority.length > ITEM_LIMIT ||
    input.prerequisites.length > ITEM_LIMIT
  )
    fail();

  const positions = new Map<string, number[]>();
  let refs = 0;
  for (let index = 0; index < input.priority.length; index++) {
    const entry = input.priority[index];
    if (!record(entry) || !id(entry.revision) || !resource(entry.resource)) fail();
    refs++;
    const key = resourceKey(entry.resource);
    const list = positions.get(key) ?? [];
    if (entry.revision === input.revision) list.push(index);
    positions.set(key, list);
  }

  const declarations = new Map<
    string,
    { dependent: VeleroRestoreResource; prerequisite: VeleroRestoreResource; revisions: string[] }
  >();
  for (const entry of input.prerequisites) {
    if (
      !record(entry) ||
      !id(entry.revision) ||
      !resource(entry.dependent) ||
      !resource(entry.prerequisite)
    )
      fail();
    refs += 2;
    const dependent = copyResource(entry.dependent);
    const prerequisite = copyResource(entry.prerequisite);
    const key = JSON.stringify([resourceKey(dependent), resourceKey(prerequisite)]);
    const declaration = declarations.get(key) ?? { dependent, prerequisite, revisions: [] };
    declaration.revisions.push(entry.revision);
    declarations.set(key, declaration);
  }
  if (refs > REF_LIMIT) fail();

  const validEdges = new Map<string, Set<string>>();
  const normalized = [...declarations.values()].sort((a, b) =>
    cmp(
      JSON.stringify([resourceKey(a.dependent), resourceKey(a.prerequisite)]),
      JSON.stringify([resourceKey(b.dependent), resourceKey(b.prerequisite)]),
    ),
  );
  for (const declaration of normalized) {
    if (
      declaration.revisions.includes(input.revision) &&
      resourceKey(declaration.dependent) !== resourceKey(declaration.prerequisite)
    ) {
      const from = resourceKey(declaration.dependent);
      const to = resourceKey(declaration.prerequisite);
      const next = validEdges.get(from) ?? new Set<string>();
      next.add(to);
      validEdges.set(from, next);
    }
  }
  const observations = normalized.map((declaration): VeleroRestoreOrderObservation => {
    const depKey = resourceKey(declaration.dependent);
    const preKey = resourceKey(declaration.prerequisite);
    const depPositions = positions.get(depKey) ?? [];
    const prePositions = positions.get(preKey) ?? [];
    const base = {
      dependent: declaration.dependent,
      prerequisite: declaration.prerequisite,
      evidenceLevel: 'model_inferred' as const,
    };
    if (!declaration.revisions.includes(input.revision))
      return { ...base, status: 'priority-unknown', reason: 'revision-mismatch' };
    if (declaration.revisions.length > 1)
      return { ...base, status: 'conflict', reason: 'conflicting-declarations' };
    if (depKey === preKey || reaches(validEdges, preKey, depKey))
      return { ...base, status: 'cycle', reason: 'dependency-cycle' };
    if (depPositions.length > 1)
      return { ...base, status: 'conflict', reason: 'duplicate-priority-entry' };
    if (!depPositions.length || !prePositions.length)
      return { ...base, status: 'priority-unknown', reason: 'prerequisite-not-listed' };
    return depPositions[0]! < prePositions[0]!
      ? { ...base, status: 'dependent-before-prerequisite' }
      : { ...base, status: 'prerequisite-before-dependent' };
  });

  return {
    checkerVersion: VELERO_RESTORE_ORDER_VERSION,
    agentId: 'recovery-guard',
    cluster: input.cluster,
    revision: input.revision,
    evidenceLevel: 'model_inferred',
    observations,
    limitations: [...LIMITATIONS],
  };
}
