import type {
  JourneyConfirmationBypassInput,
  JourneyConfirmationGraph,
  JourneyConfirmationStateRef,
  JourneyConfirmationTransition,
} from './journey-confirmation-bypass.js';

export const JOURNEY_CONFIRMATION_RESET_VERSION = '1.0.0';

export interface JourneyConfirmationResetInput extends JourneyConfirmationBypassInput {
  readonly invalidatingActions: readonly string[];
}

export type JourneyConfirmationResetDiagnostic =
  | {
      readonly code: 'stale-confirmation';
      readonly flowId: string;
      readonly witness: readonly JourneyConfirmationTransition[];
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface JourneyConfirmationResetResult {
  readonly validatorVersion: typeof JOURNEY_CONFIRMATION_RESET_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyConfirmationResetDiagnostic[];
}

const MAX_EDGES = 5_000;
const MAX_REFS = 2_000;
const MAX_INVALIDATORS = 64;
const MAX_STEPS = 100_000;

interface Flow {
  starts: Set<string>;
  successes: Set<string>;
  cancellations: Set<string>;
  outgoing: Map<string, JourneyConfirmationTransition[]>;
}

function label(value: string): string {
  if (
    typeof value !== 'string' ||
    !value.length ||
    value.length > 128 ||
    value.trim() !== value ||
    [...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    throw new Error('invalid journey confirmation label');
  return value;
}

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function indexGraph(graph: JourneyConfirmationGraph) {
  if (
    !graph ||
    Array.isArray(graph) ||
    typeof graph.complete !== 'boolean' ||
    !Array.isArray(graph.edges) ||
    graph.edges.length > MAX_EDGES
  )
    throw new Error('invalid or oversized journey confirmation graph');

  const flows = new Map<string, Flow>();
  function flow(id: string): Flow {
    label(id);
    let item = flows.get(id);
    if (!item) {
      item = {
        starts: new Set(),
        successes: new Set(),
        cancellations: new Set(),
        outgoing: new Map(),
      };
      flows.set(id, item);
    }
    return item;
  }

  function addRefs(
    refs: readonly JourneyConfirmationStateRef[],
    kind: 'starts' | 'successes' | 'cancellations',
  ) {
    if (!Array.isArray(refs) || refs.length > MAX_REFS)
      throw new Error('invalid or oversized journey confirmation states');
    for (const ref of refs) {
      if (!ref || Array.isArray(ref)) throw new Error('invalid journey confirmation state');
      const states = flow(ref.flowId)[kind];
      const state = label(ref.state);
      if (states.has(state)) throw new Error('duplicate journey confirmation state');
      states.add(state);
    }
  }
  addRefs(graph.starts, 'starts');
  addRefs(graph.successStates, 'successes');
  if (graph.cancellationStates !== undefined) addRefs(graph.cancellationStates, 'cancellations');

  const seen = new Set<string>();
  for (const edge of graph.edges) {
    if (!edge || Array.isArray(edge)) throw new Error('invalid journey confirmation transition');
    const { flowId, sourceState, action, destinationState } = edge;
    const { outgoing } = flow(flowId);
    const key = JSON.stringify([
      flowId,
      label(sourceState),
      label(action),
      label(destinationState),
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    const list = outgoing.get(sourceState) ?? [];
    list.push({ flowId, sourceState, action, destinationState });
    outgoing.set(sourceState, list);
  }
  for (const { outgoing } of flows.values()) {
    for (const edges of outgoing.values()) {
      edges.sort(
        (a, b) => compare(a.action, b.action) || compare(a.destinationState, b.destinationState),
      );
    }
  }
  return flows;
}

interface Rule {
  confirm: string;
  dependent: string;
  invalidators: Set<string>;
}
type Phase = 'unconfirmed' | 'confirmed' | 'stale' | 'used-stale';

function advance(phase: Phase, action: string, rule: Rule): Phase {
  // Once the dependent action used a stale confirmation, a later confirmation is too late.
  if (phase === 'used-stale') return phase;
  if (action === rule.confirm) return 'confirmed';
  if (phase === 'confirmed' && rule.invalidators.has(action)) return 'stale';
  if (phase === 'stale' && action === rule.dependent) return 'used-stale';
  return phase;
}

interface Visit {
  state: string;
  phase: Phase;
  previous?: Visit;
  via?: JourneyConfirmationTransition;
}

function staleSuccesses(flow: Flow, start: string, rule: Rule, budget: { remaining: number }) {
  const successes = new Map<string, Visit>();
  const queue: Visit[] = [{ state: start, phase: 'unconfirmed' }];
  const seen = new Set([JSON.stringify([start, 'unconfirmed'])]);
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i]!;
    if (flow.cancellations.has(current.state)) continue;
    if (flow.successes.has(current.state)) {
      if (current.phase === 'used-stale') successes.set(current.state, current);
      continue;
    }
    for (const edge of flow.outgoing.get(current.state) ?? []) {
      if (--budget.remaining < 0) return undefined;
      const state = edge.destinationState;
      const phase = advance(current.phase, edge.action, rule);
      const key = JSON.stringify([state, phase]);
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push({ state, phase, previous: current, via: edge });
    }
  }
  return successes;
}

/** Compare stale uses per flow, start and successful terminal, without executing the journey. */
export function compareJourneyConfirmationReset(
  input: JourneyConfirmationResetInput,
): JourneyConfirmationResetResult {
  if (!input || Array.isArray(input)) throw new Error('invalid journey confirmation input');
  const { invalidatingActions } = input;
  if (
    !Array.isArray(invalidatingActions) ||
    !invalidatingActions.length ||
    invalidatingActions.length > MAX_INVALIDATORS
  )
    throw new Error('invalid or oversized invalidating actions');
  const rule: Rule = {
    confirm: label(input.prerequisiteAction),
    dependent: label(input.dependentAction),
    invalidators: new Set(Array.from(invalidatingActions, label)),
  };
  if (
    rule.confirm === rule.dependent ||
    rule.invalidators.has(rule.confirm) ||
    rule.invalidators.has(rule.dependent)
  )
    throw new Error('confirmation action roles must be disjoint');

  const before = indexGraph(input.before);
  const after = indexGraph(input.after);
  const base = {
    validatorVersion: JOURNEY_CONFIRMATION_RESET_VERSION,
    evidenceLevel: 'model_inferred',
  } as const;
  const inconclusive: JourneyConfirmationResetResult = {
    ...base,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
  if (!input.before.complete || !input.after.complete) return inconclusive;

  const diagnostics: JourneyConfirmationResetDiagnostic[] = [];
  const budget = { remaining: MAX_STEPS };
  for (const flowId of [...after.keys()].sort()) {
    const flow = after.get(flowId)!;
    const prior = before.get(flowId);
    for (const start of [...flow.starts].sort()) {
      const matches = staleSuccesses(flow, start, rule, budget);
      if (!matches) return inconclusive;
      if (!matches.size) continue;
      const existing = prior?.starts.has(start)
        ? staleSuccesses(prior, start, rule, budget)
        : new Map<string, Visit>();
      if (!existing) return inconclusive;
      for (const end of [...matches.keys()].sort()) {
        if (existing.has(end)) continue;
        const witness: JourneyConfirmationTransition[] = [];
        for (let step = matches.get(end); step?.via; step = step.previous) {
          if (--budget.remaining < 0) return inconclusive;
          witness.push(step.via);
        }
        diagnostics.push({
          code: 'stale-confirmation',
          flowId,
          witness: witness.reverse(),
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  return { ...base, status: 'complete', diagnostics };
}
