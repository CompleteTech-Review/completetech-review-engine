export const DBT_EXPOSURE_OWNER_LOSS_VERSION = '1.0.0';
const RECORD_LIMIT = 5_000;
const EDGE_LIMIT = 20_000;
const WORK_LIMIT = 100_000;

interface SourceLocation {
  readonly path: string;
  readonly line: number;
}

interface LocatedNode {
  readonly unique_id: string;
  readonly source_location: SourceLocation;
}

interface Observation extends LocatedNode {
  readonly depends_on?: { readonly nodes?: readonly string[] };
}

export interface DbtExposureOwnerSnapshot {
  readonly inventoryComplete: boolean;
  readonly exposures: readonly (Observation & { readonly owner_present?: boolean | null })[];
  readonly models: readonly (Observation & { readonly classified?: boolean | null })[];
}

interface Witness {
  readonly classified_model_id: string;
  /** Current direct dependency first, classified ancestor last. */
  readonly path: readonly LocatedNode[];
}

export interface DbtExposureOwnerLoss {
  readonly exposure_id: string;
  readonly previous_location: SourceLocation;
  readonly current_location: SourceLocation;
  readonly witnesses: readonly Witness[];
  readonly evidenceLevel: 'model_inferred';
}

type Side = 'before' | 'after';
export type DbtExposureOwnerDiagnostic = { readonly side: Side } & (
  | { readonly code: 'incomplete-inventory' | 'traversal-limit' }
  | { readonly code: 'unresolved-owner'; readonly exposure_id: string }
  | {
      readonly code: 'incomplete-input' | 'unresolved-node' | 'unresolved-classification';
      readonly exposure_id: string;
      readonly node_id: string;
    }
);

const MODEL_ID = /^model\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.v[0-9]+)?$/;
const EXPOSURE_ID = /^exposure\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function invalid(): never {
  throw new Error('invalid dbt exposure owner loss input');
}

