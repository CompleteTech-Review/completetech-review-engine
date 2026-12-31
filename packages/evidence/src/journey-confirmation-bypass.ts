/** Offline comparison of caller-normalized journeys for newly reachable checkpoint bypasses. */
export const JOURNEY_CONFIRMATION_BYPASS_VERSION = '1.0.0';

export interface JourneyConfirmationTransition {
  readonly flowId: string;
  readonly sourceState: string;
  readonly action: string;
  readonly destinationState: string;
}
export interface JourneyConfirmationStateRef {
  readonly flowId: string;
  readonly state: string;
}
export interface JourneyConfirmationGraph {
  readonly complete: boolean;
  readonly starts: readonly JourneyConfirmationStateRef[];
  readonly successStates: readonly JourneyConfirmationStateRef[];
  /** Explicitly listed terminal states that are not successful outcomes. */
  readonly cancellationStates?: readonly JourneyConfirmationStateRef[];
  readonly edges: readonly JourneyConfirmationTransition[];
}
export interface JourneyConfirmationBypassInput {
  readonly prerequisiteAction: string;
  readonly dependentAction: string;
  readonly before: JourneyConfirmationGraph;
  readonly after: JourneyConfirmationGraph;
}
export type JourneyConfirmationBypassDiagnostic =
  | {
      readonly code: 'confirmation-order-bypass' | 'prerequisite-skipped';
      readonly flowId: string;
      readonly witness: readonly JourneyConfirmationTransition[];
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };
export interface JourneyConfirmationBypassResult {
  readonly validatorVersion: typeof JOURNEY_CONFIRMATION_BYPASS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyConfirmationBypassDiagnostic[];
}

