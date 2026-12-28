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

/** Caller verifies approval, identity mappings, repository and inventory completeness. */
export function planEdgeOrdering(
  repository: string,
  identities: readonly IssueIdentity[],
  approved: readonly PlannedEdge[],
  inventory: EdgeInventory,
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

  const observed = new Set<string>();
  const parents = new Map<string, string>();
  const graphs = new Map<EdgeKind, Map<string, string[]>>([
    ['sub_issue', new Map()],
    ['blocked_by', new Map()],
  ]);
  function add(edge: ObservedEdge): void {
    if (edge.kind === 'sub_issue') {
      const parent = parents.get(edge.to);
      if (parent !== undefined && parent !== edge.from) throw new Error('Conflicting parent');
      parents.set(edge.to, edge.from);
    }
    const graph = graphs.get(edge.kind)!;
    if (!graph.has(edge.from)) graph.set(edge.from, []);
    if (!graph.has(edge.to)) graph.set(edge.to, []);
    graph.get(edge.from)!.push(edge.to);
  }
  for (const edge of inventory.edges) {
    validateEdge(edge, nonempty);
    const key = signature(edge);
    if (observed.has(key)) throw new Error('Duplicate observed edge');
    observed.add(key);
    add(edge);
  }

  const proposed = new Set<string>();
  const batch: { planned: PlannedEdge; edge: ObservedEdge }[] = [];
  for (const planned of approved) {
    validateEdge(planned, issueKey);
    const from = byKey.get(planned.from);
    const to = byKey.get(planned.to);
    if (from === undefined || to === undefined) throw new Error('Missing issue endpoint');
    const edge = { kind: planned.kind, from, to };
    const key = signature(edge);
    if (proposed.has(key)) throw new Error('Duplicate proposed edge');
    proposed.add(key);
    if (!observed.has(key)) {
      add(edge);
      batch.push({ planned, edge });
    }
  }

  for (const graph of graphs.values()) {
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
  batch.sort(
    (a, b) =>
      compare(a.planned.kind, b.planned.kind) ||
      compare(a.planned.from, b.planned.from) ||
      compare(a.planned.to, b.planned.to),
  );
  return batch.map(({ edge }) => edge);
}
