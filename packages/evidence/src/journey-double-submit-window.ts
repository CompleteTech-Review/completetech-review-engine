/** Offline comparison of normalized JourneyWise state graphs for newly reachable double-submit windows. */
export const JOURNEY_DOUBLE_SUBMIT_WINDOW_VERSION = '1.0.0';

export type JourneyDoubleSubmitControlAvailability = 'enabled' | 'disabled' | 'unknown';
export type JourneyDoubleSubmitPendingStatus = 'pending' | 'idle' | 'unknown';
export type JourneyDoubleSubmitTransitionKind = 'navigation' | 'submission' | 'completion';
export type JourneyDoubleSubmitOutcome = 'success' | 'failure';

export interface JourneyDoubleSubmitStateRef {
  readonly flowId: string;
  readonly state: string;
}

export interface JourneyDoubleSubmitTransition {
  readonly flowId: string;
  readonly sourceState: string;
  readonly destinationState: string;
  /** Opaque caller-assigned edge identifier used for deterministic tie-breaking. Never inferred as state. */
  readonly edgeId: string;
  /** Caller-declared transition kind. Never inferred from button labels or state names. */
  readonly kind: JourneyDoubleSubmitTransitionKind;
  /** Caller-declared operation identity. Required for submission and completion transitions. */
  readonly operationId?: string;
  /** Explicit availability of the submit control. Required for submission transitions. */
  readonly controlAvailability?: JourneyDoubleSubmitControlAvailability;
  /** Optional caller-declared outcome for completion transitions. */
  readonly outcome?: JourneyDoubleSubmitOutcome;
  /** Optional explicit pending status for the transition's operation (or all operations when omitted). */
  readonly pendingStatus?: JourneyDoubleSubmitPendingStatus;
}

export interface JourneyDoubleSubmitGraph {
  readonly complete: boolean;
  readonly starts: readonly JourneyDoubleSubmitStateRef[];
  readonly edges: readonly JourneyDoubleSubmitTransition[];
}

export interface JourneyDoubleSubmitWindowInput {
  /** Caller-declared operation identities to inspect for double-submit windows. */
  readonly operationIds: readonly string[];
  readonly before: JourneyDoubleSubmitGraph;
  readonly after: JourneyDoubleSubmitGraph;
  /** Optional upper bound on visited BFS states, capped at the default traversal limit. */
  readonly maxWalkStates?: number;
}

export interface JourneyDoubleSubmitWindowFinding {
  readonly code: 'double-submit-window';
  readonly flowId: string;
  readonly operationId: string;
  /** Shortest deterministic witness path from a start state through the first and repeated submissions. */
  readonly witness: readonly JourneyDoubleSubmitTransition[];
  /** Always false: static graph comparison does not claim a real duplicate transaction or execute a journey. */
  readonly duplicateTransactionConfirmed: false;
  readonly evidenceLevel: 'model_inferred';
}

export type JourneyDoubleSubmitWindowDiagnostic =
  | JourneyDoubleSubmitWindowFinding
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-graph' | 'traversal-limit-exceeded';
      readonly evidenceLevel: 'model_inferred';
    };

export interface JourneyDoubleSubmitWindowResult {
  readonly validatorVersion: typeof JOURNEY_DOUBLE_SUBMIT_WINDOW_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyDoubleSubmitWindowDiagnostic[];
}

const MAX_OPERATIONS = 500;
const MAX_STARTS = 2_000;
const MAX_EDGES = 5_000;
const MAX_LABEL_LENGTH = 128;
const DEFAULT_MAX_WALK_STATES = 100_000;

