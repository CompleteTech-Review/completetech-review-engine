/** Offline comparison of caller-normalized journey flow graphs. */
export const JOURNEY_TRANSITION_LOSS_VERSION = '1.0.0';

export interface JourneyTransition {
  readonly flowId: string;
  readonly sourceState: string;
  readonly action: string;
  readonly destinationState: string;
}

export interface JourneyFlowGraph {
  readonly complete: boolean;
  readonly edges: readonly JourneyTransition[];
}

export interface JourneyTransitionLossInput {
  readonly before: JourneyFlowGraph;
  readonly after: JourneyFlowGraph;
}

export type JourneyTransitionLossDiagnostic =
  | ({ readonly code: 'removed-transition' } & JourneyTransition & {
        readonly evidenceLevel: 'model_inferred';
      })
  | ({ readonly code: 'removed-alternative' } & JourneyTransition & {
        readonly evidenceLevel: 'model_inferred';
      })
  | {
      readonly code: 'changed-destination';
      readonly flowId: string;
      readonly sourceState: string;
      readonly action: string;
      readonly beforeDestination: string;
      readonly afterDestination: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface JourneyTransitionLossResult {
  readonly validatorVersion: typeof JOURNEY_TRANSITION_LOSS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyTransitionLossDiagnostic[];
}

const LIMIT_EDGES = 5_000;
const LIMIT_LABEL_LENGTH = 128;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function label(value: unknown): string {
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
    throw new Error('invalid journey transition');
  }
  return value;
}

function edgeKey(edge: JourneyTransition): string {
  return JSON.stringify([edge.flowId, edge.sourceState, edge.action]);
}

function graph(value: JourneyFlowGraph): Map<string, Map<string, JourneyTransition>> {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.edges)
  ) {
    throw new Error('invalid journey flow graph');
  }
  if (value.edges.length > LIMIT_EDGES) throw new Error('invalid or oversized input');
  const grouped = new Map<string, Map<string, JourneyTransition>>();
  for (const item of value.edges) {
    if (!item || typeof item !== 'object') throw new Error('invalid journey transition');
    const transition = {
      flowId: label(item.flowId),
      sourceState: label(item.sourceState),
      action: label(item.action),
      destinationState: label(item.destinationState),
    };
    const key = edgeKey(transition);
    let destinations = grouped.get(key);
    if (!destinations) {
      destinations = new Map();
      grouped.set(key, destinations);
    }
    // Exact duplicate records are equivalent in a normalized flow graph.
    if (!destinations.has(transition.destinationState)) {
      destinations.set(transition.destinationState, transition);
    }
  }
  return grouped;
}

/** Compares exact flow, state, action and destination identities; caller owns graph completeness. */
export function compareJourneyTransitionLoss(
  input: JourneyTransitionLossInput,
): JourneyTransitionLossResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  // Validate both sides even when incomplete so malformed reports fail consistently.
  const before = graph(input.before);
  const after = graph(input.after);
  const baseResult = {
    validatorVersion: JOURNEY_TRANSITION_LOSS_VERSION as typeof JOURNEY_TRANSITION_LOSS_VERSION,
    evidenceLevel: 'model_inferred' as const,
  };
  if (!input.before.complete || !input.after.complete) {
    return {
      ...baseResult,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    };
  }

  const diagnostics: JourneyTransitionLossDiagnostic[] = [];
  for (const key of [...before.keys()].sort(compareStrings)) {
    const previous = before.get(key)!;
    const current = after.get(key);
    const representative = previous.values().next().value as JourneyTransition;
    if (!current) {
      for (const transition of [...previous.values()].sort((a, b) =>
        compareStrings(a.destinationState, b.destinationState),
      )) {
        diagnostics.push({
          code: 'removed-transition',
          ...transition,
          evidenceLevel: 'model_inferred',
        });
      }
      continue;
    }
    if (previous.size === 1 && current.size === 1) {
      const oldTransition = previous.values().next().value as JourneyTransition;
      const newTransition = current.values().next().value as JourneyTransition;
      if (oldTransition.destinationState !== newTransition.destinationState) {
        diagnostics.push({
          code: 'changed-destination',
          flowId: representative.flowId,
          sourceState: representative.sourceState,
          action: representative.action,
          beforeDestination: oldTransition.destinationState,
          afterDestination: newTransition.destinationState,
          evidenceLevel: 'model_inferred',
        });
      }
      continue;
    }
    for (const transition of [...previous.values()].sort((a, b) =>
      compareStrings(a.destinationState, b.destinationState),
    )) {
      if (!current.has(transition.destinationState)) {
        diagnostics.push({
          code: 'removed-alternative',
          ...transition,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  return { ...baseResult, status: 'complete', diagnostics };
}
