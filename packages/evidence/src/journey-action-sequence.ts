import type { JourneyFlowGraph } from './journey-transition-loss.js';

/** Offline end-to-end validation of ordered user journeys over normalized flow graphs. */
export const JOURNEY_ACTION_SEQUENCE_VERSION = '1.0.0';

export interface JourneyActionSequence {
  readonly id: string;
  readonly flowId: string;
  readonly startState: string;
  readonly actions: readonly string[];
  readonly allowedOutcomes: readonly string[];
}

export interface JourneyActionSequenceInput {
  readonly before: JourneyFlowGraph;
  readonly after: JourneyFlowGraph;
  readonly sequences: readonly JourneyActionSequence[];
}

export type JourneyActionSequenceDiagnostic =
  | {
      readonly code: 'unreachable-step';
      readonly sequenceId: string;
      readonly flowId: string;
      readonly stepIndex: number;
      readonly action: string;
      readonly fromStates: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'outcome-changed';
      readonly sequenceId: string;
      readonly flowId: string;
      readonly allowedOutcomes: readonly string[];
      readonly beforeOutcomes: readonly string[];
      readonly afterOutcomes: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'preexisting-failure';
      readonly sequenceId: string;
      readonly flowId: string;
      readonly beforeStatus: 'unreachable-step' | 'wrong-outcome';
      readonly afterStatus: 'succeeded' | 'unreachable-step' | 'wrong-outcome';
      readonly repaired: boolean;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'unknown-input';
      readonly sequenceId: string;
      readonly flowId: string;
      readonly startState: string;
      readonly reason: 'unknown-flow' | 'unknown-start-state';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly evidenceLevel: 'model_inferred';
    };

export interface JourneyActionSequenceResult {
  readonly validatorVersion: typeof JOURNEY_ACTION_SEQUENCE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyActionSequenceDiagnostic[];
}

const LIMIT_EDGES = 5_000;
const LIMIT_SEQUENCES = 250;
const LIMIT_ACTIONS_PER_SEQUENCE = 64;
const LIMIT_OUTCOMES_PER_SEQUENCE = 64;
const LIMIT_LABEL_LENGTH = 128;
const LIMIT_TOTAL_STEPS = 100_000;

interface IndexedGraph {
  readonly flows: Set<string>;
  readonly statesByFlow: Map<string, Set<string>>;
  readonly transitions: Map<string, string[]>;
}

interface NormalizedSequence {
  readonly id: string;
  readonly flowId: string;
  readonly startState: string;
  readonly actions: readonly string[];
  readonly allowedOutcomes: readonly string[];
}

type WalkResult =
  | {
      readonly status: 'succeeded';
      readonly finalStates: readonly string[];
      readonly matchedOutcomes: readonly string[];
    }
  | {
      readonly status: 'wrong-outcome';
      readonly finalStates: readonly string[];
    }
  | {
      readonly status: 'unreachable-step';
      readonly stepIndex: number;
      readonly action: string;
      readonly fromStates: readonly string[];
    };

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function label(value: unknown, errorMessage: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > LIMIT_LABEL_LENGTH ||
    value.trim() !== value ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 0x20 || code === 0x7f;
    })
  ) {
    throw new Error(errorMessage);
  }
  return value;
}

function edgeKey(flowId: string, sourceState: string, action: string): string {
  return JSON.stringify([flowId, sourceState, action]);
}

function indexGraph(value: JourneyFlowGraph): IndexedGraph {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.edges)
  ) {
    throw new Error('invalid journey flow graph');
  }
  if (value.edges.length > LIMIT_EDGES) {
    throw new Error('invalid or oversized input');
  }
  const flows = new Set<string>();
  const statesByFlow = new Map<string, Set<string>>();
  const grouped = new Map<string, Set<string>>();

  for (const item of value.edges) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('invalid journey transition');
    }
    const flowId = label(item.flowId, 'invalid journey transition');
    const sourceState = label(item.sourceState, 'invalid journey transition');
    const action = label(item.action, 'invalid journey transition');
    const destinationState = label(item.destinationState, 'invalid journey transition');

    flows.add(flowId);
    let states = statesByFlow.get(flowId);
    if (!states) {
      states = new Set();
      statesByFlow.set(flowId, states);
    }
    states.add(sourceState);
    states.add(destinationState);

    const key = edgeKey(flowId, sourceState, action);
    let destinations = grouped.get(key);
    if (!destinations) {
      destinations = new Set();
      grouped.set(key, destinations);
    }
    destinations.add(destinationState);
  }

  const transitions = new Map<string, string[]>();
  for (const [key, destinations] of grouped) {
    transitions.set(key, [...destinations].sort(compareStrings));
  }
  return { flows, statesByFlow, transitions };
}

