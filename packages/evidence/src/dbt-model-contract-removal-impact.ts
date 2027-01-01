import {
  projectDbtModelLineage,
  type DbtManifestNode,
  type DbtManifestSource,
} from './dbt-model-lineage.js';

export const DBT_MODEL_CONTRACT_REMOVAL_IMPACT_VERSION = '1.0.0';
const evidenceLevel = 'model_inferred';
const TRAVERSAL_LIMIT = 100_000;
const WITNESS_ID_LIMIT = 100_000;

type ContractNode = DbtManifestNode &
  (
    | { readonly resource_type: 'exposure'; readonly published: boolean }
    | {
        readonly resource_type: 'model';
        readonly enabled: boolean;
        readonly contract_enforced?: boolean;
      }
    | { readonly resource_type: 'snapshot' | 'seed' }
  );

export interface DbtContractInventory {
  readonly nodes: readonly ContractNode[];
  readonly sources: readonly DbtManifestSource[];
}

export interface DbtContractRemovalFinding {
  readonly exposureId: string;
  readonly modelId: string;
  readonly nodeIds: readonly string[];
  readonly evidenceLevel: typeof evidenceLevel;
}

export interface DbtContractDiagnostic {
  readonly exposureId: string;
  readonly side: 'base' | 'head';
  readonly code:
    'unresolved-node' | 'incomplete-input' | 'cycle' | 'unknown-contract' | 'disabled-model';
  readonly nodeId?: string;
  readonly evidenceLevel: typeof evidenceLevel;
}

function indexInventory(inventory: DbtContractInventory) {
  const invalid = () => new Error('invalid dbt contract inventory');
  if (!inventory || !Array.isArray(inventory.nodes) || inventory.nodes.length > 5000)
    throw invalid();
  // Bound individual arrays before the shared validator checks IDs, duplicates and totals.
  for (const node of inventory.nodes) {
    if ((node?.depends_on?.nodes?.length ?? 0) > 20000) throw invalid();
  }
  projectDbtModelLineage({
    nodes: inventory.nodes,
    sources: inventory.sources,
    changedModelIds: [],
  });
  const exposures = new Set(
    inventory.nodes
      .filter((node) => node.resource_type === 'exposure')
      .map((node) => node.unique_id),
  );
  const published = new Set<string>();
  const contracts = new Map<string, boolean | undefined>();
  const disabled = new Set<string>();
  const edges = new Map<string, readonly string[] | undefined>();
  for (const node of inventory.nodes) {
    const id = node.unique_id;
    switch (node.resource_type) {
      case 'exposure':
        if (typeof node.published !== 'boolean') throw invalid();
        if (node.published) published.add(id);
        break;
      case 'model':
        if (
          typeof node.enabled !== 'boolean' ||
          (node.contract_enforced !== undefined && typeof node.contract_enforced !== 'boolean')
        )
          throw invalid();
        if (node.enabled) contracts.set(id, node.contract_enforced);
        else disabled.add(id);
        break;
      case 'seed':
      case 'snapshot':
        break;
      default:
        throw invalid();
    }
    const deps = node.depends_on?.nodes;
    for (const dep of deps ?? []) {
      if (typeof dep !== 'string' || exposures.has(dep)) throw invalid();
    }
    // Both traversal and cycle detection must stop at disabled models.
    if (!disabled.has(id)) edges.set(id, deps && [...deps].sort());
  }
  for (const source of inventory.sources) edges.set(source.unique_id, []);
  return { published, contracts, disabled, edges };
}

type Graph = ReturnType<typeof indexInventory>;

// A second incoming edge can simply be a diamond. Peel the reachable DAG in
// topological order so only a real cycle prevents a complete traversal.
function hasCycle(incoming: Map<string, number>, edges: Graph['edges']): boolean {
  const ready: string[] = [];
  for (const [id, count] of incoming) if (count === 0) ready.push(id);
  for (const id of ready) {
    for (const dep of edges.get(id) ?? []) {
      const count = incoming.get(dep)!;
      incoming.set(dep, count - 1);
      if (count === 1) ready.push(dep);
    }
  }
  return ready.length !== incoming.size;
}

