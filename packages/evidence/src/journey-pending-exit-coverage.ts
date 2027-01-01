import type {
  JourneyStateReference,
  JourneyStateSourceLocation,
} from './journey-state-reachability.js';

export type { JourneyStateReference, JourneyStateSourceLocation };

/**
 * Compares caller-normalized journey state graphs to detect retained reachable pending states
 * that lose every completion or failure exit while still allowing a cancel action.
 * Static reachability does not establish observed runtime behavior.
 */
export const JOURNEY_PENDING_EXIT_COVERAGE_VERSION = '1.0.0';

export type JourneyPendingStateKind = 'pending' | 'completion' | 'failure' | 'cancelled' | 'other';

export interface JourneyPendingState {
  readonly flowId: string;
  readonly id: string;
  readonly kind: JourneyPendingStateKind;
  readonly source: JourneyStateSourceLocation;
}

export type JourneyPendingTransitionKind = 'transition' | 'cancel';

export interface JourneyPendingTransition {
  readonly flowId: string;
  readonly from: string;
  readonly to: string;
  readonly kind: JourneyPendingTransitionKind;
  readonly action: string;
  readonly source?: JourneyStateSourceLocation;
}

export interface JourneyPendingStateGraph {
  readonly complete: boolean;
  readonly states: readonly JourneyPendingState[];
  readonly transitions: readonly JourneyPendingTransition[];
}

export interface JourneyPendingExitCoverageInput {
  readonly before: JourneyPendingStateGraph;
  readonly after: JourneyPendingStateGraph;
  readonly entries: readonly JourneyStateReference[];
  /** Optional positive integer traversal budget (defaults to and capped at 100,000 steps). */
  readonly maxTraversalSteps?: number;
}

export interface JourneyPendingPathTransition {
  readonly from: string;
  readonly to: string;
  readonly action: string;
  readonly source?: JourneyStateSourceLocation;
}

export interface JourneyPendingFormerExitPath {
  readonly exitStateId: string;
  readonly exitKind: 'completion' | 'failure';
  readonly exitSource: JourneyStateSourceLocation;
  readonly stateIds: readonly string[];
  readonly transitions: readonly JourneyPendingPathTransition[];
}

export interface JourneyPendingCancelOption {
  readonly from: string;
  readonly to: string;
  readonly action: string;
  readonly destinationKind: JourneyPendingStateKind;
  readonly destinationSource: JourneyStateSourceLocation;
  readonly source?: JourneyStateSourceLocation;
}

export type JourneyPendingExitInconclusiveReason =
  'incomplete-graph' | 'unresolved-transition' | 'unknown-entry-state' | 'traversal-limit-exceeded';

export type JourneyPendingExitCoverageDiagnostic =
  | {
      readonly code: 'pending-exit-lost-cancel-only';
      readonly flowId: string;
      readonly pendingStateId: string;
      readonly beforeStateSource: JourneyStateSourceLocation;
      readonly afterStateSource: JourneyStateSourceLocation;
      readonly formerExitPath: JourneyPendingFormerExitPath;
      readonly remainingCancelOption: JourneyPendingCancelOption;
      /** Always false: static graph reachability does not establish observed runtime behavior. */
      readonly runtimeBehaviorObserved: false;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: JourneyPendingExitInconclusiveReason;
      readonly evidenceLevel: 'model_inferred';
    };

export interface JourneyPendingExitCoverageResult {
  readonly validatorVersion: typeof JOURNEY_PENDING_EXIT_COVERAGE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyPendingExitCoverageDiagnostic[];
}

const STATE_LIMIT = 5_000;
const TRANSITION_LIMIT = 20_000;
const REFERENCE_LIMIT = 5_000;
const TRAVERSAL_LIMIT = 100_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const STATE_KINDS = new Set<JourneyPendingStateKind>([
  'pending',
  'completion',
  'failure',
  'cancelled',
  'other',
]);
const TRANSITION_KINDS = new Set<JourneyPendingTransitionKind>(['transition', 'cancel']);

class TraversalLimitError extends Error {
  constructor() {
    super('traversal limit exceeded');
  }
}

