/** Offline comparison of outcome reachability from retained journey actions. */
export const JOURNEY_TERMINAL_OUTCOME_DRIFT_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_EDGES = 20_000;
const MAX_ACTIONS = 10_000;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

export interface JourneyOutcomeDriftState {
  readonly id: string;
  readonly outcome?: 'success' | 'failure';
}

export interface JourneyOutcomeDriftEdge {
  readonly from: string;
  readonly to: string;
  /** Conditional edges represent a possible route and count for reachability. */
  readonly conditional?: boolean;
}

export interface JourneyOutcomeDriftAction {
  readonly id: string;
  readonly stateId: string;
}

export interface JourneyOutcomeDriftFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly startStateId?: string;
  readonly states: readonly JourneyOutcomeDriftState[];
  readonly edges: readonly JourneyOutcomeDriftEdge[];
  readonly actions: readonly JourneyOutcomeDriftAction[];
}

export interface JourneyOutcomeDriftRevision {
  readonly flows: readonly JourneyOutcomeDriftFlow[];
}

export interface JourneyOutcomeDriftFinding {
  readonly flowId: string;
  readonly actionId: string;
  readonly stateId: string;
  readonly evidenceLevel: 'model_inferred';
}

function validateRevision(revision: JourneyOutcomeDriftRevision): void {
  if (!revision || !Array.isArray(revision.flows) || revision.flows.length > MAX_FLOWS)
    throw new Error('invalid normalized input');
  const flowIds = new Set<string>();
  let totalStates = 0;
  let totalEdges = 0;
  let totalActions = 0;
  for (const flow of revision.flows) {
    if (
      !flow ||
      typeof flow !== 'object' ||
      Array.isArray(flow) ||
      !validId(flow.id) ||
      flowIds.has(flow.id) ||
      !['complete', 'incomplete', 'ambiguous'].includes(flow.status) ||
      !Array.isArray(flow.states) ||
      !Array.isArray(flow.edges) ||
      !Array.isArray(flow.actions)
    )
      throw new Error('invalid normalized input');
    flowIds.add(flow.id);
    totalStates += flow.states.length;
    totalEdges += flow.edges.length;
    totalActions += flow.actions.length;
    if (totalStates > MAX_STATES || totalEdges > MAX_EDGES || totalActions > MAX_ACTIONS)
      throw new Error('invalid normalized input');
    const stateIds = new Set<string>();
    for (const state of flow.states) {
      if (
        !state ||
        typeof state !== 'object' ||
        Array.isArray(state) ||
        !validId(state.id) ||
        stateIds.has(state.id) ||
        (state.outcome !== undefined && state.outcome !== 'success' && state.outcome !== 'failure')
      )
        throw new Error('invalid normalized input');
      stateIds.add(state.id);
    }
    if (flow.startStateId !== undefined && !validId(flow.startStateId))
      throw new Error('invalid normalized input');
    const actionIds = new Set<string>();
    for (const action of flow.actions) {
      if (
        !action ||
        typeof action !== 'object' ||
        Array.isArray(action) ||
        !validId(action.id) ||
        !validId(action.stateId) ||
        actionIds.has(action.id)
      )
        throw new Error('invalid normalized input');
      actionIds.add(action.id);
    }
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

/** Reverse traversal marks states that can reach each caller-labeled terminal outcome. */
function analyze(flow: JourneyOutcomeDriftFlow) {
  if (flow.status !== 'complete' || !flow.startStateId) return undefined;
  const ids = new Set(flow.states.map(({ id }) => id));
  if (!ids.has(flow.startStateId)) return undefined;
  const incoming = new Map<string, Set<string>>();
  for (const edge of flow.edges) {
    if (!ids.has(edge.from) || !ids.has(edge.to)) continue;
    if (!incoming.has(edge.to)) incoming.set(edge.to, new Set());
    incoming.get(edge.to)!.add(edge.from);
  }
  const canReach = (outcome: 'success' | 'failure') => {
    const seeds = flow.states.filter((state) => state.outcome === outcome).map(({ id }) => id);
    const visited = new Set(seeds);
    const queue = [...seeds];
    for (let index = 0; index < queue.length; index++) {
      for (const previous of incoming.get(queue[index]!) ?? []) {
        if (!visited.has(previous)) {
          visited.add(previous);
          queue.push(previous);
        }
      }
    }
    return visited;
  };
  return { success: canReach('success'), failure: canReach('failure'), ids };
}

/** Report retained actions whose reachable terminal outcomes regress from success to failure. */
export function compareJourneyTerminalOutcomeDrift(input: {
  readonly previous: JourneyOutcomeDriftRevision;
  readonly head: JourneyOutcomeDriftRevision;
}) {
  if (!input || !input.previous || !input.head) throw new Error('invalid normalized input');
  validateRevision(input.previous);
  validateRevision(input.head);
  const previousById = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const findings: JourneyOutcomeDriftFinding[] = [];
  for (const headFlow of input.head.flows) {
    const previousFlow = previousById.get(headFlow.id);
    if (!previousFlow) continue;
    const before = analyze(previousFlow);
    const after = analyze(headFlow);
    if (!before || !after) continue;
    const previousActions = new Map(previousFlow.actions.map((action) => [action.id, action]));
    for (const action of headFlow.actions) {
      const previousAction = previousActions.get(action.id);
      if (!previousAction || previousAction.stateId !== action.stateId) continue;
      if (!before.ids.has(action.stateId) || !after.ids.has(action.stateId)) continue;
      if (
        before.success.has(action.stateId) &&
        !after.success.has(action.stateId) &&
        after.failure.has(action.stateId)
      ) {
        findings.push({
          flowId: headFlow.id,
          actionId: action.id,
          stateId: action.stateId,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  findings.sort((a, b) => compare(a.flowId, b.flowId) || compare(a.actionId, b.actionId));
  return { version: JOURNEY_TERMINAL_OUTCOME_DRIFT_VERSION, findings };
}
