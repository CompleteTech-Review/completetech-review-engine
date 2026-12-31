/** Offline comparison of declared recovery destinations from reachable UI error states. */
export const JOURNEY_RECOVERY_DESTINATION_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_EDGES = 20_000;
const MAX_ALLOWED_DESTINATIONS = 10_000;

export interface JourneyRecoveryDestinationSource {
  readonly path: string;
  readonly line: number;
}

export interface JourneyRecoveryDestinationPolicy {
  readonly allowedDestinations: readonly string[];
}

export interface JourneyRecoveryDestinationState {
  readonly id: string;
  /** Marks a recovery target (for example a form or step) where traversal stops. */
  readonly destination?: boolean;
  /** Optional caller metadata; never inspected to infer intent. */
  readonly label?: string;
  readonly source?: JourneyRecoveryDestinationSource;
  readonly error?: JourneyRecoveryDestinationPolicy;
}

export interface JourneyRecoveryDestinationEdge {
  readonly from: string;
  readonly to: string;
  /** Only edges explicitly marked recovery: true are traversed for recovery actions. */
  readonly recovery?: boolean;
  /** Conditional edges establish possible, but not definite, reachability. */
  readonly conditional?: boolean;
}

export interface JourneyRecoveryDestinationFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly startStateId?: string;
  readonly states: readonly JourneyRecoveryDestinationState[];
  readonly edges: readonly JourneyRecoveryDestinationEdge[];
}

export interface JourneyRecoveryDestinationRevision {
  readonly flows: readonly JourneyRecoveryDestinationFlow[];
}

export type JourneyRecoveryDestinationViolation = 'wrong-destination' | 'lost-recovery';

export interface JourneyRecoveryDestinationFinding {
  readonly flowId: string;
  readonly errorStateId: string;
  readonly violation: JourneyRecoveryDestinationViolation;
  readonly destinationStateId?: string;
  readonly reachability: 'definite' | 'possible';
  readonly source?: JourneyRecoveryDestinationSource;
  readonly evidenceLevel: 'model_inferred';
}

export type JourneyRecoveryInconclusiveReason =
  | 'incomplete-flow'
  | 'missing-flow'
  | 'missing-start-state'
  | 'incomparable-policy'
  | 'no-allowed-destinations'
  | 'unreachable-error-state';

export interface JourneyRecoveryInconclusive {
  readonly flowId: string;
  readonly errorStateId?: string;
  readonly reason: JourneyRecoveryInconclusiveReason;
  readonly evidenceLevel: 'model_inferred';
}

export interface JourneyRecoveryDestinationResult {
  readonly version: typeof JOURNEY_RECOVERY_DESTINATION_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly JourneyRecoveryDestinationFinding[];
  readonly inconclusive: readonly JourneyRecoveryInconclusive[];
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

function validSource(value: unknown): value is JourneyRecoveryDestinationSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as JourneyRecoveryDestinationSource;
  return (
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function validateRevision(revision: JourneyRecoveryDestinationRevision): void {
  if (
    !revision ||
    typeof revision !== 'object' ||
    Array.isArray(revision) ||
    !Array.isArray(revision.flows) ||
    revision.flows.length > MAX_FLOWS
  ) {
    throw new Error('invalid normalized input');
  }
  const flowIds = new Set<string>();
  let totalStates = 0;
  let totalEdges = 0;
  let totalAllowed = 0;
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
    ) {
      throw new Error('invalid normalized input');
    }
    flowIds.add(flow.id);
    totalStates += flow.states.length;
    totalEdges += flow.edges.length;
    if (totalStates > MAX_STATES || totalEdges > MAX_EDGES) {
      throw new Error('invalid normalized input');
    }
    const stateIds = new Set<string>();
    for (const state of flow.states) {
      if (
        !state ||
        typeof state !== 'object' ||
        Array.isArray(state) ||
        !validId(state.id) ||
        stateIds.has(state.id) ||
        (state.destination !== undefined && typeof state.destination !== 'boolean') ||
        (state.label !== undefined && typeof state.label !== 'string') ||
        (state.source !== undefined && !validSource(state.source))
      ) {
        throw new Error('invalid normalized input');
      }
      stateIds.add(state.id);
      if (state.error !== undefined) {
        if (
          !state.error ||
          typeof state.error !== 'object' ||
          Array.isArray(state.error) ||
          !Array.isArray(state.error.allowedDestinations)
        ) {
          throw new Error('invalid normalized input');
        }
        totalAllowed += state.error.allowedDestinations.length;
        if (totalAllowed > MAX_ALLOWED_DESTINATIONS) {
          throw new Error('invalid normalized input');
        }
        const allowedSeen = new Set<string>();
        for (const destId of state.error.allowedDestinations) {
          if (!validId(destId) || allowedSeen.has(destId)) {
            throw new Error('invalid normalized input');
          }
          allowedSeen.add(destId);
        }
      }
    }
    if (flow.startStateId !== undefined && !validId(flow.startStateId)) {
      throw new Error('invalid normalized input');
    }
    for (const edge of flow.edges) {
      if (
        !edge ||
        typeof edge !== 'object' ||
        Array.isArray(edge) ||
        !validId(edge.from) ||
        !validId(edge.to) ||
        (edge.recovery !== undefined && typeof edge.recovery !== 'boolean') ||
        (edge.conditional !== undefined && typeof edge.conditional !== 'boolean')
      ) {
        throw new Error('invalid normalized input');
      }
    }
  }
}