const isIdentifier = (value: unknown): value is string =>
  typeof value === 'string' && IDENTIFIER.test(value);

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const stateKey = (flowId: string, stateId: string): string => JSON.stringify([flowId, stateId]);

const isStateKind = (value: unknown): value is JourneyPendingStateKind =>
  typeof value === 'string' && STATE_KINDS.has(value as JourneyPendingStateKind);

const isTransitionKind = (value: unknown): value is JourneyPendingTransitionKind =>
  typeof value === 'string' && TRANSITION_KINDS.has(value as JourneyPendingTransitionKind);

const validLocation = (value: unknown): value is JourneyStateSourceLocation => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const location = value as JourneyStateSourceLocation;
  return (
    typeof location.path === 'string' &&
    location.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(location.path) &&
    Number.isSafeInteger(location.line) &&
    location.line > 0 &&
    Number.isSafeInteger(location.column) &&
    location.column > 0
  );
};

interface NormalizedGraph {
  readonly states: Map<string, JourneyPendingState>;
  readonly allOutgoing: Map<string, JourneyPendingTransition[]>;
  readonly nonCancelOutgoing: Map<string, JourneyPendingTransition[]>;
  readonly cancelOutgoing: Map<string, JourneyPendingTransition[]>;
  readonly unresolved: boolean;
}

function readGraph(value: JourneyPendingStateGraph): NormalizedGraph {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.states) ||
    !Array.isArray(value.transitions) ||
    value.states.length > STATE_LIMIT ||
    value.transitions.length > TRANSITION_LIMIT
  ) {
    throw new Error('invalid or oversized journey pending state graph');
  }

  const states = new Map<string, JourneyPendingState>();
  for (const state of value.states) {
    if (
      !state ||
      typeof state !== 'object' ||
      Array.isArray(state) ||
      !isIdentifier(state.flowId) ||
      !isIdentifier(state.id) ||
      !isStateKind(state.kind) ||
      !validLocation(state.source)
    ) {
      throw new Error('invalid journey pending state');
    }
    const identity = stateKey(state.flowId, state.id);
    if (states.has(identity)) {
      throw new Error('duplicate journey pending state identity');
    }
    states.set(identity, {
      flowId: state.flowId,
      id: state.id,
      kind: state.kind,
      source: { ...state.source },
    });
  }

  const allOutgoing = new Map<string, JourneyPendingTransition[]>();
  const nonCancelOutgoing = new Map<string, JourneyPendingTransition[]>();
  const cancelOutgoing = new Map<string, JourneyPendingTransition[]>();
  const seenTransitions = new Set<string>();
  let unresolved = false;

  for (const transition of value.transitions) {
    if (
      !transition ||
      typeof transition !== 'object' ||
      Array.isArray(transition) ||
      !isIdentifier(transition.flowId) ||
      !isIdentifier(transition.from) ||
      !isIdentifier(transition.to) ||
      !isIdentifier(transition.action) ||
      !isTransitionKind(transition.kind) ||
      (transition.source !== undefined && !validLocation(transition.source))
    ) {
      throw new Error('invalid journey pending transition');
    }
    const fromKey = stateKey(transition.flowId, transition.from);
    const toKey = stateKey(transition.flowId, transition.to);
    const identity = JSON.stringify([fromKey, toKey, transition.action]);
    if (seenTransitions.has(identity)) {
      throw new Error('duplicate journey pending transition');
    }
    seenTransitions.add(identity);

    if (!states.has(fromKey) || !states.has(toKey)) {
      unresolved = true;
      continue;
    }

    const normalized: JourneyPendingTransition = {
      flowId: transition.flowId,
      from: transition.from,
      to: transition.to,
      kind: transition.kind,
      action: transition.action,
      ...(transition.source ? { source: { ...transition.source } } : {}),
    };

    const allList = allOutgoing.get(fromKey) ?? [];
    allList.push(normalized);
    allOutgoing.set(fromKey, allList);

    if (normalized.kind === 'cancel') {
      const cancelList = cancelOutgoing.get(fromKey) ?? [];
      cancelList.push(normalized);
      cancelOutgoing.set(fromKey, cancelList);
    } else {
      const nonCancelList = nonCancelOutgoing.get(fromKey) ?? [];
      nonCancelList.push(normalized);
      nonCancelOutgoing.set(fromKey, nonCancelList);
    }
  }

  for (const list of allOutgoing.values()) {
    list.sort(
      (a, b) => compare(a.to, b.to) || compare(a.action, b.action) || compare(a.kind, b.kind),
    );
  }
  for (const list of nonCancelOutgoing.values()) {
    list.sort((a, b) => compare(a.to, b.to) || compare(a.action, b.action));
  }
  for (const list of cancelOutgoing.values()) {
    list.sort((a, b) => compare(a.action, b.action) || compare(a.to, b.to));
  }

  return { states, allOutgoing, nonCancelOutgoing, cancelOutgoing, unresolved };
}

