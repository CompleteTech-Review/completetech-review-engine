/** Offline comparison of deterministic Back navigation chains for newly cyclic loops. */
export const JOURNEY_BACK_NAVIGATION_LOOPS_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_TRANSITIONS = 20_000;
const ID_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && ID_PATTERN.test(value);

export type JourneyBackNavigationAction = 'back' | 'other';
export type JourneyBackNavigationDestinationResolution =
  'deterministic' | 'conditional' | 'history_dependent';

export interface JourneyBackNavigationState {
  readonly id: string;
}

export interface JourneyBackNavigationTransition {
  readonly from: string;
  readonly to?: string;
  readonly action: JourneyBackNavigationAction;
  /** Caller-declared destination certainty; omitted defaults to 'deterministic'. */
  readonly resolution?: JourneyBackNavigationDestinationResolution;
  /** True when the supplied inventory resolves a conditional or history-dependent destination. */
  readonly resolved?: boolean;
}

export interface JourneyBackNavigationFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly entryStateId?: string;
  readonly states: readonly JourneyBackNavigationState[];
  readonly transitions: readonly JourneyBackNavigationTransition[];
}

export interface JourneyBackNavigationRevision {
  readonly flows: readonly JourneyBackNavigationFlow[];
}

export interface JourneyBackNavigationLoopFinding {
  readonly flowId: string;
  readonly startStateId: string;
  readonly cycleStateIds: readonly string[];
  readonly cycleWitness: readonly string[];
  readonly pathToCycle: readonly string[];
  readonly baseTerminalStateId: string;
  readonly evidenceLevel: 'model_inferred';
}

export type JourneyBackNavigationDiagnosticCode =
  | 'unmatched_flow'
  | 'incomplete_flow'
  | 'missing_entry_state'
  | 'unresolved_back_destination'
  | 'ambiguous_back_destination';

