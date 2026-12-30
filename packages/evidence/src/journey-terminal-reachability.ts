/** Offline comparison of normalized journey graphs for newly trapped cycles. */
export const JOURNEY_TERMINAL_REACHABILITY_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_EDGES = 20_000;

export interface JourneyReachabilityState {
  readonly id: string;
  readonly terminal?: 'success' | 'excluded';
}

export interface JourneyReachabilityEdge {
  readonly from: string;
  readonly to: string;
  /** Conditional edges represent a possible route and are included in reachability. */
  readonly conditional?: boolean;
}

export interface JourneyReachabilityFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly startStateId?: string;
  readonly states: readonly JourneyReachabilityState[];
  readonly edges: readonly JourneyReachabilityEdge[];
}

export interface JourneyReachabilityRevision {
  readonly flows: readonly JourneyReachabilityFlow[];
}

export interface JourneyTrappedCycleFinding {
  readonly flowId: string;
  /** State identities in the cyclic strongly connected component, sorted by ID. */
  readonly stateIds: readonly string[];
  /** A closed cycle whose adjacent IDs are connected by head-flow transitions. */
  readonly cycleWitness: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

function validateRevision(revision: JourneyReachabilityRevision): void {
  if (!revision || !Array.isArray(revision.flows) || revision.flows.length > MAX_FLOWS)
    throw new Error('invalid normalized input');
  const flowIds = new Set<string>();
  let totalStates = 0;
  let totalEdges = 0;
  for (const flow of revision.flows) {
    if (
      !flow ||
      typeof flow !== 'object' ||
      Array.isArray(flow) ||
      !validId(flow.id) ||
      flowIds.has(flow.id) ||
      !['complete', 'incomplete', 'ambiguous'].includes(flow.status) ||
      !Array.isArray(flow.states) ||
      !Array.isArray(flow.edges)
    )
      throw new Error('invalid normalized input');
    flowIds.add(flow.id);
    totalStates += flow.states.length;
    totalEdges += flow.edges.length;
    if (totalStates > MAX_STATES || totalEdges > MAX_EDGES)
      throw new Error('invalid normalized input');
    const stateIds = new Set<string>();
    for (const state of flow.states) {
      if (
        !state ||
        typeof state !== 'object' ||
        Array.isArray(state) ||
        !validId(state.id) ||
        stateIds.has(state.id) ||
        (state.terminal !== undefined &&
          state.terminal !== 'success' &&
          state.terminal !== 'excluded')
      )
        throw new Error('invalid normalized input');
      stateIds.add(state.id);
    }
    if (flow.startStateId !== undefined && !validId(flow.startStateId))
      throw new Error('invalid normalized input');
    for (const edge of flow.edges) {
      if (
        !edge ||
        typeof edge !== 'object' ||
        Array.isArray(edge) ||
        !validId(edge.from) ||
        !validId(edge.to) ||
        (edge.conditional !== undefined && typeof edge.conditional !== 'boolean')
      )
        throw new Error('invalid normalized input');
    }
  }
}

function graphFor(flow: JourneyReachabilityFlow) {
  const ids = new Set(flow.states.map(({ id }) => id));
  const outgoing = new Map<string, Set<string>>();
  const incoming = new Map<string, Set<string>>();
  for (const edge of flow.edges) {
    // Dangling edges cannot connect declared normalized states.
    if (!ids.has(edge.from) || !ids.has(edge.to)) continue;
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, new Set());
    if (!incoming.has(edge.to)) incoming.set(edge.to, new Set());
    outgoing.get(edge.from)!.add(edge.to);
    incoming.get(edge.to)!.add(edge.from);
  }
  return { ids, outgoing, incoming };
}

