import type { VeleroRestoreSource } from './velero-restore-volume-fit.js';

export const VELERO_RESTORE_RESOURCE_COLLISION_VERSION = '1.0.0';
const RESOURCE_LIMIT = 5000;
const MAPPING_LIMIT = 1000;
const PAIR_LIMIT = 1000;

export interface VeleroRestoreResource {
  /** Caller-resolved API group (empty for core) and canonical plural resource. */
  readonly apiGroup: string;
  readonly resource: string;
  readonly apiVersion: string;
  /** Null explicitly denotes cluster scope. */
  readonly namespace: string | null;
  readonly name: string;
  readonly included: boolean;
}

export interface VeleroRestoreInventory {
  /** Covers resource discovery, selection and namespace mapping extraction. */
  readonly inventoryComplete: boolean;
  readonly resources: readonly VeleroRestoreResource[];
  readonly namespaceMappings: readonly {
    readonly from: string;
    readonly to: string;
    readonly source: VeleroRestoreSource;
  }[];
}

interface Identity {
  readonly apiGroup: string;
  readonly resource: string;
  readonly namespace: string;
  readonly name: string;
}

interface Source extends Identity {
  readonly mappingSource: VeleroRestoreSource | null;
}

export interface VeleroRestoreResourceCollision {
  readonly target: Identity;
  readonly sources: readonly [Source, Source];
  readonly evidenceLevel: 'model_inferred';
}

interface ResolvedObject {
  readonly source: Source;
  readonly destination: string;
}

function fail(): never {
  throw new Error('invalid normalized input');
}

function record(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function namespaceLabel(value: unknown): boolean {
  return typeof value === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value);
}

function identifier(value: unknown): boolean {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9.-]{0,252}$/.test(value);
}

function key({ apiGroup, resource, namespace, name }: Identity): string {
  return JSON.stringify([apiGroup, resource, namespace, name]);
}

function resolveInventory(inventory: VeleroRestoreInventory): Map<string, ResolvedObject> {
  if (
    !record(inventory) ||
    typeof inventory.inventoryComplete !== 'boolean' ||
    !Array.isArray(inventory.resources) ||
    inventory.resources.length > RESOURCE_LIMIT ||
    !Array.isArray(inventory.namespaceMappings) ||
    inventory.namespaceMappings.length > MAPPING_LIMIT
  )
    fail();

  const mappings = new Map<string, { to: string; source: VeleroRestoreSource }>();
  for (const mapping of inventory.namespaceMappings) {
    if (
      !record(mapping) ||
      !namespaceLabel(mapping.from) ||
      !namespaceLabel(mapping.to) ||
      mappings.has(mapping.from) ||
      !record(mapping.source)
    )
      fail();
    const { file, line } = mapping.source;
    if (
      typeof file !== 'string' ||
      !/^[A-Za-z0-9_./-]{1,256}$/.test(file) ||
      file.split('/').some((part) => !part || part === '.' || part === '..') ||
      !Number.isSafeInteger(line) ||
      line < 1
    )
      fail();
    mappings.set(mapping.from, { to: mapping.to, source: { file, line } });
  }

  const selected = new Map<string, ResolvedObject>();
  const excluded = new Set<string>();
  for (const row of inventory.resources) {
    if (
      !record(row) ||
      (row.apiGroup !== '' && !identifier(row.apiGroup)) ||
      !identifier(row.resource) ||
      !identifier(row.name) ||
      (row.namespace !== null && !namespaceLabel(row.namespace)) ||
      typeof row.apiVersion !== 'string' ||
      row.apiVersion.length > 320 ||
      !/^(?:[a-z0-9.-]+\/)?[a-z0-9]+$/.test(row.apiVersion) ||
      typeof row.included !== 'boolean'
    )
      fail();
    const { apiGroup, resource, namespace, name } = row;
    if (namespace === null) continue;

    const identity = { apiGroup, resource, namespace, name };
    const id = key(identity);
    // All API version observations of a resolved source must agree on selection.
    if (!row.included) {
      if (selected.has(id)) fail();
      excluded.add(id);
      continue;
    }
    if (excluded.has(id)) fail();
    const mapping = mappings.get(namespace);
    selected.set(id, {
      source: { ...identity, mappingSource: mapping?.source ?? null },
      destination: mapping?.to ?? namespace,
    });
  }
  return selected;
}

/** Compare normalized plans for one backup without inspecting a cluster or running a restore. */
export function reviewVeleroRestoreResourceCollisions(input: {
  readonly before: VeleroRestoreInventory;
  readonly after: VeleroRestoreInventory;
}) {
  if (!record(input)) fail();
  const before = resolveInventory(input.before);
  const after = resolveInventory(input.after);
  const collisions: VeleroRestoreResourceCollision[] = [];
  const report = {
    checkerVersion: VELERO_RESTORE_RESOURCE_COLLISION_VERSION,
    evidenceLevel: 'model_inferred' as const,
    beforeInventoryComplete: input.before.inventoryComplete,
    afterInventoryComplete: input.after.inventoryComplete,
    collisions,
    omittedPairCount: 0,
  };
  if (!report.beforeInventoryComplete || !report.afterInventoryComplete) {
    return { ...report, status: 'unknown' as const };
  }

  const groups = new Map<
    string,
    {
      target: Identity;
      owners: { source: Source; previous: string | undefined }[];
    }
  >();
  for (const [id, { source, destination }] of after) {
    const target = {
      apiGroup: source.apiGroup,
      resource: source.resource,
      namespace: destination,
      name: source.name,
    };
    const targetKey = key(target);
    const group = groups.get(targetKey) ?? { target, owners: [] };
    group.owners.push({ source, previous: before.get(id)?.destination });
    groups.set(targetKey, group);
  }

  for (const targetKey of [...groups.keys()].sort()) {
    const { target, owners } = groups.get(targetKey)!;
    // At most one source per mapped namespace plus one resident can own a target.
    owners.sort(({ source: a }, { source: b }) =>
      a.namespace < b.namespace ? -1 : a.namespace > b.namespace ? 1 : 0,
    );
    for (let i = 0; i < owners.length; i++) {
      const left = owners[i]!;
      for (let j = i + 1; j < owners.length; j++) {
        const right = owners[j]!;
        // Group, resource and name are invariant across remaps. Only namespace can differ.
        if (left.previous !== undefined && left.previous === right.previous) continue;
        if (collisions.length === PAIR_LIMIT) {
          report.omittedPairCount++;
          continue;
        }
        collisions.push({
          target,
          sources: [left.source, right.source],
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  return { ...report, status: 'compared' as const };
}