function record(value: unknown): boolean {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function boundedList(value: unknown, limit: number): boolean {
  return Array.isArray(value) && value.length <= limit;
}

function validId(value: unknown, pattern: RegExp): boolean {
  return typeof value === 'string' && value.length <= 512 && pattern.test(value);
}

function location({ path, line }: SourceLocation): SourceLocation {
  return { path, line };
}

function indexInventory(snapshot: DbtExposureOwnerSnapshot) {
  if (!record(snapshot) || typeof snapshot.inventoryComplete !== 'boolean') invalid();

  let edges = 0;
  function index<T extends Observation>(
    items: readonly T[],
    pattern: RegExp,
    flag: (item: T) => unknown,
  ) {
    if (!boundedList(items, RECORD_LIMIT)) invalid();
    const byId = new Map<string, T>();
    for (const item of items) {
      if (!record(item) || !validId(item.unique_id, pattern) || byId.has(item.unique_id)) invalid();
      const { source_location: source, depends_on: dependencies } = item;
      const value = flag(item);
      if (
        (value !== null && value !== undefined && typeof value !== 'boolean') ||
        !record(source) ||
        typeof source.path !== 'string' ||
        source.path.length > 512 ||
        !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
        source.path.split('/').some((part) => !part || part === '.' || part === '..') ||
        !Number.isSafeInteger(source.line) ||
        source.line <= 0 ||
        (dependencies !== undefined && !record(dependencies))
      )
        invalid();
      const nodes = dependencies?.nodes;
      if (nodes !== undefined) {
        if (!boundedList(nodes, EDGE_LIMIT - edges)) invalid();
        edges += nodes.length;
        if (new Set(nodes).size !== nodes.length) invalid();
        for (const id of nodes) if (!validId(id, MODEL_ID)) invalid();
      }
      byId.set(item.unique_id, item);
    }
    return byId;
  }
  return {
    exposures: index(snapshot.exposures, EXPOSURE_ID, (item) => item.owner_present),
    models: index(snapshot.models, MODEL_ID, (item) => item.classified),
  };
}

type Inventory = ReturnType<typeof indexInventory>;

/** Check the reachable inventory on both sides, retaining only current witnesses. */
function trace(
  side: Side,
  exposure: Observation,
  models: Inventory['models'],
  diagnostics: DbtExposureOwnerDiagnostic[],
  work: { steps: number },
): Witness[] | undefined {
  const exposure_id = exposure.unique_id;
  const queue = [exposure_id];
  const parent = new Map<string, string>();
  const witnesses: Witness[] = [];
  for (let i = 0; i < queue.length; i++) {
    const node_id = queue[i]!;
    if (++work.steps > WORK_LIMIT) return undefined;
    const model = models.get(node_id);
    const node = node_id === exposure_id ? exposure : model;
    if (!node) {
      diagnostics.push({ side, exposure_id, code: 'unresolved-node', node_id });
      continue;
    }
    if (model && typeof model.classified !== 'boolean') {
      diagnostics.push({ side, exposure_id, code: 'unresolved-classification', node_id });
    }
    if (side === 'after' && model?.classified) {
      const path: LocatedNode[] = [];
      for (let id = node_id; id !== exposure_id; id = parent.get(id)!) {
        if (++work.steps > WORK_LIMIT) return undefined;
        path.push({ unique_id: id, source_location: location(models.get(id)!.source_location) });
      }
      witnesses.push({ classified_model_id: node_id, path: path.reverse() });
    }
    const dependencies = node.depends_on?.nodes;
    if (dependencies === undefined) {
      diagnostics.push({ side, exposure_id, code: 'incomplete-input', node_id });
      continue;
    }
    work.steps += dependencies.length;
    if (work.steps > WORK_LIMIT) return undefined;
    // Sorted breadth-first discovery selects the first shortest path, even in cycles.
    for (const id of [...dependencies].sort()) {
      if (parent.has(id)) continue;
      parent.set(id, node_id);
      queue.push(id);
    }
  }
  return witnesses;
}

/** Compare normalized presence flags without reading owner identities or running dbt. */
export function compareDbtExposureOwnerLoss(input: {
  readonly before: DbtExposureOwnerSnapshot;
  readonly after: DbtExposureOwnerSnapshot;
}): {
  readonly validatorVersion: typeof DBT_EXPOSURE_OWNER_LOSS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly losses: readonly DbtExposureOwnerLoss[];
  readonly diagnostics: readonly DbtExposureOwnerDiagnostic[];
} {
  if (!record(input)) invalid();
  const before = indexInventory(input.before);
  const after = indexInventory(input.after);
  const diagnostics: DbtExposureOwnerDiagnostic[] = [];
  const losses: DbtExposureOwnerLoss[] = [];
  const report = {
    validatorVersion: DBT_EXPOSURE_OWNER_LOSS_VERSION,
    evidenceLevel: 'model_inferred',
    losses,
    diagnostics,
  } as const;

  for (const side of ['before', 'after'] as const) {
    if (!input[side].inventoryComplete) diagnostics.push({ side, code: 'incomplete-inventory' });
  }
  if (diagnostics.length) return report;

  const work = { steps: 0 };
  for (const exposure_id of [...before.exposures.keys()].sort()) {
    const previous = before.exposures.get(exposure_id)!;
    const current = after.exposures.get(exposure_id);
    if (!current) continue;
    if (typeof previous.owner_present !== 'boolean')
      diagnostics.push({ side: 'before', code: 'unresolved-owner', exposure_id });
    if (typeof current.owner_present !== 'boolean')
      diagnostics.push({ side: 'after', code: 'unresolved-owner', exposure_id });
    if (previous.owner_present !== true || current.owner_present !== false) continue;

    const start = diagnostics.length;
    let witnesses: Witness[] = [];
    for (const [side, exposure, models] of [
      ['before', previous, before.models],
      ['after', current, after.models],
    ] as const) {
      const result = trace(side, exposure, models, diagnostics, work);
      if (result === undefined) {
        diagnostics.push({ side, code: 'traversal-limit' });
        return { ...report, losses: [] };
      }
      if (side === 'after') witnesses = result;
    }
    if (diagnostics.length === start && witnesses.length) {
      losses.push({
        exposure_id,
        previous_location: location(previous.source_location),
        current_location: location(current.source_location),
        witnesses,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return report;
}