function trace(
  graph: Graph,
  exposureId: string,
  side: DbtContractDiagnostic['side'],
  diagnostics: DbtContractDiagnostic[],
  budget: { steps: number },
) {
  const parents = new Map<string, string>();
  const incoming = new Map([[exposureId, 0]]);
  const queue = [exposureId];
  let complete = true;
  // FIFO discovery through sorted adjacency lists picks the lexicographically
  // first shortest path without enumerating routes through shared branches.
  for (const id of queue) {
    const deps = graph.edges.get(id);
    budget.steps -= 1 + (deps?.length ?? 0);
    if (budget.steps < 0) throw new RangeError('dbt contract traversal limit exceeded');
    if (graph.disabled.has(id)) {
      diagnostics.push({ exposureId, side, nodeId: id, code: 'disabled-model', evidenceLevel });
      continue;
    }
    if (!deps) {
      const code = graph.edges.has(id) ? 'incomplete-input' : 'unresolved-node';
      diagnostics.push({ exposureId, side, nodeId: id, code, evidenceLevel });
      complete = false;
      continue;
    }
    for (const dep of deps) {
      if (!incoming.has(dep)) {
        queue.push(dep);
        parents.set(dep, id);
      }
      incoming.set(dep, (incoming.get(dep) ?? 0) + 1);
    }
  }
  if (hasCycle(incoming, graph.edges)) {
    diagnostics.push({ exposureId, side, code: 'cycle', evidenceLevel });
    complete = false;
  }
  return complete ? parents : undefined;
}

/** Compare resolved, published exposure-to-model reachability in two revisions. */
export function compareDbtModelContractRemovalImpact(input: {
  readonly base: DbtContractInventory;
  readonly head: DbtContractInventory;
}) {
  if (!input) throw new Error('invalid dbt contract comparison');
  const base = indexInventory(input.base);
  const head = indexInventory(input.head);
  const findings: DbtContractRemovalFinding[] = [];
  const diagnostics: DbtContractDiagnostic[] = [];
  const budget = { steps: TRAVERSAL_LIMIT };
  let remainingIds = WITNESS_ID_LIMIT;
  for (const exposureId of [...base.published].sort()) {
    if (!head.published.has(exposureId)) continue;
    const before = trace(base, exposureId, 'base', diagnostics, budget);
    const after = trace(head, exposureId, 'head', diagnostics, budget);
    if (!before || !after) continue;
    for (const modelId of [...after.keys()].sort()) {
      if (!before.has(modelId) || !base.contracts.has(modelId) || !head.contracts.has(modelId))
        continue;
      const prior = base.contracts.get(modelId);
      const current = head.contracts.get(modelId);
      if (prior === undefined)
        diagnostics.push({
          exposureId,
          side: 'base',
          nodeId: modelId,
          code: 'unknown-contract',
          evidenceLevel,
        });
      if (current === undefined)
        diagnostics.push({
          exposureId,
          side: 'head',
          nodeId: modelId,
          code: 'unknown-contract',
          evidenceLevel,
        });
      if (prior !== true || current !== false) continue;

      const nodeIds = [];
      for (let id: string | undefined = modelId; id !== undefined; id = after.get(id)) {
        if (--remainingIds < 0) throw new RangeError('dbt contract witness limit exceeded');
        nodeIds.push(id);
      }
      findings.push({ exposureId, modelId, nodeIds: nodeIds.reverse(), evidenceLevel });
    }
  }
  return {
    validatorVersion: DBT_MODEL_CONTRACT_REMOVAL_IMPACT_VERSION,
    evidenceLevel,
    findings,
    diagnostics,
  } as const;
}