const CONTROL_VALUES = new Set<JourneyDoubleSubmitControlAvailability>([
  'enabled',
  'disabled',
  'unknown',
]);
const PENDING_VALUES = new Set<JourneyDoubleSubmitPendingStatus>(['pending', 'idle', 'unknown']);
const KIND_VALUES = new Set<JourneyDoubleSubmitTransitionKind>([
  'navigation',
  'submission',
  'completion',
]);
const OUTCOME_VALUES = new Set<JourneyDoubleSubmitOutcome>(['success', 'failure']);

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateLabel(value: unknown, errorMessage: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_LABEL_LENGTH ||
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

function nodeKey(flowId: string, state: string): string {
  return JSON.stringify([flowId, state]);
}

function compareEdges(a: JourneyDoubleSubmitTransition, b: JourneyDoubleSubmitTransition): number {
  return (
    compareStrings(a.flowId, b.flowId) ||
    compareStrings(a.sourceState, b.sourceState) ||
    compareStrings(a.edgeId, b.edgeId) ||
    compareStrings(a.destinationState, b.destinationState) ||
    compareStrings(a.kind, b.kind) ||
    compareStrings(a.operationId ?? '', b.operationId ?? '') ||
    compareStrings(a.controlAvailability ?? '', b.controlAvailability ?? '') ||
    compareStrings(a.outcome ?? '', b.outcome ?? '') ||
    compareStrings(a.pendingStatus ?? '', b.pendingStatus ?? '')
  );
}

interface NormalizedGraph {
  readonly complete: boolean;
  readonly flowIds: readonly string[];
  readonly startsByFlow: Map<string, readonly JourneyDoubleSubmitStateRef[]>;
  readonly adjacency: Map<string, readonly JourneyDoubleSubmitTransition[]>;
}

function normalizeGraph(value: JourneyDoubleSubmitGraph): NormalizedGraph {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.starts) ||
    !Array.isArray(value.edges)
  ) {
    throw new Error('invalid journey double-submit graph');
  }
  if (value.starts.length > MAX_STARTS || value.edges.length > MAX_EDGES) {
    throw new Error('invalid or oversized input');
  }

  const seenStarts = new Set<string>();
  const starts: JourneyDoubleSubmitStateRef[] = [];
  for (const item of value.starts) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('invalid journey double-submit start state');
    }
    const flowId = validateLabel(item.flowId, 'invalid journey double-submit start state');
    const state = validateLabel(item.state, 'invalid journey double-submit start state');
    const key = nodeKey(flowId, state);
    if (seenStarts.has(key)) {
      throw new Error('duplicate journey double-submit start state');
    }
    seenStarts.add(key);
    starts.push({ flowId, state });
  }
  starts.sort((a, b) => compareStrings(a.flowId, b.flowId) || compareStrings(a.state, b.state));

  const seenEdges = new Set<string>();
  const edges: JourneyDoubleSubmitTransition[] = [];
  for (const item of value.edges) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('invalid journey double-submit transition');
    }
    const flowId = validateLabel(item.flowId, 'invalid journey double-submit transition');
    const sourceState = validateLabel(item.sourceState, 'invalid journey double-submit transition');
    const destinationState = validateLabel(
      item.destinationState,
      'invalid journey double-submit transition',
    );
    const edgeId = validateLabel(item.edgeId, 'invalid journey double-submit transition');
    if (!KIND_VALUES.has(item.kind)) {
      throw new Error('invalid journey double-submit transition');
    }

    let operationId: string | undefined;
    if (item.operationId !== undefined) {
      operationId = validateLabel(item.operationId, 'invalid journey double-submit transition');
    }
    if ((item.kind === 'submission' || item.kind === 'completion') && operationId === undefined) {
      throw new Error('invalid journey double-submit transition');
    }

    let controlAvailability: JourneyDoubleSubmitControlAvailability | undefined;
    if (item.controlAvailability !== undefined) {
      if (!CONTROL_VALUES.has(item.controlAvailability)) {
        throw new Error('invalid journey double-submit transition');
      }
      controlAvailability = item.controlAvailability;
    }
    if (item.kind === 'submission' && controlAvailability === undefined) {
      throw new Error('invalid journey double-submit transition');
    }

    let outcome: JourneyDoubleSubmitOutcome | undefined;
    if (item.outcome !== undefined) {
      if (item.kind !== 'completion' || !OUTCOME_VALUES.has(item.outcome)) {
        throw new Error('invalid journey double-submit transition');
      }
      outcome = item.outcome;
    }

    let pendingStatus: JourneyDoubleSubmitPendingStatus | undefined;
    if (item.pendingStatus !== undefined) {
      if (!PENDING_VALUES.has(item.pendingStatus)) {
        throw new Error('invalid journey double-submit transition');
      }
      pendingStatus = item.pendingStatus;
    }

    const edge: JourneyDoubleSubmitTransition = {
      flowId,
      sourceState,
      destinationState,
      edgeId,
      kind: item.kind,
      ...(operationId !== undefined ? { operationId } : {}),
      ...(controlAvailability !== undefined ? { controlAvailability } : {}),
      ...(outcome !== undefined ? { outcome } : {}),
      ...(pendingStatus !== undefined ? { pendingStatus } : {}),
    };
    const identity = JSON.stringify([
      edge.flowId,
      edge.sourceState,
      edge.destinationState,
      edge.edgeId,
      edge.kind,
      edge.operationId ?? '',
      edge.controlAvailability ?? '',
      edge.outcome ?? '',
      edge.pendingStatus ?? '',
    ]);
    if (!seenEdges.has(identity)) {
      seenEdges.add(identity);
      edges.push(edge);
    }
  }
  edges.sort(compareEdges);

  const startsByFlow = new Map<string, JourneyDoubleSubmitStateRef[]>();
  const flowIdSet = new Set<string>();
  for (const start of starts) {
    flowIdSet.add(start.flowId);
    const list = startsByFlow.get(start.flowId) ?? [];
    list.push(start);
    startsByFlow.set(start.flowId, list);
  }

  const adjacency = new Map<string, JourneyDoubleSubmitTransition[]>();
  for (const edge of edges) {
    const key = nodeKey(edge.flowId, edge.sourceState);
    const list = adjacency.get(key) ?? [];
    list.push(edge);
    adjacency.set(key, list);
  }

  return {
    complete: value.complete,
    flowIds: [...flowIdSet].sort(compareStrings),
    startsByFlow,
    adjacency,
  };
}

