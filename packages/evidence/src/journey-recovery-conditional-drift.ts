/** Detects when an explicit recovery route becomes conditional across revisions. */
export const JOURNEY_RECOVERY_CONDITIONAL_DRIFT_VERSION = '1.0.0';

import type {
  JourneyRecoveryDestination,
  JourneyRecoveryFlow,
  JourneyRecoveryRevision,
  JourneyRecoverySource,
} from './journey-recovery-paths.js';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_EDGES = 20_000;
const MAX_DESTINATIONS = 10_000;

export interface JourneyRecoveryConditionalWitness {
  /** A deterministic shortest route from the error state to its destination. */
  readonly stateIds: readonly string[];
  /** Consecutive state pairs whose edge requires a condition. */
  readonly conditionalTransitions: readonly {
    readonly from: string;
    readonly to: string;
  }[];
}

export interface JourneyRecoveryConditionalDriftFinding {
  readonly flowId: string;
  readonly errorStateId: string;
  readonly destinationKind: JourneyRecoveryDestination['kind'];
  readonly destinationStateId: string;
  readonly witness: JourneyRecoveryConditionalWitness;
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
        destinationsTotal += state.error.destinations.length;
        if (destinationsTotal > MAX_DESTINATIONS) throw new Error('invalid normalized input');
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

function reachable(
  flow: JourneyRecoveryFlow,
  start: string,
  includeConditional: boolean,
): Set<string> {
  const ids = new Set(flow.states.map(({ id }) => id));
  const graph = new Map<string, string[]>();
  for (const edge of flow.edges) {
    if (!ids.has(edge.from) || !ids.has(edge.to) || (edge.conditional && !includeConditional))
      continue;
    const next = graph.get(edge.from);
    if (next) next.push(edge.to);
    else graph.set(edge.from, [edge.to]);
  }
  const visited = new Set([start]);
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    for (const next of graph.get(queue[i]!) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return visited;
}

function witness(
  flow: JourneyRecoveryFlow,
  start: string,
  destination: string,
): JourneyRecoveryConditionalWitness {
  const ids = new Set(flow.states.map(({ id }) => id));
  const graph = new Map<string, JourneyRecoveryFlow['edges'][number][]>();
  for (const edge of flow.edges) {
    if (!ids.has(edge.from) || !ids.has(edge.to)) continue;
    const outgoing = graph.get(edge.from);
    if (outgoing) outgoing.push(edge);
    else graph.set(edge.from, [edge]);
  }
  for (const edges of graph.values())
    edges.sort(
      (a, b) =>
        compare(a.to, b.to) || Number(Boolean(a.conditional)) - Number(Boolean(b.conditional)),
    );
  const queue: { id: string; path: string[]; conditional: { from: string; to: string }[] }[] = [
    { id: start, path: [start], conditional: [] },
  ];
  const visited = new Set([start]);
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i]!;
    if (current.id === destination)
      return { stateIds: current.path, conditionalTransitions: current.conditional };
    for (const edge of graph.get(current.id) ?? []) {
      if (visited.has(edge.to)) continue;
      visited.add(edge.to);
      queue.push({
        id: edge.to,
        path: [...current.path, edge.to],
        conditional: edge.conditional
          ? [...current.conditional, { from: edge.from, to: edge.to }]
          : current.conditional,
      });
    }
  }
  throw new Error('invalid normalized input');
}

/** Compare the unconditional guarantee for matching recovery destinations across complete flows. */
export function compareJourneyRecoveryConditionalDrift(input: {
  readonly previous: JourneyRecoveryRevision;
  readonly head: JourneyRecoveryRevision;
}) {
  if (!input || !input.previous || !input.head) throw new Error('invalid normalized input');
  validate(input.previous);
  validate(input.head);
  const previousFlows = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const headFlows = new Map(input.head.flows.map((flow) => [flow.id, flow]));
  const findings: JourneyRecoveryConditionalDriftFinding[] = [];
  for (const [flowId, head] of headFlows) {
    const previous = previousFlows.get(flowId);
    if (
      !previous ||
      previous.status !== 'complete' ||
      head.status !== 'complete' ||
      !previous.startStateId ||
      !head.startStateId
    )
      continue;
    const previousStates = new Map(previous.states.map((state) => [state.id, state]));
    const headStates = new Map(head.states.map((state) => [state.id, state]));
    const priorReachable = reachable(previous, previous.startStateId, true);
    const headReachable = reachable(head, head.startStateId, true);
    for (const [errorId, priorError] of previousStates) {
      const currentError = headStates.get(errorId);
      if (
        !priorError.error ||
        !currentError?.error ||
        !priorReachable.has(errorId) ||
        !headReachable.has(errorId)
      )
        continue;
      const beforeDefinite = reachable(previous, errorId, false);
      const afterDefinite = reachable(head, errorId, false);
      const afterPossible = reachable(head, errorId, true);
      for (const destination of priorError.error.destinations) {
        const sameDestination = currentError.error.destinations.some(
          (item) => item.kind === destination.kind && item.stateId === destination.stateId,
        );
        if (
          !sameDestination ||
          !beforeDefinite.has(destination.stateId) ||
          afterDefinite.has(destination.stateId) ||
          !afterPossible.has(destination.stateId)
        )
          continue;
        findings.push({
          flowId,
          errorStateId: errorId,
          destinationKind: destination.kind,
          destinationStateId: destination.stateId,
          witness: witness(head, errorId, destination.stateId),
          ...(currentError.source ? { source: { ...currentError.source } } : {}),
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
  return { version: JOURNEY_RECOVERY_CONDITIONAL_DRIFT_VERSION, findings };
}
