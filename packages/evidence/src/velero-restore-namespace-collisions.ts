/** Offline comparison of caller-normalized Velero restore namespace mappings. */
export const VELERO_RESTORE_NAMESPACE_COLLISIONS_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const REF_LIMIT = 10000;

export interface VeleroRestoreNamespaceMapping {
  readonly sourceNamespace: string;
  readonly targetNamespace: string;
}

export interface VeleroRestoreObject {
  readonly sourceNamespace: string;
  /** Empty string denotes the core API group. */
  readonly apiGroup: string;
  /** Normalized resource name, such as `deployments`. */
  readonly resource: string;
  readonly name: string;
  /** False means excluded from the selected restore object inventory. */
  readonly selected: boolean;
  readonly scope?: 'namespaced' | 'cluster';
}

export interface VeleroRestoreNamespaceCollisionInput {
  readonly inventoryComplete: boolean;
  readonly objects: readonly VeleroRestoreObject[];
  readonly namespaceMappings: readonly VeleroRestoreNamespaceMapping[];
}

export interface VeleroRestoreObjectObservation {
  readonly targetNamespace: string;
  readonly apiGroup: string;
  readonly resource: string;
  readonly name: string;
  readonly sourceNamespace: string;
  readonly observations: number;
}

export interface VeleroRestoreNamespaceCollision {
  readonly targetNamespace: string;
  readonly apiGroup: string;
  readonly resource: string;
  readonly name: string;
  readonly sources: readonly {
    readonly sourceNamespace: string;
    readonly observations: number;
  }[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroRestoreNamespaceCollisionReport {
  readonly checkerVersion: typeof VELERO_RESTORE_NAMESPACE_COLLISIONS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly status: 'collision' | 'clear' | 'unknown';
  readonly observations: readonly VeleroRestoreObjectObservation[];
  readonly collisions: readonly VeleroRestoreNamespaceCollision[];
  readonly ambiguousNamespaces: readonly string[];
  readonly inventoryComplete: boolean;
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Mappings, inclusion decisions, and object inventory are caller-normalized; their provenance and completeness are not authenticated.',
  'An absent mapping means the source namespace remains unchanged. Conflicting mappings make that namespace ambiguous.',
  'Only selected namespaced objects are compared. Excluded objects and cluster-scoped resources are omitted.',
  'A collision identifies equal target namespace, API group, resource, and object name across distinct source namespaces; it does not predict restore behavior or overwrite outcomes.',
  'No cluster was inspected and no backup or restore was performed. Results are model_inferred configuration observations only.',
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
function apiGroup(value: unknown): value is string {
  return value === '' || id(value);
}
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function objectKey(targetNamespace: string, group: string, resource: string, name: string): string {
  return JSON.stringify([targetNamespace, group, resource, name]);
}

/** Compares selected namespaced objects by their caller-resolved restore identity. */
export function reviewVeleroRestoreNamespaceCollisions(
  input: VeleroRestoreNamespaceCollisionInput,
): VeleroRestoreNamespaceCollisionReport {
  if (
    !record(input) ||
    typeof input.inventoryComplete !== 'boolean' ||
    !dense(input.objects) ||
    !dense(input.namespaceMappings) ||
    input.objects.length > ITEM_LIMIT ||
    input.namespaceMappings.length > ITEM_LIMIT
  )
    return fail();

  const mappings = new Map<string, Set<string>>();
  for (const value of input.namespaceMappings) {
    if (!record(value) || !id(value.sourceNamespace) || !id(value.targetNamespace)) return fail();
    const targets = mappings.get(value.sourceNamespace) ?? new Set<string>();
    targets.add(value.targetNamespace);
    mappings.set(value.sourceNamespace, targets);
  }
  const ambiguousNamespaces = [...mappings]
    .filter(([, targets]) => targets.size > 1)
    .map(([namespace]) => namespace)
    .sort(cmp);
  const ambiguous = new Set(ambiguousNamespaces);

  const grouped = new Map<
    string,
    {
      targetNamespace: string;
      apiGroup: string;
      resource: string;
      name: string;
      sources: Map<string, number>;
    }
  >();
  let refs = 0;
  for (const value of input.objects) {
    if (
      !record(value) ||
      !id(value.sourceNamespace) ||
      !apiGroup(value.apiGroup) ||
      !id(value.resource) ||
      !id(value.name) ||
      typeof value.selected !== 'boolean' ||
      (value.scope !== undefined && value.scope !== 'namespaced' && value.scope !== 'cluster')
    )
      return fail();
    refs++;
    if (refs > REF_LIMIT) return fail();
    if (!value.selected || value.scope === 'cluster') continue;
    const targets = mappings.get(value.sourceNamespace);
    if (targets && targets.size > 1) continue;
    const targetNamespace = targets ? [...targets][0]! : value.sourceNamespace;
    const key = objectKey(targetNamespace, value.apiGroup, value.resource, value.name);
    let group = grouped.get(key);
    if (!group) {
      group = {
        targetNamespace,
        apiGroup: value.apiGroup,
        resource: value.resource,
        name: value.name,
        sources: new Map(),
      };
      grouped.set(key, group);
    }
    group.sources.set(value.sourceNamespace, (group.sources.get(value.sourceNamespace) ?? 0) + 1);
  }

  const groups = [...grouped.values()].sort((a, b) =>
    cmp(
      objectKey(a.targetNamespace, a.apiGroup, a.resource, a.name),
      objectKey(b.targetNamespace, b.apiGroup, b.resource, b.name),
    ),
  );
  const observations = groups.flatMap((group) =>
    [...group.sources]
      .sort(([a], [b]) => cmp(a, b))
      .map(([sourceNamespace, count]) => ({
        targetNamespace: group.targetNamespace,
        apiGroup: group.apiGroup,
        resource: group.resource,
        name: group.name,
        sourceNamespace,
        observations: count,
      })),
  );
  const collisions = groups
    .filter((group) => group.sources.size > 1)
    .map((group) => ({
      targetNamespace: group.targetNamespace,
      apiGroup: group.apiGroup,
      resource: group.resource,
      name: group.name,
      sources: [...group.sources]
        .sort(([a], [b]) => cmp(a, b))
        .map(([sourceNamespace, count]) => ({ sourceNamespace, observations: count })),
      evidenceLevel: 'model_inferred' as const,
    }));
  const uncertain = !input.inventoryComplete || ambiguous.size > 0;

  return {
    checkerVersion: VELERO_RESTORE_NAMESPACE_COLLISIONS_VERSION,
    evidenceLevel: 'model_inferred',
    status: collisions.length ? 'collision' : uncertain ? 'unknown' : 'clear',
    observations,
    collisions,
    ambiguousNamespaces,
    inventoryComplete: input.inventoryComplete,
    limitations: [...LIMITATIONS],
  };
}