function samePolicy(previous: readonly string[], head: readonly string[]): boolean {
  if (previous.length !== head.length) return false;
  const headSet = new Set(head);
  for (const id of previous) {
    if (!headSet.has(id)) return false;
  }
  return true;
}

function buildAdjacency(
  flow: JourneyRecoveryDestinationFlow,
  states: Map<string, JourneyRecoveryDestinationState>,
  recoveryOnly: boolean,
  includeConditional: boolean,
): Map<string, string[]> {
  const adjacency = new Map<string, string[]>();
  for (const edge of flow.edges) {
    if (!states.has(edge.from) || !states.has(edge.to)) continue;
    if (recoveryOnly && edge.recovery !== true) continue;
    if (!includeConditional && edge.conditional === true) continue;
    const next = adjacency.get(edge.from);
    if (next) next.push(edge.to);
    else adjacency.set(edge.from, [edge.to]);
  }
  return adjacency;
}

function reachableFromStart(
  flow: JourneyRecoveryDestinationFlow,
  states: Map<string, JourneyRecoveryDestinationState>,
): Set<string> {
  if (!flow.startStateId || !states.has(flow.startStateId)) return new Set();
  const adjacency = buildAdjacency(flow, states, false, true);
  const visited = new Set([flow.startStateId]);
  const queue = [flow.startStateId];
  for (let index = 0; index < queue.length; index++) {
    for (const next of adjacency.get(queue[index]!) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return visited;
}

interface RecoveryReachability {
  readonly allowed: Set<string>;
  readonly disallowed: Set<string>;
}

/**
 * Traverses only declared recovery edges from `errorStateId`, stops at the
 * first destination state on each path, and handles cycles safely.
 */
function traverseRecovery(
  flow: JourneyRecoveryDestinationFlow,
  states: Map<string, JourneyRecoveryDestinationState>,
  errorStateId: string,
  allowedSet: Set<string>,
  includeConditional: boolean,
): RecoveryReachability {
  const adjacency = buildAdjacency(flow, states, true, includeConditional);
  const visited = new Set<string>([errorStateId]);
  const queue: string[] = [errorStateId];
  const allowed = new Set<string>();
  const disallowed = new Set<string>();

  for (let index = 0; index < queue.length; index++) {
    const current = queue[index]!;
    if (current !== errorStateId) {
      const state = states.get(current)!;
      const isAllowed = allowedSet.has(current);
      if (isAllowed || state.destination === true) {
        if (isAllowed) allowed.add(current);
        else disallowed.add(current);
        // Stop at the first destination reached along this path.
        continue;
      }
    }
    for (const next of adjacency.get(current) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }

  return { allowed, disallowed };
}

/**
 * Compare explicitly identified error states and their caller-declared allowed
 * recovery destinations across two bounded, caller-normalized journey snapshots.
 * Reports only new violations under comparable policies as `model_inferred`.
 */
export function compareJourneyRecoveryDestinations(input: {
  readonly previous: JourneyRecoveryDestinationRevision;
  readonly head: JourneyRecoveryDestinationRevision;
}): JourneyRecoveryDestinationResult {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !input.previous ||
    !input.head
  ) {
    throw new Error('invalid normalized input');
  }
  validateRevision(input.previous);
  validateRevision(input.head);

  const previousById = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const headById = new Map(input.head.flows.map((flow) => [flow.id, flow]));
  const allFlowIds = new Set<string>([...previousById.keys(), ...headById.keys()]);

  const findings: JourneyRecoveryDestinationFinding[] = [];
  const inconclusive: JourneyRecoveryInconclusive[] = [];

  for (const flowId of [...allFlowIds].sort(compare)) {
    const previousFlow = previousById.get(flowId);
    const headFlow = headById.get(flowId);
    if (!previousFlow || !headFlow) {
      inconclusive.push({
        flowId,
        reason: 'missing-flow',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (previousFlow.status !== 'complete' || headFlow.status !== 'complete') {
      inconclusive.push({
        flowId,
        reason: 'incomplete-flow',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    const previousStates = new Map(previousFlow.states.map((state) => [state.id, state]));
    const headStates = new Map(headFlow.states.map((state) => [state.id, state]));
    if (
      !previousFlow.startStateId ||
      !headFlow.startStateId ||
      !previousStates.has(previousFlow.startStateId) ||
      !headStates.has(headFlow.startStateId)
    ) {
      inconclusive.push({
        flowId,
        reason: 'missing-start-state',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    const previousReachable = reachableFromStart(previousFlow, previousStates);
    const headReachable = reachableFromStart(headFlow, headStates);
    const errorStateIds = new Set<string>();
    for (const state of previousFlow.states) {
      if (state.error) errorStateIds.add(state.id);
    }
    for (const state of headFlow.states) {
      if (state.error) errorStateIds.add(state.id);
    }

    for (const errorStateId of [...errorStateIds].sort(compare)) {
      const previousState = previousStates.get(errorStateId);
      const headState = headStates.get(errorStateId);
      if (!previousState?.error || !headState?.error) {
        inconclusive.push({
          flowId,
          errorStateId,
          reason: 'incomparable-policy',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      if (
        previousState.error.allowedDestinations.length === 0 &&
        headState.error.allowedDestinations.length === 0
      ) {
        inconclusive.push({
          flowId,
          errorStateId,
          reason: 'no-allowed-destinations',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      if (
        !samePolicy(previousState.error.allowedDestinations, headState.error.allowedDestinations)
      ) {
        inconclusive.push({
          flowId,
          errorStateId,
          reason: 'incomparable-policy',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      if (!previousReachable.has(errorStateId) || !headReachable.has(errorStateId)) {
        inconclusive.push({
          flowId,
          errorStateId,
          reason: 'unreachable-error-state',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      const allowedSet = new Set(headState.error.allowedDestinations);
      const beforeDefinite = traverseRecovery(
        previousFlow,
        previousStates,
        errorStateId,
        allowedSet,
        false,
      );
      const beforePossible = traverseRecovery(
        previousFlow,
        previousStates,
        errorStateId,
        allowedSet,
        true,
      );
      const afterDefinite = traverseRecovery(headFlow, headStates, errorStateId, allowedSet, false);
      const afterPossible = traverseRecovery(headFlow, headStates, errorStateId, allowedSet, true);

      for (const destId of [...afterPossible.disallowed].sort(compare)) {
        if (beforePossible.disallowed.has(destId)) continue;
        findings.push({
          flowId,
          errorStateId,
          violation: 'wrong-destination',
          destinationStateId: destId,
          reachability: afterDefinite.disallowed.has(destId) ? 'definite' : 'possible',
          ...(headState.source ? { source: { ...headState.source } } : {}),
          evidenceLevel: 'model_inferred',
        });
      }

      const beforeHadRecovery =
        beforePossible.allowed.size > 0 || beforePossible.disallowed.size > 0;
      const afterHasRecovery = afterPossible.allowed.size > 0 || afterPossible.disallowed.size > 0;
      if (beforeHadRecovery && !afterHasRecovery) {
        const beforeHadDefinite =
          beforeDefinite.allowed.size > 0 || beforeDefinite.disallowed.size > 0;
        findings.push({
          flowId,
          errorStateId,
          violation: 'lost-recovery',
          reachability: beforeHadDefinite ? 'definite' : 'possible',
          ...(headState.source ? { source: { ...headState.source } } : {}),
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  findings.sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.errorStateId, b.errorStateId) ||
      compare(a.violation, b.violation) ||
      compare(a.destinationStateId ?? '', b.destinationStateId ?? ''),
  );
  inconclusive.sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.errorStateId ?? '', b.errorStateId ?? '') ||
      compare(a.reason, b.reason),
  );

  return {
    version: JOURNEY_RECOVERY_DESTINATION_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    inconclusive,
  };
}