const MAX_EDGES = 5_000;
const MAX_REFS = 2_000;
const MAX_LABEL_LENGTH = 128;
const MAX_WALK_STATES = 100_000;
type IssueCode = 'confirmation-order-bypass' | 'prerequisite-skipped';
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
function label(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_LABEL_LENGTH ||
    value.trim() !== value ||
    [...value].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)
  )
    throw new Error('invalid journey confirmation input');
  return value;
}
const nodeKey = (flowId: string, state: string) => JSON.stringify([flowId, state]);
function readRefs(value: unknown): JourneyConfirmationStateRef[] {
  if (!Array.isArray(value) || value.length > MAX_REFS)
    throw new Error('invalid or oversized input');
  const seen = new Set<string>();
  const refs = value.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new Error('invalid journey confirmation state');
    const ref = { flowId: label(item.flowId), state: label(item.state) };
    const key = nodeKey(ref.flowId, ref.state);
    if (seen.has(key)) throw new Error('duplicate journey confirmation state');
    seen.add(key);
    return ref;
  });
  return refs.sort((a, b) => compare(a.flowId, b.flowId) || compare(a.state, b.state));
}
function readGraph(value: JourneyConfirmationGraph) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.edges)
  )
    throw new Error('invalid journey confirmation graph');
  if (value.edges.length > MAX_EDGES) throw new Error('invalid or oversized input');
  const starts = readRefs(value.starts);
  const successes = readRefs(value.successStates);
  const cancellations = readRefs(value.cancellationStates ?? []);
  const edges: JourneyConfirmationTransition[] = [];
  const unique = new Set<string>();
  for (const item of value.edges) {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new Error('invalid journey confirmation transition');
    const edge = {
      flowId: label(item.flowId),
      sourceState: label(item.sourceState),
      action: label(item.action),
      destinationState: label(item.destinationState),
    };
    const identity = JSON.stringify([
      edge.flowId,
      edge.sourceState,
      edge.action,
      edge.destinationState,
    ]);
    if (!unique.has(identity)) {
      unique.add(identity);
      edges.push(edge);
    }
  }
  edges.sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.sourceState, b.sourceState) ||
      compare(a.action, b.action) ||
      compare(a.destinationState, b.destinationState),
  );
  const known = new Set(
    [...starts, ...successes, ...cancellations].map((ref) => nodeKey(ref.flowId, ref.state)),
  );
  for (const edge of edges) {
    known.add(nodeKey(edge.flowId, edge.sourceState));
    known.add(nodeKey(edge.flowId, edge.destinationState));
  }
  const successKeys = new Set(
    successes
      .filter(
        (ref) =>
          !cancellations.some(
            (cancel) => cancel.flowId === ref.flowId && cancel.state === ref.state,
          ),
      )
      .map((ref) => nodeKey(ref.flowId, ref.state)),
  );
  const cancellationKeys = new Set(cancellations.map((ref) => nodeKey(ref.flowId, ref.state)));
  const startKeys = starts.map((ref) => ({
    flowId: ref.flowId,
    state: ref.state,
    key: nodeKey(ref.flowId, ref.state),
  }));
  if ([...successes, ...cancellations].some((ref) => !known.has(nodeKey(ref.flowId, ref.state))))
    throw new Error('invalid journey confirmation state');
  const adjacency = new Map<string, JourneyConfirmationTransition[]>();
  for (const edge of edges) {
    const key = nodeKey(edge.flowId, edge.sourceState);
    const list = adjacency.get(key) ?? [];
    list.push(edge);
    adjacency.set(key, list);
  }
  const successfulStates = successes.filter(
    (ref) =>
      !cancellations.some((cancel) => cancel.flowId === ref.flowId && cancel.state === ref.state),
  );
  return { starts: startKeys, successfulStates, successKeys, cancellationKeys, adjacency };
}
function findWitness(
  graph: ReturnType<typeof readGraph>,
  flowId: string,
  startState: string,
  successState: string,
  code: IssueCode,
  prerequisite: string,
  dependent: string,
  budget: { count: number },
) {
  type Item = {
    key: string;
    flowId: string;
    phase: 0 | 1 | 2 | 3;
    previous?: Item;
    via?: JourneyConfirmationTransition;
  };
  for (const start of graph.starts.filter(
    (item) => item.flowId === flowId && item.key === nodeKey(flowId, startState),
  )) {
    const queue: Item[] = [{ ...start, phase: 0 }];
    const seen = new Set<string>();
    for (let index = 0; index < queue.length; index++) {
      if (++budget.count > MAX_WALK_STATES) throw new Error('journey traversal limit');
      const current = queue[index]!;
      const identity = `${current.key}:${current.phase}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      if (graph.cancellationKeys.has(current.key)) continue;
      const successful =
        current.key === nodeKey(flowId, successState) && graph.successKeys.has(current.key);
      if (
        successful &&
        ((code === 'confirmation-order-bypass' && current.phase === 3) ||
          (code === 'prerequisite-skipped' && current.phase === 2))
      ) {
        const witness: JourneyConfirmationTransition[] = [];
        for (let item: Item | undefined = current; item?.via; item = item.previous)
          witness.push(item.via);
        return witness.reverse();
      }
      for (const edge of graph.adjacency.get(current.key) ?? []) {
        let phase = current.phase;
        if (phase === 0) {
          if (edge.action === prerequisite) phase = 1;
          else if (edge.action === dependent) phase = 2;
        } else if (phase === 2 && edge.action === prerequisite) phase = 3;
        queue.push({
          key: nodeKey(edge.flowId, edge.destinationState),
          flowId: edge.flowId,
          phase,
          previous: current,
          via: edge,
        });
      }
    }
  }
  return undefined;
}

/** Finds successful paths where the dependent action precedes the prerequisite's first occurrence. */
export function compareJourneyConfirmationBypass(
  input: JourneyConfirmationBypassInput,
): JourneyConfirmationBypassResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const prerequisite = label(input.prerequisiteAction);
  const dependent = label(input.dependentAction);
  if (prerequisite === dependent) throw new Error('checkpoint actions must differ');
  const before = readGraph(input.before);
  const after = readGraph(input.after);
  const base = {
    validatorVersion:
      JOURNEY_CONFIRMATION_BYPASS_VERSION as typeof JOURNEY_CONFIRMATION_BYPASS_VERSION,
    evidenceLevel: 'model_inferred' as const,
  };
  if (!input.before.complete || !input.after.complete)
    return {
      ...base,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    };
  const diagnostics: JourneyConfirmationBypassDiagnostic[] = [];
  const budget = { count: 0 };
  try {
    const starts = after.starts;
    const successes = after.successfulStates;
    for (const code of ['confirmation-order-bypass', 'prerequisite-skipped'] as const) {
      for (const start of starts) {
        const startState = start.state;
        for (const success of successes.filter((ref) => ref.flowId === start.flowId)) {
          const witness = findWitness(
            after,
            start.flowId,
            startState,
            success.state,
            code,
            prerequisite,
            dependent,
            budget,
          );
          if (
            witness &&
            !findWitness(
              before,
              start.flowId,
              startState,
              success.state,
              code,
              prerequisite,
              dependent,
              budget,
            )
          ) {
            diagnostics.push({
              code,
              flowId: start.flowId,
              witness,
              evidenceLevel: 'model_inferred',
            });
          }
        }
      }
    }
  } catch {
    return {
      ...base,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    };
  }
  return { ...base, status: 'complete', diagnostics };
}