function normalizeOperations(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    throw new Error('invalid journey double-submit operations');
  }
  if (value.length > MAX_OPERATIONS) {
    throw new Error('invalid or oversized input');
  }
  const seen = new Set<string>();
  for (const item of value) {
    const operationId = validateLabel(item, 'invalid journey double-submit operations');
    if (seen.has(operationId)) {
      throw new Error('duplicate journey double-submit operation');
    }
    seen.add(operationId);
  }
  return [...seen].sort(compareStrings);
}

function cloneTransition(edge: JourneyDoubleSubmitTransition): JourneyDoubleSubmitTransition {
  return { ...edge };
}

class TraversalLimitError extends Error {
  constructor() {
    super('journey traversal limit exceeded');
  }
}

interface SearchNode {
  readonly state: string;
  readonly pending: boolean;
  readonly previous?: SearchNode;
  readonly via?: JourneyDoubleSubmitTransition;
}

/**
 * Finds the shortest deterministic path from any declared start state in `flowId`
 * to a second submission of `operationId` while an earlier submission remains pending.
 * Only transitions with known pending status and known control availability are followed.
 */
function findDoubleSubmitWitness(
  graph: NormalizedGraph,
  flowId: string,
  operationId: string,
  budget: { remaining: number },
): JourneyDoubleSubmitTransition[] | undefined {
  const starts = graph.startsByFlow.get(flowId);
  if (!starts || starts.length === 0) {
    return undefined;
  }

  const queue: SearchNode[] = starts.map((start) => ({ state: start.state, pending: false }));
  const seen = new Set<string>();

  for (let index = 0; index < queue.length; index++) {
    if (--budget.remaining < 0) {
      throw new TraversalLimitError();
    }
    const current = queue[index]!;
    const visitKey = `${JSON.stringify(current.state)}:${current.pending ? '1' : '0'}`;
    if (seen.has(visitKey)) {
      continue;
    }
    seen.add(visitKey);

    const outgoing = graph.adjacency.get(nodeKey(flowId, current.state));
    if (!outgoing) {
      continue;
    }

    for (const edge of outgoing) {
      const appliesToOperation = edge.operationId === operationId;

      if (appliesToOperation) {
        // Never follow transitions whose pending status for the target operation is unknown.
        if (edge.pendingStatus === 'unknown') {
          continue;
        }

        if (edge.kind === 'submission') {
          // Only follow submission edges where control availability is explicitly known and enabled.
          if (edge.controlAvailability !== 'enabled') {
            continue;
          }
          if (current.pending) {
            const witness: JourneyDoubleSubmitTransition[] = [];
            let cursor: SearchNode | undefined = {
              state: edge.destinationState,
              pending: true,
              previous: current,
              via: edge,
            };
            while (cursor?.via) {
              witness.push(cloneTransition(cursor.via));
              cursor = cursor.previous;
            }
            return witness.reverse();
          }
          const nextPending = edge.pendingStatus !== 'idle';
          queue.push({
            state: edge.destinationState,
            pending: nextPending,
            previous: current,
            via: edge,
          });
          continue;
        }

        if (edge.kind === 'completion') {
          const nextPending = edge.pendingStatus === 'pending';
          queue.push({
            state: edge.destinationState,
            pending: nextPending,
            previous: current,
            via: edge,
          });
          continue;
        }
      }

      // A navigation edge with no operationId carrying unknown pending status makes pending status unknown.
      if (edge.operationId === undefined && edge.pendingStatus === 'unknown') {
        continue;
      }

      let nextPending = current.pending;
      if (
        edge.kind === 'navigation' &&
        (edge.operationId === undefined || edge.operationId === operationId) &&
        edge.pendingStatus
      ) {
        nextPending = edge.pendingStatus === 'pending';
      }

      queue.push({
        state: edge.destinationState,
        pending: nextPending,
        previous: current,
        via: edge,
      });
    }
  }

  return undefined;
}

