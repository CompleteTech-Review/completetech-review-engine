/** Offline comparison of normalized journey graphs for newly stranded states. */
export const JOURNEY_TERMINAL_PATHS_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_EDGES = 20_000;

export interface JourneyTerminalSource {
  readonly path: string;
  readonly line: number;
}

export interface JourneyTerminalState {
  readonly id: string;
  readonly terminal?: 'success' | 'excluded';
  readonly source?: JourneyTerminalSource;
}

export interface JourneyTerminalEdge {
  readonly from: string;
  readonly to: string;
  /** Conditional edges represent a possible route and are included in reachability. */
  readonly conditional?: boolean;
}

export interface JourneyTerminalFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly startStateId?: string;
  readonly states: readonly JourneyTerminalState[];
  readonly edges: readonly JourneyTerminalEdge[];
}

export interface JourneyTerminalFinding {
  readonly flowId: string;
  readonly stateId: string;
  readonly source?: JourneyTerminalSource;
  readonly evidenceLevel: 'model_inferred';
}

export interface JourneyTerminalRevision {
  readonly flows: readonly JourneyTerminalFlow[];
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

function validSource(value: unknown): value is JourneyTerminalSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as JourneyTerminalSource;
  return (
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function validateRevision(revision: JourneyTerminalRevision): void {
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
    const states = new Set<string>();
    for (const state of flow.states) {
      if (
        !state ||
        typeof state !== 'object' ||
        Array.isArray(state) ||
        !validId(state.id) ||
        states.has(state.id) ||
        (state.terminal !== undefined &&
          state.terminal !== 'success' &&
          state.terminal !== 'excluded') ||
        (state.source !== undefined && !validSource(state.source))
      )
        throw new Error('invalid normalized input');
      states.add(state.id);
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

function analyze(
  flow: JourneyTerminalFlow,
): { reachable: Set<string>; stranded: Set<string> } | undefined {
  if (flow.status !== 'complete' || !flow.startStateId) return undefined;
  const stateById = new Map(flow.states.map((state) => [state.id, state]));
  if (!stateById.has(flow.startStateId)) return undefined;
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const edge of flow.edges) {
    // Dangling edges cannot establish reachability between normalized states.
    if (!stateById.has(edge.from) || !stateById.has(edge.to)) continue;
    const next = outgoing.get(edge.from);
    if (next) next.push(edge.to);
    else outgoing.set(edge.from, [edge.to]);
    const prior = incoming.get(edge.to);
    if (prior) prior.push(edge.from);
    else incoming.set(edge.to, [edge.from]);
  }
  const walk = (seeds: Iterable<string>, graph: Map<string, string[]>) => {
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
  };
  const reachable = walk([flow.startStateId], outgoing);
  const successful = flow.states
    .filter((state) => state.terminal === 'success')
    .map((state) => state.id);
  const canSucceed = walk(successful, incoming);
  return { reachable, stranded: new Set([...reachable].filter((id) => !canSucceed.has(id))) };
}

/** Compare complete, unambiguous normalized flows bound by the caller to two revisions. */
export function compareJourneyTerminalPaths(input: {
  readonly previous: JourneyTerminalRevision;
  readonly head: JourneyTerminalRevision;
}) {
  if (!input || !input.previous || !input.head) throw new Error('invalid normalized input');
  validateRevision(input.previous);
  validateRevision(input.head);
  const previousById = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const headById = new Map(input.head.flows.map((flow) => [flow.id, flow]));
  const findings: JourneyTerminalFinding[] = [];
  for (const [flowId, headFlow] of headById) {
    const previousFlow = previousById.get(flowId);
    if (!previousFlow) continue;
    const before = analyze(previousFlow);
    const after = analyze(headFlow);
    if (!before || !after) continue;
    const headStates = new Map(headFlow.states.map((state) => [state.id, state]));
    for (const stateId of after.stranded) {
      if (before.stranded.has(stateId)) continue;
      const state = headStates.get(stateId)!;
      findings.push({
        flowId,
        stateId,
        ...(state.source ? { source: { ...state.source } } : {}),
        evidenceLevel: 'model_inferred',
      });
    }
  }
  findings.sort((a, b) => compare(a.flowId, b.flowId) || compare(a.stateId, b.stateId));
  return { version: JOURNEY_TERMINAL_PATHS_VERSION, findings };
}
