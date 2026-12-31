import type {
  JourneyRecoveryFlow,
  JourneyRecoveryRevision,
  JourneyRecoverySource,
} from './journey-recovery-paths.js';

/** Offline comparison of retained recovery destinations' routes to success. */
export const JOURNEY_RECOVERY_SUCCESS_LOSS_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_EDGES = 20_000;
const MAX_DESTINATIONS = 10_000;

export interface JourneyRecoverySuccessLossFinding {
  readonly flowId: string;
  readonly errorStateId: string;
  readonly destinationKind: 'retry' | 'return';
  readonly destinationStateId: string;
  /** A shortest, deterministic unconditional route from the prior destination to success. */
  readonly priorWitness: readonly string[];
  readonly source?: JourneyRecoverySource;
  readonly evidenceLevel: 'model_inferred';
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

function validate(revision: JourneyRecoveryRevision): void {
  if (!revision || !Array.isArray(revision.flows) || revision.flows.length > MAX_FLOWS)
    throw new Error('invalid normalized input');
  const flowIds = new Set<string>();
  let statesTotal = 0;
  let edgesTotal = 0;
  let destinationsTotal = 0;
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
    statesTotal += flow.states.length;
    edgesTotal += flow.edges.length;
    if (statesTotal > MAX_STATES || edgesTotal > MAX_EDGES)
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
      if (state.error !== undefined) {
        if (!state.error || !Array.isArray(state.error.destinations))
          throw new Error('invalid normalized input');
        destinationsTotal += state.error.destinations.length;
        if (destinationsTotal > MAX_DESTINATIONS) throw new Error('invalid normalized input');
        const destinations = new Set<string>();
        for (const destination of state.error.destinations) {
          if (
            !destination ||
            !['retry', 'return'].includes(destination.kind) ||
            !validId(destination.stateId)
          )
            throw new Error('invalid normalized input');
          const key = JSON.stringify([destination.kind, destination.stateId]);
          if (destinations.has(key)) throw new Error('invalid normalized input');
          destinations.add(key);
        }
      }
    }
    if (flow.startStateId !== undefined && !validId(flow.startStateId))
      throw new Error('invalid normalized input');
    for (const edge of flow.edges) {
      if (
        !edge ||
        !validId(edge.from) ||
        !validId(edge.to) ||
        (edge.conditional !== undefined && typeof edge.conditional !== 'boolean')
      )
        throw new Error('invalid normalized input');
    }
  }
}

function reachableErrors(flow: JourneyRecoveryFlow): Set<string> | undefined {
  if (flow.status !== 'complete' || !flow.startStateId) return undefined;
  const ids = new Set(flow.states.map(({ id }) => id));
  if (!ids.has(flow.startStateId)) return undefined;
  const graph = graphFor(flow, true);
  return walk([flow.startStateId], graph.outgoing);
}

function graphFor(flow: JourneyRecoveryFlow, includeConditional: boolean) {
  const states = new Map(flow.states.map((state) => [state.id, state]));
  const outgoing = new Map<string, Set<string>>();
  for (const edge of flow.edges) {
    if (
      !states.has(edge.from) ||
      !states.has(edge.to) ||
      (edge.conditional && !includeConditional) ||
      states.get(edge.from)?.terminal !== undefined
    )
      continue;
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, new Set());
    outgoing.get(edge.from)!.add(edge.to);
  }
  return { states, outgoing };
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

function successWitness(flow: JourneyRecoveryFlow, start: string, includeConditional: boolean) {
  const { states, outgoing } = graphFor(flow, includeConditional);
  if (!states.has(start)) return undefined;
  const queue = [start];
  const predecessor = new Map<string, string>();
  const visited = new Set([start]);
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index]!;
    if (states.get(current)?.terminal === 'success') {
      const route = [current];
      while (route[0] !== start) route.unshift(predecessor.get(route[0]!)!);
      return route;
    }
    for (const next of [...(outgoing.get(current) ?? [])].sort(compare)) {
      if (!visited.has(next)) {
        visited.add(next);
        predecessor.set(next, current);
        queue.push(next);
      }
    }
  }
  return undefined;
}

/** Find retained recovery destinations that lost every definite route to success. */
export function compareJourneyRecoverySuccessLoss(input: {
  readonly previous: JourneyRecoveryRevision;
  readonly head: JourneyRecoveryRevision;
}) {
  if (!input || !input.previous || !input.head) throw new Error('invalid normalized input');
  validate(input.previous);
  validate(input.head);
  const previousById = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const findings: JourneyRecoverySuccessLossFinding[] = [];
  for (const headFlow of input.head.flows) {
    const previousFlow = previousById.get(headFlow.id);
    if (!previousFlow) continue;
    const beforeReachable = reachableErrors(previousFlow);
    const afterReachable = reachableErrors(headFlow);
    if (!beforeReachable || !afterReachable) continue;
    const previousStates = new Map(previousFlow.states.map((state) => [state.id, state]));
    const headStates = new Map(headFlow.states.map((state) => [state.id, state]));
    for (const priorState of previousFlow.states) {
      const currentState = headStates.get(priorState.id);
      if (
        !priorState.error ||
        !currentState?.error ||
        !beforeReachable.has(priorState.id) ||
        !afterReachable.has(priorState.id)
      )
        continue;
      for (const destination of priorState.error.destinations) {
        const retained = currentState.error.destinations.some(
          (current) => current.kind === destination.kind && current.stateId === destination.stateId,
        );
        if (!retained) continue;
        const priorWitness = successWitness(previousFlow, destination.stateId, false);
        if (!priorWitness || successWitness(headFlow, destination.stateId, false)) continue;
        if (successWitness(headFlow, destination.stateId, true)) continue;
        // A destination must exist in both complete inventories to support a regression claim.
        if (!previousStates.has(destination.stateId) || !headStates.has(destination.stateId))
          continue;
        findings.push({
          flowId: headFlow.id,
          errorStateId: priorState.id,
          destinationKind: destination.kind,
          destinationStateId: destination.stateId,
          priorWitness,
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
  return { version: JOURNEY_RECOVERY_SUCCESS_LOSS_VERSION, findings };
}