/**
 * Compares normalized JourneyWise state graphs to identify newly reachable second submissions
 * of caller-declared operations while an earlier submission remains pending.
 */
export function compareJourneyDoubleSubmitWindows(
  input: JourneyDoubleSubmitWindowInput,
): JourneyDoubleSubmitWindowResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid input');
  }
  const operationIds = normalizeOperations(input.operationIds);
  const before = normalizeGraph(input.before);
  const after = normalizeGraph(input.after);

  let maxWalkStates = DEFAULT_MAX_WALK_STATES;
  if (input.maxWalkStates !== undefined) {
    if (
      typeof input.maxWalkStates !== 'number' ||
      !Number.isSafeInteger(input.maxWalkStates) ||
      input.maxWalkStates <= 0 ||
      input.maxWalkStates > DEFAULT_MAX_WALK_STATES
    ) {
      throw new Error('invalid traversal limit');
    }
    maxWalkStates = input.maxWalkStates;
  }

  const base = {
    validatorVersion:
      JOURNEY_DOUBLE_SUBMIT_WINDOW_VERSION as typeof JOURNEY_DOUBLE_SUBMIT_WINDOW_VERSION,
    evidenceLevel: 'model_inferred' as const,
  };

  if (!before.complete || !after.complete) {
    return {
      ...base,
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomplete-graph',
          evidenceLevel: 'model_inferred',
        },
      ],
    };
  }

  const budget = { remaining: maxWalkStates };
  const diagnostics: JourneyDoubleSubmitWindowFinding[] = [];

  try {
    for (const flowId of after.flowIds) {
      for (const operationId of operationIds) {
        const afterWitness = findDoubleSubmitWitness(after, flowId, operationId, budget);
        if (!afterWitness) {
          continue;
        }
        const beforeWitness = findDoubleSubmitWitness(before, flowId, operationId, budget);
        if (beforeWitness) {
          continue;
        }
        diagnostics.push({
          code: 'double-submit-window',
          flowId,
          operationId,
          witness: afterWitness,
          duplicateTransactionConfirmed: false,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  } catch (error) {
    if (error instanceof TraversalLimitError) {
      return {
        ...base,
        status: 'inconclusive',
        diagnostics: [
          {
            code: 'inconclusive',
            reason: 'traversal-limit-exceeded',
            evidenceLevel: 'model_inferred',
          },
        ],
      };
    }
    throw error;
  }

  return {
    ...base,
    status: 'complete',
    diagnostics,
  };
}
