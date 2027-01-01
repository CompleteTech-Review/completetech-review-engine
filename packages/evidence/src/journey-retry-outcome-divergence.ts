/** Offline comparison of terminal outcomes before and after bounded journey retries. */
export const JOURNEY_RETRY_OUTCOME_DIVERGENCE_VERSION = '1.0.0';

import type { JourneyFlowGraph } from './journey-transition-loss.js';

export interface JourneyRetryFlow {
  readonly id: string;
  readonly flowId: string;
  readonly startState: string;
  readonly action: string;
  readonly retryAction: string;
  /** Number of additional retryAction attempts after the original action. */
  readonly maxRetries: number;
  readonly continuationActions: readonly string[];
  readonly terminalStateIds: readonly string[];
}

export interface JourneyRetryOutcomeDivergenceInput {
  readonly graph: JourneyFlowGraph;
  readonly flows: readonly JourneyRetryFlow[];
}

export interface JourneyRetryOutcomeDivergenceFinding {
  readonly flowId: string;
  readonly scenarioId: string;
  readonly outcomeStateId: string;
  /** State path starts at startState and follows the witness actions. */
  readonly witness: {
    readonly actions: readonly string[];
    readonly states: readonly string[];
  };
  readonly evidenceLevel: 'model_inferred';
}

const MAX_EDGES = 5_000;
const MAX_FLOWS = 250;
const MAX_ACTIONS = 64;
const MAX_RETRIES = 32;
const MAX_TERMINALS = 64;
const MAX_TOTAL_STEPS = 100_000;
const MAX_LABEL_LENGTH = 128;

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
function label(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_LABEL_LENGTH ||
    value.trim() !== value ||
    [...value].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)
  )
    throw new Error('invalid journey retry input');
  return value;
}

interface Path {
  state: string;
  actions: string[];
  states: string[];
}
function transitionsFor(
  graph: JourneyFlowGraph,
  flowId: string,
): Map<string, Map<string, string[]>> {
  const result = new Map<string, Map<string, Set<string>>>();
  for (const item of graph.edges) {
    if (item.flowId !== flowId) continue;
    let byAction = result.get(item.sourceState);
    if (!byAction) {
      byAction = new Map();
      result.set(item.sourceState, byAction);
    }
    let destinations = byAction.get(item.action);
    if (!destinations) {
      destinations = new Set();
      byAction.set(item.action, destinations);
    }
    destinations.add(item.destinationState);
  }
  return new Map(
    [...result].map(([state, actions]) => [
      state,
      new Map([...actions].map(([action, states]) => [action, [...states].sort(compare)])),
    ]),
  );
}

function normalize(input: JourneyRetryOutcomeDivergenceInput) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !input.graph ||
    typeof input.graph.complete !== 'boolean' ||
    !Array.isArray(input.graph.edges) ||
    !Array.isArray(input.flows) ||
    input.flows.length > MAX_FLOWS ||
    input.graph.edges.length > MAX_EDGES
  )
    throw new Error('invalid journey retry input');
  const seenIds = new Set<string>();
  const flows = input.flows
    .map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item))
        throw new Error('invalid journey retry input');
      const id = label(item.id);
      if (seenIds.has(id)) throw new Error('invalid journey retry input');
      seenIds.add(id);
      const flowId = label(item.flowId);
      const startState = label(item.startState);
      const action = label(item.action);
      const retryAction = label(item.retryAction);
      if (
        !Number.isInteger(item.maxRetries) ||
        item.maxRetries < 1 ||
        item.maxRetries > MAX_RETRIES ||
        !Array.isArray(item.continuationActions) ||
        item.continuationActions.length > MAX_ACTIONS ||
        !Array.isArray(item.terminalStateIds) ||
        item.terminalStateIds.length === 0 ||
        item.terminalStateIds.length > MAX_TERMINALS
      )
        throw new Error('invalid journey retry input');
      const terminalStateIds: string[] = item.terminalStateIds.map((terminal: unknown) =>
        label(terminal),
      );
      return {
        id,
        flowId,
        startState,
        action,
        retryAction,
        maxRetries: item.maxRetries,
        continuationActions: item.continuationActions.map(label),
        terminalStateIds: [...new Set<string>(terminalStateIds)].sort(compare),
      };
    })
    .sort((a, b) => compare(a.id, b.id));
  for (const edge of input.graph.edges) {
    if (!edge || typeof edge !== 'object' || Array.isArray(edge))
      throw new Error('invalid journey retry input');
    label(edge.flowId);
    label(edge.sourceState);
    label(edge.action);
    label(edge.destinationState);
  }
  return flows;
}

