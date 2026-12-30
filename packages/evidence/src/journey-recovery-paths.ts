/** Offline comparison of caller-normalized recovery routes from UI error states. */
export const JOURNEY_RECOVERY_PATHS_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_EDGES = 20_000;
const MAX_DESTINATIONS = 10_000;

export interface JourneyRecoverySource {
  readonly path: string;
  readonly line: number;
}

export interface JourneyRecoveryDestination {
  readonly kind: 'retry' | 'return';
  readonly stateId: string;
}

export interface JourneyRecoveryError {
  readonly destinations: readonly JourneyRecoveryDestination[];
}

export interface JourneyRecoveryState {
  readonly id: string;
  readonly terminal?: 'success' | 'excluded';
  readonly source?: JourneyRecoverySource;
  readonly error?: JourneyRecoveryError;
}

export interface JourneyRecoveryEdge {
  readonly from: string;
  readonly to: string;
  /** Conditional edges establish possible, but not definite, reachability. */
  readonly conditional?: boolean;
}

export interface JourneyRecoveryFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly startStateId?: string;
  readonly states: readonly JourneyRecoveryState[];
  readonly edges: readonly JourneyRecoveryEdge[];
}

export interface JourneyRecoveryRevision {
  readonly flows: readonly JourneyRecoveryFlow[];
}

export interface JourneyRecoveryFinding {
  readonly flowId: string;
  readonly errorStateId: string;
  readonly destinationKind: JourneyRecoveryDestination['kind'];
  readonly destinationStateId: string;
  readonly priorReachability: 'definite' | 'possible';
  readonly source?: JourneyRecoverySource;
  readonly evidenceLevel: 'model_inferred';
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

function validSource(value: unknown): value is JourneyRecoverySource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as JourneyRecoverySource;
  return (
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function validateRevision(revision: JourneyRecoveryRevision): void {
  if (!revision || !Array.isArray(revision.flows) || revision.flows.length > MAX_FLOWS)
    throw new Error('invalid normalized input');
  const flowIds = new Set<string>();
  let totalStates = 0;
  let totalEdges = 0;
  let totalDestinations = 0;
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
          state.terminal !== 'excluded') ||
        (state.source !== undefined && !validSource(state.source))
      )
        throw new Error('invalid normalized input');
      stateIds.add(state.id);
      if (state.error !== undefined) {
        if (
          !state.error ||
          typeof state.error !== 'object' ||
          Array.isArray(state.error) ||
          !Array.isArray(state.error.destinations)
        )
          throw new Error('invalid normalized input');
        totalDestinations += state.error.destinations.length;
        if (totalDestinations > MAX_DESTINATIONS) throw new Error('invalid normalized input');
        const keys = new Set<string>();
        for (const destination of state.error.destinations) {
          if (
            !destination ||
            typeof destination !== 'object' ||
            Array.isArray(destination) ||
            !['retry', 'return'].includes(destination.kind) ||
            !validId(destination.stateId)
          )
            throw new Error('invalid normalized input');
          const key = JSON.stringify([destination.kind, destination.stateId]);
          if (keys.has(key)) throw new Error('invalid normalized input');
          keys.add(key);
        }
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
        (edge.conditional !== undefined && typeof edge.conditional !== 'boolean')
      )
        throw new Error('invalid normalized input');
    }
  }
}

function analyze(flow: JourneyRecoveryFlow) {
  if (flow.status !== 'complete' || !flow.startStateId) return undefined;
  const states = new Map(flow.states.map((state) => [state.id, state]));
  if (!states.has(flow.startStateId)) return undefined;
  const definite = new Map<string, string[]>();
  const possible = new Map<string, string[]>();
  for (const edge of flow.edges) {
    if (!states.has(edge.from) || !states.has(edge.to)) continue;
    const graph = edge.conditional ? possible : definite;
    const next = graph.get(edge.from);
    if (next) next.push(edge.to);
    else graph.set(edge.from, [edge.to]);
  }
  const walk = (start: string, includeConditional: boolean) => {
    const visited = new Set([start]);
    const queue = [start];
    for (let index = 0; index < queue.length; index++) {
      const current = queue[index]!;
      for (const next of [
        ...(definite.get(current) ?? []),
        ...(includeConditional ? (possible.get(current) ?? []) : []),
      ]) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    return visited;
  };
  const reachableErrors = walk(flow.startStateId, true);
  return { states, reachableErrors };
}

/** Compare explicit retry and return destinations in complete normalized flow snapshots. */
export function compareJourneyRecoveryPaths(input: {
  readonly previous: JourneyRecoveryRevision;
  readonly head: JourneyRecoveryRevision;
}) {
  if (!input || !input.previous || !input.head) throw new Error('invalid normalized input');
  validateRevision(input.previous);
  validateRevision(input.head);
  const previousById = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const headById = new Map(input.head.flows.map((flow) => [flow.id, flow]));
  const findings: JourneyRecoveryFinding[] = [];
  for (const [flowId, headFlow] of headById) {
    const previousFlow = previousById.get(flowId);
    if (!previousFlow) continue;
    const before = analyze(previousFlow);
    const after = analyze(headFlow);
    if (!before || !after) continue;
    for (const priorState of previousFlow.states) {
      if (!priorState.error || !before.reachableErrors.has(priorState.id)) continue;
      const currentState = after.states.get(priorState.id);
      if (!currentState?.error || !after.reachableErrors.has(priorState.id)) continue;
      const definiteBefore = walkDestination(previousFlow, priorState.id, false);
      const possibleBefore = walkDestination(previousFlow, priorState.id, true);
      const possibleAfter = walkDestination(headFlow, priorState.id, true);
      for (const destination of priorState.error.destinations) {
        const stillDeclared = currentState.error.destinations.some(
          (current) => current.kind === destination.kind && current.stateId === destination.stateId,
        );
        if (
          !possibleBefore.has(destination.stateId) ||
          (stillDeclared && possibleAfter.has(destination.stateId))
        )
          continue;
        findings.push({
          flowId,
          errorStateId: priorState.id,
          destinationKind: destination.kind,
          destinationStateId: destination.stateId,
          priorReachability: definiteBefore.has(destination.stateId) ? 'definite' : 'possible',
          ...(currentState.source ? { source: { ...currentState.source } } : {}),
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  findings.sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.errorStateId, b.errorStateId) ||
      compare(a.destinationKind, b.destinationKind) ||
      compare(a.destinationStateId, b.destinationStateId),
  );
  return { version: JOURNEY_RECOVERY_PATHS_VERSION, findings };
}

function walkDestination(flow: JourneyRecoveryFlow, start: string, includeConditional: boolean) {
  const stateIds = new Set(flow.states.map((state) => state.id));
  const graph = new Map<string, string[]>();
  for (const edge of flow.edges) {
    if (
      !stateIds.has(edge.from) ||
      !stateIds.has(edge.to) ||
      (edge.conditional && !includeConditional)
    )
      continue;
    const next = graph.get(edge.from);
    if (next) next.push(edge.to);
    else graph.set(edge.from, [edge.to]);
  }
  const visited = new Set([start]);
  const queue = [start];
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
