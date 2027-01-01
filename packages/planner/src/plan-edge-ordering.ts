/** Directed edges: parent to child, or blocked issue to its blocker. */
export type EdgeKind = 'sub_issue' | 'blocked_by';
export type IssueIdentity = Readonly<{ key: string; id: string }>;
export type PlannedEdge = Readonly<{ kind: EdgeKind; from: string; to: string }>;
export type ObservedEdge = Readonly<{ kind: EdgeKind; from: string; to: string }>;
export type EdgeInventory = Readonly<{
  repository: string;
  complete: true;
  edges: readonly ObservedEdge[];
}>;

const nonempty = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value;
const issueKey = (value: unknown): value is string =>
  typeof value === 'string' && /^issue:\s*\S/.test(value);
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const signature = (edge: ObservedEdge): string => JSON.stringify([edge.kind, edge.from, edge.to]);

function validateEdge(edge: ObservedEdge, validEndpoint: (value: unknown) => boolean): void {
  if (
    !edge ||
    (edge.kind !== 'sub_issue' && edge.kind !== 'blocked_by') ||
    !validEndpoint(edge.from) ||
    !validEndpoint(edge.to)
  )
    throw new Error('Invalid edge');
  if (edge.from === edge.to) throw new Error('Self-link');
}

const observedNode = (id: string): string => `id:${id}`;
const unresolvedNode = (key: string): string => `key:${key}`;

type EdgeGraph = Readonly<{
  parents: Map<string, string>;
  graphs: Map<EdgeKind, Map<string, string[]>>;
}>;

function createEdgeGraph(): EdgeGraph {
  return {
    parents: new Map(),
    graphs: new Map<EdgeKind, Map<string, string[]>>([
      ['sub_issue', new Map()],
      ['blocked_by', new Map()],
    ]),
  };
}

function addGraphEdge(state: EdgeGraph, kind: EdgeKind, from: string, to: string): void {
  if (kind === 'sub_issue') {
    const parent = state.parents.get(to);
    if (parent !== undefined && parent !== from) throw new Error('Conflicting parent');
    state.parents.set(to, from);
  }
  const graph = state.graphs.get(kind)!;
  if (!graph.has(from)) graph.set(from, []);
  if (!graph.has(to)) graph.set(to, []);
  graph.get(from)!.push(to);
}

function assertAcyclic(state: EdgeGraph): void {
  for (const graph of state.graphs.values()) {
    const indegree = new Map<string, number>();
    for (const node of graph.keys()) indegree.set(node, 0);
    for (const targets of graph.values()) {
      for (const target of targets) indegree.set(target, indegree.get(target)! + 1);
    }
    const queue = [...indegree].filter(([, count]) => count === 0).map(([node]) => node);
    for (let i = 0; i < queue.length; i++) {
      for (const target of graph.get(queue[i]!)!) {
        const count = indegree.get(target)! - 1;
        indegree.set(target, count);
        if (count === 0) queue.push(target);
      }
    }
    if (queue.length !== graph.size) throw new Error('Edge cycle');
  }
}

function evaluateEdgePlan(
  repository: string,
  identities: readonly IssueIdentity[],
  approved: readonly PlannedEdge[],
  inventory: EdgeInventory,
  unresolvedKeys?: ReadonlySet<string>,
): ObservedEdge[] {
  if (!nonempty(repository) || !inventory || inventory.repository !== repository)
    throw new Error('Repository mismatch');
  if (inventory.complete !== true || !Array.isArray(inventory.edges))
    throw new Error('Inventory must be complete');
  if (!Array.isArray(identities) || !Array.isArray(approved)) throw new Error('Invalid input');

  const byKey = new Map<string, string>();
  const ids = new Set<string>();
  for (const identity of identities) {
    if (!identity || !issueKey(identity.key) || !nonempty(identity.id))
      throw new Error('Invalid issue identity');
    if (byKey.has(identity.key) || ids.has(identity.id))
      throw new Error('Duplicate issue identity');
    byKey.set(identity.key, identity.id);
    ids.add(identity.id);
  }

  if (unresolvedKeys !== undefined) {
    for (const key of unresolvedKeys) {
      if (!issueKey(key)) throw new Error('Invalid issue key');
      if (byKey.has(key)) throw new Error('Duplicate issue identity');
    }
  }

  const observed = new Set<string>();
  const state = createEdgeGraph();
  for (const edge of inventory.edges) {
    validateEdge(edge, nonempty);
    const key = signature(edge);
    if (observed.has(key)) throw new Error('Duplicate observed edge');
    observed.add(key);
    addGraphEdge(state, edge.kind, observedNode(edge.from), observedNode(edge.to));
  }

  const proposed = new Set<string>();
  const batch: { planned: PlannedEdge; edge: ObservedEdge }[] = [];
  for (const planned of approved) {
    validateEdge(planned, issueKey);
    const plannedKey = signature(planned);
    if (proposed.has(plannedKey)) throw new Error('Duplicate proposed edge');
    proposed.add(plannedKey);

    const fromId = byKey.get(planned.from);
    const toId = byKey.get(planned.to);
    if (fromId !== undefined && toId !== undefined) {
      const edge = { kind: planned.kind, from: fromId, to: toId };
      if (!observed.has(signature(edge))) {
        addGraphEdge(state, edge.kind, observedNode(fromId), observedNode(toId));
        batch.push({ planned, edge });
      }
      continue;
    }

    if (
      (fromId === undefined && !unresolvedKeys?.has(planned.from)) ||
      (toId === undefined && !unresolvedKeys?.has(planned.to))
    ) {
      throw new Error('Missing issue endpoint');
    }

    const fromNode = fromId !== undefined ? observedNode(fromId) : unresolvedNode(planned.from);
    const toNode = toId !== undefined ? observedNode(toId) : unresolvedNode(planned.to);
    addGraphEdge(state, planned.kind, fromNode, toNode);
  }

  assertAcyclic(state);
  batch.sort(
    (a, b) =>
      compare(a.planned.kind, b.planned.kind) ||
      compare(a.planned.from, b.planned.from) ||
      compare(a.planned.to, b.planned.to),
  );
  return batch.map(({ edge }) => edge);
}

/** Caller verifies approval, identity mappings, repository and inventory completeness. */
export function planEdgeOrdering(
  repository: string,
  identities: readonly IssueIdentity[],
  approved: readonly PlannedEdge[],
  inventory: EdgeInventory,
): ObservedEdge[] {
  return evaluateEdgePlan(repository, identities, approved, inventory);
}

/**
 * Validate the full proposed edge graph including known unresolved issue keys,
 * returning only ready (fully resolved, unobserved) edges in deterministic order.
 */
export function planPartialEdgeOrdering(
  repository: string,
  identities: readonly IssueIdentity[],
  unresolvedKeys: ReadonlySet<string>,
  approved: readonly PlannedEdge[],
  inventory: EdgeInventory,
): ObservedEdge[] {
  return evaluateEdgePlan(repository, identities, approved, inventory, unresolvedKeys);
}
