import type {
  DbtSeedColumnClassification,
  DbtSeedColumnLineageEdge,
  DbtSeedFlowNode,
} from './dbt-seed-classification-flow.js';

export const DBT_SEED_LABEL_RENAME_VERSION = '1.0.0';

const NODE_LIMIT = 5000;
const ITEM_LIMIT = 20000;
const NAME_LIMIT = 512;

type Node = DbtSeedFlowNode &
  (
    | { readonly resource_type: 'seed'; readonly columns: readonly string[] }
    | { readonly resource_type: 'model' }
  );

export interface DbtSeedLabelRenameInventory {
  readonly complete: boolean;
  readonly nodes: readonly Node[];
  readonly column_edges: readonly DbtSeedColumnLineageEdge[];
}

export interface DbtSeedColumnRename {
  readonly seed_id: string;
  readonly old_column_name: string;
  readonly new_column_name: string;
}

type RenameMapping = DbtSeedColumnRename & { readonly trusted: boolean };

export interface DbtSeedLabelRenameFinding extends DbtSeedColumnRename {
  readonly consumer_id: string;
  readonly missing_classification_ids: readonly string[];
  readonly stranded_classification_ids: readonly string[];
  readonly base_witness: readonly string[];
  readonly witness: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

type Side = 'base' | 'head';
export type DbtSeedLabelRenameDiagnostic =
  | { readonly code: 'incomplete-inventory'; readonly side: Side }
  | { readonly code: 'incomplete-dependencies'; readonly side: Side; readonly consumer_id: string }
  | (DbtSeedColumnRename & {
      readonly code: 'header-mismatch' | 'ambiguous-rename' | 'incomplete-column-lineage';
    });

const invalid = () => new Error('invalid dbt seed label rename input');
const record = (value: unknown) => !!value && typeof value === 'object' && !Array.isArray(value);
const nameOk = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= NAME_LIMIT;
const idOk = (value: unknown): value is string =>
  nameOk(value) &&
  /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(value) &&
  value.split('/').every((part) => part && part !== '.' && part !== '..');
const coordinate = (id: string, column: string) => `${id}\0${column}`;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function checkList(items: readonly unknown[], limit = ITEM_LIMIT) {
  if (!Array.isArray(items) || items.length > limit) throw invalid();
}

function indexInventory(
  inventory: DbtSeedLabelRenameInventory,
  classifications: readonly DbtSeedColumnClassification[],
) {
  if (!record(inventory) || typeof inventory.complete !== 'boolean') throw invalid();
  checkList(inventory.nodes, NODE_LIMIT);
  checkList(inventory.column_edges);
  const nodes = new Map<string, Node>();
  const headers = new Map<string, Set<string>>();
  const dependencies = new Map<string, Set<string>>();
  let remainingColumns = ITEM_LIMIT;
  let remainingDependencies = ITEM_LIMIT;
  for (const node of inventory.nodes) {
    if (!record(node) || !idOk(node.unique_id) || nodes.has(node.unique_id)) throw invalid();
    nodes.set(node.unique_id, node);
    if (node.resource_type === 'seed') {
      checkList(node.columns, remainingColumns);
      remainingColumns -= node.columns.length;
      const columns = new Set<string>();
      for (const column of node.columns) {
        if (!nameOk(column) || columns.has(column)) throw invalid();
        columns.add(column);
      }
      headers.set(node.unique_id, columns);
    } else if (node.resource_type !== 'model') throw invalid();

    if (node.depends_on === undefined) continue;
    if (!record(node.depends_on)) throw invalid();
    const refs = node.depends_on.nodes;
    if (refs === undefined) continue;
    checkList(refs, remainingDependencies);
    remainingDependencies -= refs.length;
    const ids = new Set<string>();
    for (const id of refs) {
      if (!idOk(id) || ids.has(id)) throw invalid();
      ids.add(id);
    }
    dependencies.set(node.unique_id, ids);
  }

  const incomplete = new Set<string>();
  for (const node of nodes.values()) {
    if (node.resource_type !== 'model') continue;
    const refs = dependencies.get(node.unique_id);
    if (!refs || [...refs].some((id) => !nodes.has(id))) incomplete.add(node.unique_id);
  }

  // A stale declaration may refer to a name no longer in the header.
  const labels = new Map<string, Set<string>>();
  for (const item of classifications) {
    if (
      !record(item) ||
      !headers.has(item.seed_id) ||
      !nameOk(item.column_name) ||
      !idOk(item.classification_id)
    )
      throw invalid();
    const key = coordinate(item.seed_id, item.column_name);
    const ids = labels.get(key) ?? new Set<string>();
    ids.add(item.classification_id);
    labels.set(key, ids);
  }

  // Every supported witness has one edge. Keep only the first target in lexical order.
  const targets = new Map<string, Map<string, string>>();
  for (const edge of inventory.column_edges) {
    if (
      !record(edge) ||
      !idOk(edge.from_model_id) ||
      !idOk(edge.to_model_id) ||
      !nameOk(edge.from_column_name) ||
      !nameOk(edge.to_column_name) ||
      typeof edge.resolved !== 'boolean'
    )
      throw invalid();
    if (!edge.resolved) continue;
    const from = nodes.get(edge.from_model_id);
    if (!from || nodes.get(edge.to_model_id)?.resource_type !== 'model') throw invalid();
    if (from.resource_type !== 'seed') continue;
    if (!headers.get(from.unique_id)!.has(edge.from_column_name)) throw invalid();
    if (!dependencies.get(edge.to_model_id)?.has(from.unique_id)) {
      incomplete.add(edge.to_model_id);
      continue;
    }
    const key = coordinate(from.unique_id, edge.from_column_name);
    const consumers = targets.get(key) ?? new Map<string, string>();
    const previous = consumers.get(edge.to_model_id);
    if (previous === undefined || edge.to_column_name < previous)
      consumers.set(edge.to_model_id, edge.to_column_name);
    targets.set(key, consumers);
  }
  return { nodes, headers, labels, dependencies, incomplete, targets };
}

function indexRenames(renames: readonly RenameMapping[]) {
  checkList(renames);
  const pairs: DbtSeedColumnRename[] = [];
  for (const item of renames) {
    if (
      !record(item) ||
      !idOk(item.seed_id) ||
      !nameOk(item.old_column_name) ||
      !nameOk(item.new_column_name) ||
      typeof item.trusted !== 'boolean'
    )
      throw invalid();
    if (item.trusted) {
      const { seed_id, old_column_name, new_column_name } = item;
      pairs.push({ seed_id, old_column_name, new_column_name });
    }
  }
  const order = (a: DbtSeedColumnRename, b: DbtSeedColumnRename) =>
    compare(a.seed_id, b.seed_id) ||
    compare(a.old_column_name, b.old_column_name) ||
    compare(a.new_column_name, b.new_column_name);
  pairs.sort(order);
  const unique = pairs.filter((pair, i) => i === 0 || order(pairs[i - 1]!, pair) !== 0);
  const sources = new Map<string, number>();
  const destinations = new Map<string, number>();
  for (const pair of unique) {
    const source = coordinate(pair.seed_id, pair.old_column_name);
    const destination = coordinate(pair.seed_id, pair.new_column_name);
    sources.set(source, (sources.get(source) ?? 0) + 1);
    destinations.set(destination, (destinations.get(destination) ?? 0) + 1);
  }
  return { unique, sources, destinations };
}

function countRetainedDependencies(
  base: ReturnType<typeof indexInventory>,
  head: ReturnType<typeof indexInventory>,
  diagnostics: DbtSeedLabelRenameDiagnostic[],
) {
  // Count model-level links once per seed to detect missing column evidence without
  // expanding the product of every seed column and every dependent model.
  const retained = new Map<string, number>();
  for (const consumer_id of [...base.nodes.keys()].sort()) {
    if (
      base.nodes.get(consumer_id)?.resource_type !== 'model' ||
      head.nodes.get(consumer_id)?.resource_type !== 'model'
    )
      continue;
    if (base.incomplete.has(consumer_id) || head.incomplete.has(consumer_id)) {
      if (base.incomplete.has(consumer_id))
        diagnostics.push({ code: 'incomplete-dependencies', side: 'base', consumer_id });
      if (head.incomplete.has(consumer_id))
        diagnostics.push({ code: 'incomplete-dependencies', side: 'head', consumer_id });
      continue;
    }
    for (const id of base.dependencies.get(consumer_id)!) {
      if (base.headers.has(id) && head.dependencies.get(consumer_id)!.has(id))
        retained.set(id, (retained.get(id) ?? 0) + 1);
    }
  }
  return retained;
}

/** Compare caller-decoded seed metadata and explicitly resolved direct column consumers. */
export function compareDbtSeedLabelRename(input: {
  readonly base: DbtSeedLabelRenameInventory;
  readonly head: DbtSeedLabelRenameInventory;
  readonly base_classifications: readonly DbtSeedColumnClassification[];
  readonly head_classifications: readonly DbtSeedColumnClassification[];
  readonly renames: readonly RenameMapping[];
}): {
  readonly validatorVersion: typeof DBT_SEED_LABEL_RENAME_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtSeedLabelRenameFinding[];
  readonly diagnostics: readonly DbtSeedLabelRenameDiagnostic[];
} {
  if (!record(input)) throw invalid();
  checkList(input.base_classifications);
  checkList(input.head_classifications, ITEM_LIMIT - input.base_classifications.length);
  const base = indexInventory(input.base, input.base_classifications);
  const head = indexInventory(input.head, input.head_classifications);
  const renames = indexRenames(input.renames);
  const findings: DbtSeedLabelRenameFinding[] = [];
  const diagnostics: DbtSeedLabelRenameDiagnostic[] = [];
  const result = {
    validatorVersion: DBT_SEED_LABEL_RENAME_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  } as const;
  for (const side of ['base', 'head'] as const) {
    if (!input[side].complete) diagnostics.push({ code: 'incomplete-inventory', side });
  }
  if (diagnostics.length) return result;

  const retained = countRetainedDependencies(base, head, diagnostics);
  for (const pair of renames.unique) {
    const { seed_id, old_column_name, new_column_name } = pair;
    const source = coordinate(seed_id, old_column_name);
    const destination = coordinate(seed_id, new_column_name);
    if (renames.sources.get(source) !== 1 || renames.destinations.get(destination) !== 1) {
      diagnostics.push({ code: 'ambiguous-rename', ...pair });
      continue;
    }
    const before = base.headers.get(seed_id);
    const after = head.headers.get(seed_id);
    if (
      !before?.has(old_column_name) ||
      before.has(new_column_name) ||
      !after?.has(new_column_name) ||
      after.has(old_column_name)
    ) {
      diagnostics.push({ code: 'header-mismatch', ...pair });
      continue;
    }
    const missing = [...(base.labels.get(source) ?? [])]
      .filter((id) => !head.labels.get(destination)?.has(id))
      .sort();
    if (!missing.length) continue;
    const stranded = missing.filter((id) => head.labels.get(source)?.has(id));
    const prior = base.targets.get(source);
    const current = [...(head.targets.get(destination) ?? [])].sort(([a], [b]) => compare(a, b));
    let supported = 0;
    for (const [consumer_id, newTarget] of current) {
      const oldTarget = prior?.get(consumer_id);
      if (!oldTarget || base.incomplete.has(consumer_id) || head.incomplete.has(consumer_id))
        continue;
      supported++;
      findings.push({
        ...pair,
        consumer_id,
        missing_classification_ids: missing,
        stranded_classification_ids: stranded,
        base_witness: [`${seed_id}.${old_column_name}`, `${consumer_id}.${oldTarget}`],
        witness: [`${seed_id}.${new_column_name}`, `${consumer_id}.${newTarget}`],
        evidenceLevel: 'model_inferred',
      });
    }
    if (supported < (retained.get(seed_id) ?? 0))
      diagnostics.push({ code: 'incomplete-column-lineage', ...pair });
  }
  return result;
}