function walk(seeds: Iterable<string>, graph: Map<string, Set<string>>): Set<string> {
  const visited = new Set(seeds);
  const queue = [...visited];
  for (let index = 0; index < queue.length; index++) {
    for (const next of graph.get(queue[index]!) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return visited;
}

/** Iterative Kosaraju traversal avoids recursion limits on the bounded state graph. */
function components(
  nodes: Set<string>,
  outgoing: Map<string, Set<string>>,
  incoming: Map<string, Set<string>>,
) {
  const visited = new Set<string>();
  const finish: string[] = [];
  for (const root of [...nodes].sort(compare)) {
    if (visited.has(root)) continue;
    visited.add(root);
    const stack: Array<{ id: string; next: string[]; index: number }> = [
      {
        id: root,
        next: [...(outgoing.get(root) ?? [])].filter((id) => nodes.has(id)).sort(compare),
        index: 0,
      },
    ];
    while (stack.length) {
      const frame = stack[stack.length - 1]!;
      const next = frame.next[frame.index++];
      if (next !== undefined) {
        if (visited.has(next)) continue;
        visited.add(next);
        stack.push({
          id: next,
          next: [...(outgoing.get(next) ?? [])].filter((id) => nodes.has(id)).sort(compare),
          index: 0,
        });
      } else {
        finish.push(frame.id);
        stack.pop();
      }
    }
  }
  const assigned = new Set<string>();
  const result: string[][] = [];
  for (const root of finish.reverse()) {
    if (assigned.has(root)) continue;
    const component: string[] = [];
    const stack = [root];
    assigned.add(root);
    while (stack.length) {
      const id = stack.pop()!;
      component.push(id);
      for (const next of incoming.get(id) ?? []) {
        if (nodes.has(next) && !assigned.has(next)) {
          assigned.add(next);
          stack.push(next);
        }
      }
    }
    component.sort(compare);
    result.push(component);
  }
  return result;
}

function cycleWitness(stateIds: readonly string[], outgoing: Map<string, Set<string>>): string[] {
  const members = new Set(stateIds);
  const start = stateIds[0]!;
  const predecessor = new Map<string, string>();
  const visited = new Set([start]);
  const queue = [start];
  for (let index = 0; index < queue.length; index++) {
    const from = queue[index]!;
    for (const to of [...(outgoing.get(from) ?? [])]
      .filter((id) => members.has(id))
      .sort(compare)) {
      if (to === start) {
        const path = [from];
        while (path[0] !== start) path.unshift(predecessor.get(path[0]!)!);
        return [...path, start];
      }
      if (!visited.has(to)) {
        visited.add(to);
        predecessor.set(to, from);
        queue.push(to);
      }
    }
  }
  throw new Error('invalid normalized input');
}

function analyze(flow: JourneyReachabilityFlow) {
  if (flow.status !== 'complete' || !flow.startStateId) return undefined;
  const graph = graphFor(flow);
  if (!graph.ids.has(flow.startStateId)) return undefined;
  const reachable = walk([flow.startStateId], graph.outgoing);
  const terminals = flow.states.filter((state) => state.terminal !== undefined).map(({ id }) => id);
  const canReachTerminal = walk(terminals, graph.incoming);
  const stranded = new Set([...reachable].filter((id) => !canReachTerminal.has(id)));
  const cycles = components(stranded, graph.outgoing, graph.incoming).filter(
    (ids) => ids.length > 1 || graph.outgoing.get(ids[0]!)?.has(ids[0]!),
  );
  return { stranded, cycles, outgoing: graph.outgoing };
}

/** Compare complete normalized flows and report newly stranded cyclic components. */
export function compareJourneyTerminalReachability(input: {
  readonly previous: JourneyReachabilityRevision;
  readonly head: JourneyReachabilityRevision;
}) {
  if (!input || !input.previous || !input.head) throw new Error('invalid normalized input');
  validateRevision(input.previous);
  validateRevision(input.head);
  const previousById = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const findings: JourneyTrappedCycleFinding[] = [];
  for (const headFlow of input.head.flows) {
    const previousFlow = previousById.get(headFlow.id);
    if (!previousFlow) continue;
    const before = analyze(previousFlow);
    const after = analyze(headFlow);
    if (!before || !after) continue;
    for (const stateIds of after.cycles) {
      if (!stateIds.some((id) => !before.stranded.has(id))) continue;
      findings.push({
        flowId: headFlow.id,
        stateIds,
        cycleWitness: cycleWitness(stateIds, after.outgoing),
        evidenceLevel: 'model_inferred',
      });
    }
  }
  findings.sort((a, b) => compare(a.flowId, b.flowId) || compare(a.stateIds[0]!, b.stateIds[0]!));
  return { version: JOURNEY_TERMINAL_REACHABILITY_VERSION, findings };
}