function normalizeSequences(values: readonly JourneyActionSequence[]): NormalizedSequence[] {
  if (!Array.isArray(values)) {
    throw new Error('invalid journey action sequence');
  }
  if (values.length > LIMIT_SEQUENCES) {
    throw new Error('invalid or oversized input');
  }
  const seenIds = new Set<string>();
  const normalized: NormalizedSequence[] = [];
  for (const item of values) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('invalid journey action sequence');
    }
    const id = label(item.id, 'invalid journey action sequence');
    if (seenIds.has(id)) {
      throw new Error('invalid journey action sequence');
    }
    seenIds.add(id);
    const flowId = label(item.flowId, 'invalid journey action sequence');
    const startState = label(item.startState, 'invalid journey action sequence');

    if (!Array.isArray(item.actions) || item.actions.length === 0) {
      throw new Error('invalid journey action sequence');
    }
    if (item.actions.length > LIMIT_ACTIONS_PER_SEQUENCE) {
      throw new Error('invalid or oversized input');
    }
    const actions = item.actions.map((action: unknown) =>
      label(action, 'invalid journey action sequence'),
    );

    if (!Array.isArray(item.allowedOutcomes) || item.allowedOutcomes.length === 0) {
      throw new Error('invalid journey action sequence');
    }
    if (item.allowedOutcomes.length > LIMIT_OUTCOMES_PER_SEQUENCE) {
      throw new Error('invalid or oversized input');
    }
    const outcomes = new Set<string>(
      item.allowedOutcomes.map((outcome: unknown) =>
        label(outcome, 'invalid journey action sequence'),
      ),
    );

    normalized.push({
      id,
      flowId,
      startState,
      actions,
      allowedOutcomes: [...outcomes].sort(compareStrings),
    });
  }
  normalized.sort((a, b) => compareStrings(a.id, b.id));
  return normalized;
}

function walkSequence(
  graph: IndexedGraph,
  sequence: NormalizedSequence,
  budget: { steps: number },
): WalkResult {
  let current = new Set<string>([sequence.startState]);
  for (let stepIndex = 0; stepIndex < sequence.actions.length; stepIndex++) {
    const action = sequence.actions[stepIndex]!;
    const next = new Set<string>();
    for (const state of current) {
      const destinations = graph.transitions.get(edgeKey(sequence.flowId, state, action));
      if (!destinations) continue;
      for (const destination of destinations) {
        if (++budget.steps > LIMIT_TOTAL_STEPS) {
          throw new Error('traversal budget exceeded');
        }
        next.add(destination);
      }
    }
    if (next.size === 0) {
      return {
        status: 'unreachable-step',
        stepIndex,
        action,
        fromStates: [...current].sort(compareStrings),
      };
    }
    current = next;
  }

  const finalStates = [...current].sort(compareStrings);
  const allowed = new Set(sequence.allowedOutcomes);
  const matchedOutcomes = finalStates.filter((state) => allowed.has(state));
  if (matchedOutcomes.length > 0) {
    return { status: 'succeeded', finalStates, matchedOutcomes };
  }
  return { status: 'wrong-outcome', finalStates };
}

function inconclusiveResult(): JourneyActionSequenceResult {
  return {
    validatorVersion: JOURNEY_ACTION_SEQUENCE_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/**
 * Walks caller-supplied ordered action sequences through before and after flow graphs.
 * Tracks every possible destination per step so alternate valid paths prevent false losses.
 */
export function compareJourneyActionSequences(
  input: JourneyActionSequenceInput,
): JourneyActionSequenceResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid input');
  }
  // Validate both graphs and all sequences even when incomplete so malformed inputs fail consistently.
  const before = indexGraph(input.before);
  const after = indexGraph(input.after);
  const sequences = normalizeSequences(input.sequences);

  if (!input.before.complete || !input.after.complete) {
    return inconclusiveResult();
  }

  const diagnostics: JourneyActionSequenceDiagnostic[] = [];
  const budget = { steps: 0 };

  try {
    for (const sequence of sequences) {
      if (!before.flows.has(sequence.flowId)) {
        diagnostics.push({
          code: 'unknown-input',
          sequenceId: sequence.id,
          flowId: sequence.flowId,
          startState: sequence.startState,
          reason: 'unknown-flow',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      const beforeStates = before.statesByFlow.get(sequence.flowId)!;
      if (!beforeStates.has(sequence.startState)) {
        diagnostics.push({
          code: 'unknown-input',
          sequenceId: sequence.id,
          flowId: sequence.flowId,
          startState: sequence.startState,
          reason: 'unknown-start-state',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      const beforeWalk = walkSequence(before, sequence, budget);
      const afterWalk = walkSequence(after, sequence, budget);

      if (beforeWalk.status !== 'succeeded') {
        diagnostics.push({
          code: 'preexisting-failure',
          sequenceId: sequence.id,
          flowId: sequence.flowId,
          beforeStatus: beforeWalk.status,
          afterStatus: afterWalk.status,
          repaired: afterWalk.status === 'succeeded',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      if (afterWalk.status === 'unreachable-step') {
        diagnostics.push({
          code: 'unreachable-step',
          sequenceId: sequence.id,
          flowId: sequence.flowId,
          stepIndex: afterWalk.stepIndex,
          action: afterWalk.action,
          fromStates: afterWalk.fromStates,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      if (afterWalk.status === 'wrong-outcome') {
        diagnostics.push({
          code: 'outcome-changed',
          sequenceId: sequence.id,
          flowId: sequence.flowId,
          allowedOutcomes: sequence.allowedOutcomes,
          beforeOutcomes: beforeWalk.matchedOutcomes,
          afterOutcomes: afterWalk.finalStates,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  } catch {
    return inconclusiveResult();
  }

  return {
    validatorVersion: JOURNEY_ACTION_SEQUENCE_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
