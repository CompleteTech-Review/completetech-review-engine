/** Offline comparison of normalized journey graphs for increases in minimum user actions. */
export const JOURNEY_TERMINAL_STEP_DISTANCE_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_EDGES = 20_000;

export type JourneyStepEdgeTrigger = 'automatic' | 'user';

export interface JourneyStepDistanceState {
  readonly id: string;
  readonly terminal?: 'success' | 'excluded';
}

export interface JourneyStepDistanceEdge {
  readonly from: string;
  readonly to: string;
  /** Caller-classified edge cost: automatic edges cost 0 user actions; user edges cost 1. */
  readonly trigger: JourneyStepEdgeTrigger;
  /** Conditional edges represent a possible route and are included in shortest-path search. */
  readonly conditional?: boolean;
}

export interface JourneyStepDistanceFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly startStateId?: string;
  readonly states: readonly JourneyStepDistanceState[];
  readonly edges: readonly JourneyStepDistanceEdge[];
}

export interface JourneyStepDistanceRevision {
  readonly flows: readonly JourneyStepDistanceFlow[];
}

export interface JourneyStepDistanceFinding {
  readonly flowId: string;
  readonly destinationStateId: string;
  readonly previousActionCount: number;
  readonly headActionCount: number;
  /** Deterministic shortest witness path of state IDs from startStateId to destinationStateId. */
  readonly pathWitness: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

interface WeightedEdge {
  readonly to: string;
  readonly cost: 0 | 1;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

function validateRevision(revision: JourneyStepDistanceRevision): void {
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
        (edge.trigger !== 'automatic' && edge.trigger !== 'user') ||
        (edge.conditional !== undefined && typeof edge.conditional !== 'boolean')
      )
        throw new Error('invalid normalized input');
    }
  }
}

function graphFor(flow: JourneyStepDistanceFlow) {
  const ids = new Set(flow.states.map(({ id }) => id));
  const edgeCosts = new Map<string, Map<string, 0 | 1>>();
  for (const edge of flow.edges) {
    // Dangling edges cannot connect declared normalized states.
    if (!ids.has(edge.from) || !ids.has(edge.to)) continue;
    const cost: 0 | 1 = edge.trigger === 'automatic' ? 0 : 1;
    let targets = edgeCosts.get(edge.from);
    if (!targets) {
      targets = new Map();
      edgeCosts.set(edge.from, targets);
    }
    const existing = targets.get(edge.to);
    if (existing === undefined || cost < existing) targets.set(edge.to, cost);
  }
  const outgoing = new Map<string, WeightedEdge[]>();
  for (const [from, targets] of edgeCosts) {
    outgoing.set(
      from,
      [...targets.entries()]
        .map(([to, cost]) => ({ to, cost }))
        .sort((a, b) => compare(a.to, b.to)),
    );
  }
  return { ids, outgoing };
}

/** Bounded 0-1 BFS computes minimum user-action counts without enumerating paths. */
function shortestDistances(startStateId: string, outgoing: Map<string, readonly WeightedEdge[]>) {
  const dist = new Map<string, number>([[startStateId, 0]]);
  const predecessor = new Map<string, string>();
  const settled = new Set<string>();
  const front: string[] = [];
  const back: string[] = [startStateId];
  let backIndex = 0;

  while (front.length > 0 || backIndex < back.length) {
    const from = front.length > 0 ? front.pop()! : back[backIndex++]!;
    if (settled.has(from)) continue;
    settled.add(from);
    const current = dist.get(from)!;
    const zeroNext: string[] = [];
    for (const { to, cost } of outgoing.get(from) ?? []) {
      const nextDist = current + cost;
      const seen = dist.get(to);
      if (seen !== undefined && nextDist >= seen) continue;
      dist.set(to, nextDist);
      predecessor.set(to, from);
      if (cost === 0) zeroNext.push(to);
      else back.push(to);
    }
    for (let index = zeroNext.length - 1; index >= 0; index--) {
      front.push(zeroNext[index]!);
    }
  }

  return { dist, predecessor };
}

function buildWitness(
  startStateId: string,
  destinationStateId: string,
  predecessor: Map<string, string>,
): string[] {
  const path: string[] = [destinationStateId];
  let current = destinationStateId;
  while (current !== startStateId) {
    const prev = predecessor.get(current);
    if (prev === undefined) throw new Error('invalid normalized input');
    path.push(prev);
    current = prev;
  }
  path.reverse();
  return path;
}

function analyze(flow: JourneyStepDistanceFlow) {
  if (flow.status !== 'complete' || !flow.startStateId) return undefined;
  const graph = graphFor(flow);
  if (!graph.ids.has(flow.startStateId)) return undefined;
  const { dist, predecessor } = shortestDistances(flow.startStateId, graph.outgoing);
  const successIds = new Set(
    flow.states.filter((state) => state.terminal === 'success').map(({ id }) => id),
  );
  return { startStateId: flow.startStateId, dist, predecessor, successIds };
}

/** Compare complete normalized flows and report retained successful destinations requiring more user actions. */
export function compareJourneyTerminalStepDistance(input: {
  readonly previous: JourneyStepDistanceRevision;
  readonly head: JourneyStepDistanceRevision;
}) {
  if (!input || !input.previous || !input.head) throw new Error('invalid normalized input');
  validateRevision(input.previous);
  validateRevision(input.head);
  const previousById = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const findings: JourneyStepDistanceFinding[] = [];
  for (const headFlow of input.head.flows) {
    const previousFlow = previousById.get(headFlow.id);
    if (!previousFlow) continue;
    const before = analyze(previousFlow);
    const after = analyze(headFlow);
    if (!before || !after) continue;
    for (const destinationStateId of after.successIds) {
      if (!before.successIds.has(destinationStateId)) continue;
      const previousActionCount = before.dist.get(destinationStateId);
      const headActionCount = after.dist.get(destinationStateId);
      if (previousActionCount === undefined || headActionCount === undefined) continue;
      if (headActionCount <= previousActionCount) continue;
      findings.push({
        flowId: headFlow.id,
        destinationStateId,
        previousActionCount,
        headActionCount,
        pathWitness: buildWitness(after.startStateId, destinationStateId, after.predecessor),
        evidenceLevel: 'model_inferred',
      });
    }
  }
  findings.sort(
    (a, b) => compare(a.flowId, b.flowId) || compare(a.destinationStateId, b.destinationStateId),
  );
  return { version: JOURNEY_TERMINAL_STEP_DISTANCE_VERSION, findings };
}
