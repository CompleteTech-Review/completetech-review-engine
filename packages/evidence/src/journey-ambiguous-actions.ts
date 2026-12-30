/** Offline comparison of caller-normalized JourneyWise action transitions. */
export const JOURNEY_AMBIGUOUS_ACTIONS_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_TRANSITIONS = 20_000;

export interface JourneyActionSource {
  readonly path: string;
  readonly line: number;
  readonly column: number;
}

export interface JourneyActionState {
  readonly id: string;
  readonly source: JourneyActionSource;
}

export interface JourneyActionTransition {
  readonly from: string;
  readonly to: string;
  readonly actionId: string;
  /** Caller supplied indication that this transition does not depend on a guard. */
  readonly unconditional: boolean;
}

export interface JourneyActionFlow {
  readonly id: string;
  readonly complete: boolean;
  readonly states: readonly JourneyActionState[];
  readonly transitions: readonly JourneyActionTransition[];
}

export interface JourneyActionRevision {
  readonly flows: readonly JourneyActionFlow[];
}

export interface JourneyAmbiguousActionFinding {
  readonly code: 'action-became-ambiguous';
  readonly flowId: string;
  readonly sourceStateId: string;
  readonly actionId: string;
  readonly destinationStateIds: readonly string[];
  readonly source: JourneyActionSource;
  readonly destinationSources: readonly {
    readonly stateId: string;
    readonly source: JourneyActionSource;
  }[];
  readonly evidenceLevel: 'model_inferred';
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
const validSource = (value: unknown): value is JourneyActionSource => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as JourneyActionSource;
  return (
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0 &&
    Number.isSafeInteger(source.column) &&
    source.column > 0
  );
};
const key = (...parts: string[]) => JSON.stringify(parts);

function readRevision(revision: JourneyActionRevision) {
  if (
    !revision ||
    typeof revision !== 'object' ||
    !Array.isArray(revision.flows) ||
    revision.flows.length > MAX_FLOWS
  )
    throw new Error('invalid normalized input');
  const flows = new Map<string, JourneyActionFlow>();
  let totalStates = 0;
  let totalTransitions = 0;
  let unresolved = false;
  for (const flow of revision.flows) {
    if (
      !flow ||
      typeof flow !== 'object' ||
      Array.isArray(flow) ||
      !validId(flow.id) ||
      flows.has(flow.id) ||
      typeof flow.complete !== 'boolean' ||
      !Array.isArray(flow.states) ||
      !Array.isArray(flow.transitions)
    )
      throw new Error('invalid normalized input');
    totalStates += flow.states.length;
    totalTransitions += flow.transitions.length;
    if (totalStates > MAX_STATES || totalTransitions > MAX_TRANSITIONS)
      throw new Error('invalid normalized input');
    const states = new Map<string, JourneyActionState>();
    for (const state of flow.states) {
      if (
        !state ||
        typeof state !== 'object' ||
        Array.isArray(state) ||
        !validId(state.id) ||
        !validSource(state.source) ||
        states.has(state.id)
      )
        throw new Error('invalid normalized input');
      states.set(state.id, { id: state.id, source: { ...state.source } });
    }
    const transitions: JourneyActionTransition[] = [];
    for (const transition of flow.transitions) {
      if (
        !transition ||
        typeof transition !== 'object' ||
        Array.isArray(transition) ||
        !validId(transition.from) ||
        !validId(transition.to) ||
        !validId(transition.actionId) ||
        typeof transition.unconditional !== 'boolean'
      )
        throw new Error('invalid normalized input');
      if (!states.has(transition.from) || !states.has(transition.to)) unresolved = true;
      transitions.push({ ...transition });
    }
    flows.set(flow.id, { ...flow, states: [...states.values()], transitions });
  }
  return { flows, unresolved };
}

/** Reports newly ambiguous unconditional actions in complete normalized flows. */
export function compareJourneyAmbiguousActions(input: {
  readonly previous: JourneyActionRevision;
  readonly head: JourneyActionRevision;
}) {
  if (!input || typeof input !== 'object') throw new Error('invalid normalized input');
  const previous = readRevision(input.previous);
  const head = readRevision(input.head);
  const inconclusive =
    !input.previous.flows.every((flow) => flow.complete) ||
    !input.head.flows.every((flow) => flow.complete) ||
    previous.unresolved ||
    head.unresolved;
  if (inconclusive) {
    return {
      version: JOURNEY_AMBIGUOUS_ACTIONS_VERSION,
      status: 'inconclusive' as const,
      evidenceLevel: 'model_inferred' as const,
      findings: [] as const,
      diagnostics: [{ code: 'inconclusive' as const }],
    };
  }

  const findings: JourneyAmbiguousActionFinding[] = [];
  for (const [flowId, after] of head.flows) {
    const before = previous.flows.get(flowId);
    if (!before) continue;
    const destinationsByAction = (flow: JourneyActionFlow) => {
      const map = new Map<string, Set<string>>();
      for (const edge of flow.transitions) {
        if (!edge.unconditional) continue;
        const action = key(edge.from, edge.actionId);
        const destinations = map.get(action) ?? new Set<string>();
        destinations.add(edge.to);
        map.set(action, destinations);
      }
      return map;
    };
    const prior = destinationsByAction(before);
    const current = destinationsByAction(after);
    const afterStates = new Map(after.states.map((state) => [state.id, state]));
    for (const [actionKey, destinations] of current) {
      if (destinations.size < 2 || (prior.get(actionKey)?.size ?? 0) !== 1) continue;
      const [sourceStateId, actionId] = JSON.parse(actionKey) as [string, string];
      const source = afterStates.get(sourceStateId);
      if (!source) continue;
      const destinationStateIds = [...destinations].sort(compare);
      findings.push({
        code: 'action-became-ambiguous',
        flowId,
        sourceStateId,
        actionId,
        destinationStateIds,
        source: { ...source.source },
        destinationSources: destinationStateIds.map((stateId) => ({
          stateId,
          source: { ...afterStates.get(stateId)!.source },
        })),
        evidenceLevel: 'model_inferred',
      });
    }
  }
  findings.sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.sourceStateId, b.sourceStateId) ||
      compare(a.actionId, b.actionId),
  );
  return {
    version: JOURNEY_AMBIGUOUS_ACTIONS_VERSION,
    status: 'complete' as const,
    evidenceLevel: 'model_inferred' as const,
    findings,
    diagnostics: [] as const,
  };
}
