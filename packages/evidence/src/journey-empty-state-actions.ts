/** Offline comparison of explicit next actions from normalized journey empty states. */
export const JOURNEY_EMPTY_STATE_ACTIONS_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_EDGES = 20_000;
const MAX_OUTCOMES = 10_000;

export interface JourneyEmptyStateSource {
  readonly path: string;
  readonly line: number;
}

export interface JourneyEmptyState {
  readonly id: string;
  /** Caller-observed normalized UI state kind. */
  readonly kind: string;
  /** Empty-state outcomes explicitly permitted by the caller; an empty list can be terminal. */
  readonly permittedOutcomes: readonly string[];
  readonly source?: JourneyEmptyStateSource;
}

export interface JourneyEmptyStateEdge {
  readonly from: string;
  readonly to: string;
  readonly outcome?: string;
  /** A visible control with enabled=false does not establish a usable transition. */
  readonly enabled?: boolean;
  /** Unknown guards are possible actions and prevent a definite loss finding. */
  readonly guard?: 'true' | 'false' | 'unknown';
}

export interface JourneyEmptyStateFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly startStateId?: string;
  readonly states: readonly JourneyEmptyState[];
  readonly edges: readonly JourneyEmptyStateEdge[];
}

export interface JourneyEmptyStateRevision {
  readonly flows: readonly JourneyEmptyStateFlow[];
}

export interface JourneyEmptyStateFinding {
  readonly flowId: string;
  readonly stateId: string;
  readonly stateKind: string;
  readonly lostOutcomes: readonly string[];
  readonly source?: JourneyEmptyStateSource;
  readonly evidenceLevel: 'model_inferred';
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

function validSource(value: unknown): value is JourneyEmptyStateSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as JourneyEmptyStateSource;
  return (
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function validateRevision(revision: JourneyEmptyStateRevision): void {
  if (!revision || !Array.isArray(revision.flows) || revision.flows.length > MAX_FLOWS)
    throw new Error('invalid normalized input');
  const flowIds = new Set<string>();
  let totalStates = 0;
  let totalEdges = 0;
  let totalOutcomes = 0;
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
        !validId(state.kind) ||
        !Array.isArray(state.permittedOutcomes) ||
        (state.source !== undefined && !validSource(state.source))
      )
        throw new Error('invalid normalized input');
      stateIds.add(state.id);
      totalOutcomes += state.permittedOutcomes.length;
      if (totalOutcomes > MAX_OUTCOMES) throw new Error('invalid normalized input');
      const outcomes = new Set<string>();
      for (const outcome of state.permittedOutcomes) {
        if (!validId(outcome) || outcomes.has(outcome)) throw new Error('invalid normalized input');
        outcomes.add(outcome);
      }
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
        (edge.outcome !== undefined && !validId(edge.outcome)) ||
        (edge.outcome !== undefined && typeof edge.enabled !== 'boolean') ||
        (edge.guard !== undefined && !['true', 'false', 'unknown'].includes(edge.guard))
      )
        throw new Error('invalid normalized input');
    }
  }
}

function analyze(flow: JourneyEmptyStateFlow) {
  if (flow.status !== 'complete' || !flow.startStateId) return undefined;
  const states = new Map(flow.states.map((state) => [state.id, state]));
  if (!states.has(flow.startStateId)) return undefined;
  const outgoing = new Map<string, string[]>();
  for (const edge of flow.edges) {
    if (!states.has(edge.from) || !states.has(edge.to)) continue;
    const next = outgoing.get(edge.from);
    if (next) next.push(edge.to);
    else outgoing.set(edge.from, [edge.to]);
  }
  const reachable = new Set([flow.startStateId]);
  const queue = [flow.startStateId];
  for (let index = 0; index < queue.length; index++) {
    for (const next of outgoing.get(queue[index]!) ?? []) {
      if (!reachable.has(next)) {
        reachable.add(next);
        queue.push(next);
      }
    }
  }
  return { states, reachable };
}

/** Compare explicit permitted outcomes and usable transitions in complete normalized flows. */
export function compareJourneyEmptyStateActions(input: {
  readonly previous: JourneyEmptyStateRevision;
  readonly head: JourneyEmptyStateRevision;
}) {
  if (!input || !input.previous || !input.head) throw new Error('invalid normalized input');
  validateRevision(input.previous);
  validateRevision(input.head);
  const previousById = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const headById = new Map(input.head.flows.map((flow) => [flow.id, flow]));
  const findings: JourneyEmptyStateFinding[] = [];
  for (const [flowId, headFlow] of headById) {
    const previousFlow = previousById.get(flowId);
    if (!previousFlow) continue;
    const before = analyze(previousFlow);
    const after = analyze(headFlow);
    if (!before || !after) continue;
    const headEdges = headFlow.edges.filter(
      (edge) => after.states.has(edge.from) && after.states.has(edge.to),
    );
    for (const priorState of previousFlow.states) {
      if (!before.reachable.has(priorState.id) || priorState.permittedOutcomes.length === 0)
        continue;
      const currentState = after.states.get(priorState.id);
      if (!currentState || !after.reachable.has(priorState.id)) continue;
      const priorUsable = previousFlow.edges.some(
        (edge) =>
          edge.from === priorState.id &&
          before.states.has(edge.to) &&
          edge.outcome !== undefined &&
          priorState.permittedOutcomes.includes(edge.outcome) &&
          edge.enabled &&
          edge.guard !== 'false' &&
          edge.guard !== 'unknown',
      );
      if (!priorUsable) continue;
      const headPermittedEdges = headEdges.filter(
        (edge) =>
          edge.from === currentState.id &&
          edge.outcome !== undefined &&
          currentState.permittedOutcomes.includes(edge.outcome),
      );
      const usable = headPermittedEdges.some(
        (edge) => edge.enabled && edge.guard !== 'false' && edge.guard !== 'unknown',
      );
      const uncertain = headPermittedEdges.some((edge) => edge.enabled && edge.guard === 'unknown');
      if (usable || uncertain) continue;
      const lostOutcomes = priorState.permittedOutcomes
        .filter((outcome) =>
          previousFlow.edges.some(
            (edge) =>
              edge.from === priorState.id &&
              before.states.has(edge.to) &&
              edge.outcome === outcome &&
              edge.enabled &&
              edge.guard !== 'false' &&
              edge.guard !== 'unknown',
          ),
        )
        .sort(compare);
      findings.push({
        flowId,
        stateId: currentState.id,
        stateKind: currentState.kind,
        lostOutcomes,
        ...(currentState.source ? { source: { ...currentState.source } } : {}),
        evidenceLevel: 'model_inferred',
      });
    }
  }
  findings.sort((a, b) => compare(a.flowId, b.flowId) || compare(a.stateId, b.stateId));
  return { version: JOURNEY_EMPTY_STATE_ACTIONS_VERSION, findings };
}