function walkActions(
  start: string,
  actions: readonly string[],
  graph: Map<string, Map<string, string[]>>,
  budget: { steps: number },
): Path[] {
  let paths: Path[] = [{ state: start, actions: [], states: [start] }];
  for (const action of actions) {
    const next: Path[] = [];
    for (const path of paths)
      for (const destination of graph.get(path.state)?.get(action) ?? []) {
        if (++budget.steps > MAX_TOTAL_STEPS)
          throw new Error('journey retry traversal budget exceeded');
        next.push({
          state: destination,
          actions: [...path.actions, action],
          states: [...path.states, destination],
        });
      }
    paths = next;
    if (paths.length === 0) break;
  }
  return paths;
}

/** Reports only terminal outcomes newly reachable when retry actions are inserted. */
export function compareJourneyRetryOutcomeDivergence(input: JourneyRetryOutcomeDivergenceInput) {
  const flows = normalize(input);
  if (!input.graph.complete)
    return {
      version: JOURNEY_RETRY_OUTCOME_DIVERGENCE_VERSION,
      status: 'inconclusive' as const,
      findings: [],
    };
  const budget = { steps: 0 };
  const findings: JourneyRetryOutcomeDivergenceFinding[] = [];
  for (const flow of flows) {
    const graph = transitionsFor(input.graph, flow.flowId);
    const terminals = new Set(flow.terminalStateIds);
    const baseline = walkActions(
      flow.startState,
      [flow.action, ...flow.continuationActions],
      graph,
      budget,
    );
    const baselineOutcomes = new Set(
      baseline.map((path) => path.state).filter((state) => terminals.has(state)),
    );
    const best = new Map<string, Path>();
    let retryPaths = walkActions(flow.startState, [flow.action], graph, budget);
    for (let retries = 1; retries <= flow.maxRetries && retryPaths.length; retries++) {
      retryPaths = walkActionsFromPaths(retryPaths, [flow.retryAction], graph, budget);
      const completed = retryPaths.flatMap((path) =>
        walkActionsFromPaths([path], flow.continuationActions, graph, budget),
      );
      for (const path of completed) {
        if (!terminals.has(path.state) || baselineOutcomes.has(path.state)) continue;
        const previous = best.get(path.state);
        if (
          !previous ||
          path.actions.length < previous.actions.length ||
          (path.actions.length === previous.actions.length &&
            JSON.stringify(path.states) < JSON.stringify(previous.states))
        )
          best.set(path.state, path);
      }
    }
    for (const [outcomeStateId, path] of [...best].sort(([a], [b]) => compare(a, b)))
      findings.push({
        flowId: flow.flowId,
        scenarioId: flow.id,
        outcomeStateId,
        witness: { actions: path.actions, states: path.states },
        evidenceLevel: 'model_inferred',
      });
  }
  return {
    version: JOURNEY_RETRY_OUTCOME_DIVERGENCE_VERSION,
    status: 'complete' as const,
    findings,
  };
}

function walkActionsFromPaths(
  paths: readonly Path[],
  actions: readonly string[],
  graph: Map<string, Map<string, string[]>>,
  budget: { steps: number },
): Path[] {
  let current = [...paths];
  for (const action of actions) {
    const next: Path[] = [];
    for (const path of current)
      for (const destination of graph.get(path.state)?.get(action) ?? []) {
        if (++budget.steps > MAX_TOTAL_STEPS)
          throw new Error('journey retry traversal budget exceeded');
        next.push({
          state: destination,
          actions: [...path.actions, action],
          states: [...path.states, destination],
        });
      }
    current = next;
    if (current.length === 0) break;
  }
  return current;
}