function readEntries(values: readonly JourneyStateReference[]): JourneyStateReference[] {
  if (!Array.isArray(values) || values.length > REFERENCE_LIMIT) {
    throw new Error('invalid or oversized journey state references');
  }
  const unique = new Map<string, JourneyStateReference>();
  for (const value of values) {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      !isIdentifier(value.flowId) ||
      !isIdentifier(value.stateId)
    ) {
      throw new Error('invalid journey state reference');
    }
    const identity = stateKey(value.flowId, value.stateId);
    if (unique.has(identity)) {
      throw new Error('duplicate journey state reference');
    }
    unique.set(identity, { flowId: value.flowId, stateId: value.stateId });
  }
  return [...unique.values()].sort(
    (a, b) => compare(a.flowId, b.flowId) || compare(a.stateId, b.stateId),
  );
}

function readTraversalLimit(value: unknown): number {
  if (value === undefined) return TRAVERSAL_LIMIT;
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > TRAVERSAL_LIMIT
  ) {
    throw new Error('invalid traversal limit');
  }
  return value;
}

function consumeStep(budget: { steps: number }, limit: number): void {
  if (++budget.steps > limit) {
    throw new TraversalLimitError();
  }
}

function collectReachable(
  graph: NormalizedGraph,
  entries: readonly JourneyStateReference[],
  budget: { steps: number },
  limit: number,
): Set<string> {
  const visited = new Set<string>();
  const queue: string[] = [];
  for (const entry of entries) {
    const key = stateKey(entry.flowId, entry.stateId);
    if (!visited.has(key)) {
      visited.add(key);
      queue.push(key);
    }
  }

  for (let index = 0; index < queue.length; index++) {
    consumeStep(budget, limit);
    const current = queue[index]!;
    for (const transition of graph.allOutgoing.get(current) ?? []) {
      consumeStep(budget, limit);
      const next = stateKey(transition.flowId, transition.to);
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }

  return visited;
}

/**
 * Iterative, cycle-safe shortest-hop search from a pending state to any completion or failure
 * state using only non-cancel transitions and traversing only pending intermediates.
 */
function findPendingExitPath(
  graph: NormalizedGraph,
  startKey: string,
  budget: { steps: number },
  limit: number,
): JourneyPendingFormerExitPath | undefined {
  const visited = new Set<string>([startKey]);
  const queue: string[] = [startKey];
  const parent = new Map<string, { from: string; transition: JourneyPendingTransition }>();

  for (let index = 0; index < queue.length; index++) {
    consumeStep(budget, limit);
    const current = queue[index]!;
    for (const transition of graph.nonCancelOutgoing.get(current) ?? []) {
      consumeStep(budget, limit);
      const nextKey = stateKey(transition.flowId, transition.to);
      const target = graph.states.get(nextKey)!;
      if (target.kind === 'completion' || target.kind === 'failure') {
        const transitions: JourneyPendingPathTransition[] = [
          {
            from: transition.from,
            to: transition.to,
            action: transition.action,
            ...(transition.source ? { source: { ...transition.source } } : {}),
          },
        ];
        const stateIds: string[] = [target.id];
        let cursor = current;
        while (cursor !== startKey) {
          const step = parent.get(cursor)!;
          stateIds.push(graph.states.get(cursor)!.id);
          transitions.push({
            from: step.transition.from,
            to: step.transition.to,
            action: step.transition.action,
            ...(step.transition.source ? { source: { ...step.transition.source } } : {}),
          });
          cursor = step.from;
        }
        stateIds.push(graph.states.get(startKey)!.id);
        stateIds.reverse();
        transitions.reverse();
        return {
          exitStateId: target.id,
          exitKind: target.kind,
          exitSource: { ...target.source },
          stateIds,
          transitions,
        };
      }
      if (target.kind === 'pending' && !visited.has(nextKey)) {
        visited.add(nextKey);
        parent.set(nextKey, { from: current, transition });
        queue.push(nextKey);
      }
    }
  }

  return undefined;
}

/**
 * Incomplete graphs, unresolved transitions, unknown entries, or exceeded traversal limits
 * return `inconclusive` without delta findings. Static reachability is capped at `model_inferred`
 * and does not establish observed runtime behavior.
 */
export function compareJourneyPendingExitCoverage(
  input: JourneyPendingExitCoverageInput,
): JourneyPendingExitCoverageResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid journey pending exit coverage input');
  }

  const before = readGraph(input.before);
  const after = readGraph(input.after);
  const entries = readEntries(input.entries);
  const traversalLimit = readTraversalLimit(input.maxTraversalSteps);

  const inconclusive = (
    reason: JourneyPendingExitInconclusiveReason,
  ): JourneyPendingExitCoverageResult => ({
    validatorVersion: JOURNEY_PENDING_EXIT_COVERAGE_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', reason, evidenceLevel: 'model_inferred' }],
  });

  if (!input.before.complete || !input.after.complete) {
    return inconclusive('incomplete-graph');
  }
  if (before.unresolved || after.unresolved) {
    return inconclusive('unresolved-transition');
  }
  if (
    entries.some(
      (ref) =>
        !before.states.has(stateKey(ref.flowId, ref.stateId)) ||
        !after.states.has(stateKey(ref.flowId, ref.stateId)),
    )
  ) {
    return inconclusive('unknown-entry-state');
  }

  const diagnostics: JourneyPendingExitCoverageDiagnostic[] = [];
  const budget = { steps: 0 };

  try {
    const beforeReachable = collectReachable(before, entries, budget, traversalLimit);
    const afterReachable = collectReachable(after, entries, budget, traversalLimit);

    const candidateStates = [...before.states.entries()]
      .filter(([, state]) => state.kind === 'pending')
      .sort(([, a], [, b]) => compare(a.flowId, b.flowId) || compare(a.id, b.id));

    for (const [identity, beforeState] of candidateStates) {
      if (!beforeReachable.has(identity) || !afterReachable.has(identity)) continue;
      const afterState = after.states.get(identity);
      if (!afterState || afterState.kind !== 'pending') continue;

      const formerExitPath = findPendingExitPath(before, identity, budget, traversalLimit);
      if (!formerExitPath) continue;

      const remainingExitPath = findPendingExitPath(after, identity, budget, traversalLimit);
      if (remainingExitPath) continue;

      const remainingCancels = after.cancelOutgoing.get(identity);
      if (!remainingCancels || remainingCancels.length === 0) continue;

      const cancel = remainingCancels[0]!;
      const cancelDestination = after.states.get(stateKey(cancel.flowId, cancel.to))!;

      diagnostics.push({
        code: 'pending-exit-lost-cancel-only',
        flowId: beforeState.flowId,
        pendingStateId: beforeState.id,
        beforeStateSource: { ...beforeState.source },
        afterStateSource: { ...afterState.source },
        formerExitPath,
        remainingCancelOption: {
          from: cancel.from,
          to: cancel.to,
          action: cancel.action,
          destinationKind: cancelDestination.kind,
          destinationSource: { ...cancelDestination.source },
          ...(cancel.source ? { source: { ...cancel.source } } : {}),
        },
        runtimeBehaviorObserved: false,
        evidenceLevel: 'model_inferred',
      });
    }
  } catch (error) {
    if (error instanceof TraversalLimitError) {
      return inconclusive('traversal-limit-exceeded');
    }
    throw error;
  }

  return {
    validatorVersion: JOURNEY_PENDING_EXIT_COVERAGE_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