export interface JourneyBackNavigationDiagnostic {
  readonly flowId: string;
  readonly code: JourneyBackNavigationDiagnosticCode;
  readonly stateId?: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface JourneyBackNavigationResult {
  readonly version: typeof JOURNEY_BACK_NAVIGATION_LOOPS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly JourneyBackNavigationLoopFinding[];
  readonly diagnostics: readonly JourneyBackNavigationDiagnostic[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function validateRevision(revision: JourneyBackNavigationRevision): void {
  if (!isRecord(revision) || !Array.isArray(revision.flows) || revision.flows.length > MAX_FLOWS)
    throw new Error('invalid normalized input');

  const flowIds = new Set<string>();
  let stateCount = 0;
  let transitionCount = 0;

  for (const flow of revision.flows) {
    if (
      !isRecord(flow) ||
      !validId(flow.id) ||
      flowIds.has(flow.id) ||
      !['complete', 'incomplete', 'ambiguous'].includes(flow.status as string) ||
      !Array.isArray(flow.states) ||
      !Array.isArray(flow.transitions)
    )
      throw new Error('invalid normalized input');

    flowIds.add(flow.id);
    stateCount += flow.states.length;
    transitionCount += flow.transitions.length;
    if (stateCount > MAX_STATES || transitionCount > MAX_TRANSITIONS)
      throw new Error('invalid normalized input');

    const stateIds = new Set<string>();
    for (const state of flow.states) {
      if (!isRecord(state) || !validId(state.id) || stateIds.has(state.id))
        throw new Error('invalid normalized input');
      stateIds.add(state.id);
    }

    if (flow.entryStateId !== undefined && !validId(flow.entryStateId))
      throw new Error('invalid normalized input');

    for (const transition of flow.transitions) {
      if (!isRecord(transition) || !validId(transition.from))
        throw new Error('invalid normalized input');

      if (transition.action !== 'back' && transition.action !== 'other')
        throw new Error('invalid normalized input');

      const resolution = transition.resolution ?? 'deterministic';
      if (
        resolution !== 'deterministic' &&
        resolution !== 'conditional' &&
        resolution !== 'history_dependent'
      )
        throw new Error('invalid normalized input');

      if (transition.resolved !== undefined && typeof transition.resolved !== 'boolean')
        throw new Error('invalid normalized input');

      if (transition.to !== undefined && !validId(transition.to))
        throw new Error('invalid normalized input');

      if (resolution === 'deterministic' && transition.to === undefined)
        throw new Error('invalid normalized input');

      if (transition.resolved === true && transition.to === undefined)
        throw new Error('invalid normalized input');
    }
  }
}

interface FlowGraph {
  readonly states: ReadonlySet<string>;
  readonly ordinaryOutgoing: ReadonlyMap<string, readonly string[]>;
  readonly backTargets: ReadonlyMap<string, readonly string[]>;
  readonly unresolvedBackStates: ReadonlySet<string>;
}

function buildGraph(flow: JourneyBackNavigationFlow): FlowGraph {
  const states = new Set(flow.states.map((state) => state.id));
  const ordinarySets = new Map<string, Set<string>>();
  const backSets = new Map<string, Set<string>>();
  const unresolvedBackStates = new Set<string>();

  for (const transition of flow.transitions) {
    if (!states.has(transition.from)) continue;

    if (transition.action === 'other') {
      if (transition.to === undefined || !states.has(transition.to)) continue;
      let list = ordinarySets.get(transition.from);
      if (!list) {
        list = new Set<string>();
        ordinarySets.set(transition.from, list);
      }
      list.add(transition.to);
      continue;
    }

    const resolution = transition.resolution ?? 'deterministic';
    const isResolved = resolution === 'deterministic' || transition.resolved === true;
    if (!isResolved || transition.to === undefined) {
      unresolvedBackStates.add(transition.from);
      continue;
    }

    if (!states.has(transition.to)) continue;
    let targets = backSets.get(transition.from);
    if (!targets) {
      targets = new Set<string>();
      backSets.set(transition.from, targets);
    }
    targets.add(transition.to);
  }

  const ordinaryOutgoing = new Map<string, readonly string[]>();
  for (const [from, targets] of ordinarySets) {
    ordinaryOutgoing.set(from, [...targets].sort(compare));
  }

  const backTargets = new Map<string, readonly string[]>();
  for (const [from, targets] of backSets) {
    backTargets.set(from, [...targets].sort(compare));
  }

  return { states, ordinaryOutgoing, backTargets, unresolvedBackStates };
}

function reachableViaOrdinary(entryStateId: string, graph: FlowGraph): string[] {
  const visited = new Set<string>([entryStateId]);
  const queue = [entryStateId];
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index]!;
    for (const next of graph.ordinaryOutgoing.get(current) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return [...visited].sort(compare);
}

type TraceResult =
  | { readonly kind: 'terminates'; readonly terminalStateId: string }
  | {
      readonly kind: 'cycle';
      readonly cycleStateIds: readonly string[];
      readonly cycleWitness: readonly string[];
      readonly pathToCycle: readonly string[];
    }
  | {
      readonly kind: 'inconclusive';
      readonly code: 'unresolved_back_destination' | 'ambiguous_back_destination';
      readonly stateId: string;
    };

function traceBackChain(graph: FlowGraph, startStateId: string): TraceResult {
  const indexByState = new Map<string, number>();
  const path: string[] = [];
  let current = startStateId;

  while (true) {
    const existingIndex = indexByState.get(current);
    if (existingIndex !== undefined) {
      const cycleSlice = path.slice(existingIndex);
      return {
        kind: 'cycle',
        cycleStateIds: [...new Set(cycleSlice)].sort(compare),
        cycleWitness: [...cycleSlice, current],
        pathToCycle: path.slice(0, existingIndex + 1),
      };
    }

    if (graph.unresolvedBackStates.has(current)) {
      return { kind: 'inconclusive', code: 'unresolved_back_destination', stateId: current };
    }

    const targets = graph.backTargets.get(current) ?? [];
    if (targets.length === 0) {
      return { kind: 'terminates', terminalStateId: current };
    }
    if (targets.length > 1) {
      return { kind: 'inconclusive', code: 'ambiguous_back_destination', stateId: current };
    }

    indexByState.set(current, path.length);
    path.push(current);
    current = targets[0]!;
  }
}

/**
 * Compare complete base and head journey graphs for newly cyclic deterministic Back chains.
 * Starts from states reachable from the flow entry via ordinary transitions and traces only
 * explicitly identified Back actions without predicting browser history.
 */
export function compareJourneyBackNavigationLoops(input: {
  readonly base: JourneyBackNavigationRevision;
  readonly head: JourneyBackNavigationRevision;
}): JourneyBackNavigationResult {
  if (!isRecord(input) || !input.base || !input.head) throw new Error('invalid normalized input');
  validateRevision(input.base);
  validateRevision(input.head);

  const baseById = new Map(input.base.flows.map((flow) => [flow.id, flow]));
  const findings: JourneyBackNavigationLoopFinding[] = [];
  const diagnosticMap = new Map<string, JourneyBackNavigationDiagnostic>();

  const addDiagnostic = (
    flowId: string,
    code: JourneyBackNavigationDiagnosticCode,
    stateId?: string,
  ) => {
    const key = JSON.stringify([flowId, code, stateId ?? '']);
    if (!diagnosticMap.has(key)) {
      diagnosticMap.set(key, {
        flowId,
        code,
        ...(stateId !== undefined ? { stateId } : {}),
        evidenceLevel: 'model_inferred',
      });
    }
  };

  for (const headFlow of [...input.head.flows].sort((a, b) => compare(a.id, b.id))) {
    const baseFlow = baseById.get(headFlow.id);
    if (!baseFlow) {
      addDiagnostic(headFlow.id, 'unmatched_flow');
      continue;
    }

    if (baseFlow.status !== 'complete' || headFlow.status !== 'complete') {
      addDiagnostic(headFlow.id, 'incomplete_flow');
      continue;
    }

    const baseGraph = buildGraph(baseFlow);
    const headGraph = buildGraph(headFlow);

    if (
      !baseFlow.entryStateId ||
      !headFlow.entryStateId ||
      !baseGraph.states.has(baseFlow.entryStateId) ||
      !headGraph.states.has(headFlow.entryStateId)
    ) {
      addDiagnostic(headFlow.id, 'missing_entry_state');
      continue;
    }

    const baseReachable = new Set(reachableViaOrdinary(baseFlow.entryStateId, baseGraph));
    const headReachable = reachableViaOrdinary(headFlow.entryStateId, headGraph);

    for (const startStateId of headReachable) {
      const headTrace = traceBackChain(headGraph, startStateId);
      if (headTrace.kind === 'inconclusive') {
        addDiagnostic(headFlow.id, headTrace.code, headTrace.stateId);
        continue;
      }

      if (headTrace.kind !== 'cycle' || !baseReachable.has(startStateId)) continue;

      const baseTrace = traceBackChain(baseGraph, startStateId);
      if (baseTrace.kind === 'inconclusive') {
        addDiagnostic(headFlow.id, baseTrace.code, baseTrace.stateId);
        continue;
      }

      if (baseTrace.kind === 'terminates') {
        findings.push({
          flowId: headFlow.id,
          startStateId,
          cycleStateIds: headTrace.cycleStateIds,
          cycleWitness: headTrace.cycleWitness,
          pathToCycle: headTrace.pathToCycle,
          baseTerminalStateId: baseTrace.terminalStateId,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  findings.sort((a, b) => compare(a.flowId, b.flowId) || compare(a.startStateId, b.startStateId));
  const diagnostics = [...diagnosticMap.values()].sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.code, b.code) ||
      compare(a.stateId ?? '', b.stateId ?? ''),
  );

  return {
    version: JOURNEY_BACK_NAVIGATION_LOOPS_VERSION,
    status: diagnostics.length > 0 ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}
