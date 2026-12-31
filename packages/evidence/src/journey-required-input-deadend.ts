/** Offline comparison of normalized journey graphs for newly unreachable required action inputs. */
export const JOURNEY_REQUIRED_INPUT_DEADEND_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_EDGES = 20_000;
const MAX_ACTIONS = 20_000;
const MAX_FIELDS = 50_000;
const MAX_TRAVERSAL_STEPS = 200_000;

export interface JourneyRequiredInputSource {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}

export interface JourneyRequiredInputAction {
  readonly id: string;
  readonly requiredFields: readonly string[];
}

export interface JourneyRequiredInputState {
  readonly id: string;
  readonly providedFields?: readonly string[];
  readonly actions?: readonly JourneyRequiredInputAction[];
  readonly source?: JourneyRequiredInputSource;
}

export interface JourneyRequiredInputEdge {
  readonly from: string;
  readonly to: string;
  readonly clearedFields?: readonly string[];
  /** Conditional edges represent a possible route and are included in reachability. */
  readonly conditional?: boolean;
}

export interface JourneyRequiredInputFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly fieldInventoryStatus?: 'complete' | 'unknown';
  readonly startStateId?: string;
  readonly initialFields?: readonly string[];
  readonly states: readonly JourneyRequiredInputState[];
  readonly edges: readonly JourneyRequiredInputEdge[];
}

export interface JourneyRequiredInputRevision {
  readonly flows: readonly JourneyRequiredInputFlow[];
}

export interface JourneyRequiredInputDeadendFinding {
  readonly code: 'required-input-unreachable';
  readonly flowId: string;
  readonly stateId: string;
  readonly actionId: string;
  readonly field: string;
  /** Shortest state-ID path from startStateId to stateId in the head flow without the field. */
  readonly witnessPath: readonly string[];
  readonly source?: JourneyRequiredInputSource;
  readonly evidenceLevel: 'model_inferred';
}

export interface JourneyRequiredInputDeadendResult {
  readonly version: typeof JOURNEY_REQUIRED_INPUT_DEADEND_VERSION;
  readonly findings: readonly JourneyRequiredInputDeadendFinding[];
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

function validSource(value: unknown): value is JourneyRequiredInputSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as JourneyRequiredInputSource;
  return (
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0 &&
    (source.column === undefined || (Number.isSafeInteger(source.column) && source.column > 0))
  );
}

function validateFieldList(values: unknown, budget: { fields: number }): void {
  if (!Array.isArray(values)) throw new Error('invalid normalized input');
  budget.fields += values.length;
  if (budget.fields > MAX_FIELDS) throw new Error('invalid normalized input');
  const seen = new Set<string>();
  for (const field of values) {
    if (!validId(field) || seen.has(field)) throw new Error('invalid normalized input');
    seen.add(field);
  }
}

function validateRevision(revision: JourneyRequiredInputRevision): void {
  if (
    !revision ||
    typeof revision !== 'object' ||
    Array.isArray(revision) ||
    !Array.isArray(revision.flows) ||
    revision.flows.length > MAX_FLOWS
  )
    throw new Error('invalid normalized input');
  const flowIds = new Set<string>();
  let totalStates = 0;
  let totalEdges = 0;
  let totalActions = 0;
  const budget = { fields: 0 };

  for (const flow of revision.flows) {
    if (
      !flow ||
      typeof flow !== 'object' ||
      Array.isArray(flow) ||
      !validId(flow.id) ||
      flowIds.has(flow.id) ||
      !['complete', 'incomplete', 'ambiguous'].includes(flow.status) ||
      (flow.fieldInventoryStatus !== undefined &&
        flow.fieldInventoryStatus !== 'complete' &&
        flow.fieldInventoryStatus !== 'unknown') ||
      !Array.isArray(flow.states) ||
      !Array.isArray(flow.edges)
    )
      throw new Error('invalid normalized input');
    flowIds.add(flow.id);
    totalStates += flow.states.length;
    totalEdges += flow.edges.length;
    if (totalStates > MAX_STATES || totalEdges > MAX_EDGES)
      throw new Error('invalid normalized input');
    if (flow.startStateId !== undefined && !validId(flow.startStateId))
      throw new Error('invalid normalized input');
    if (flow.initialFields !== undefined) validateFieldList(flow.initialFields, budget);

    const stateIds = new Set<string>();
    for (const state of flow.states) {
      if (
        !state ||
        typeof state !== 'object' ||
        Array.isArray(state) ||
        !validId(state.id) ||
        stateIds.has(state.id) ||
        (state.source !== undefined && !validSource(state.source))
      )
        throw new Error('invalid normalized input');
      stateIds.add(state.id);
      if (state.providedFields !== undefined) validateFieldList(state.providedFields, budget);
      if (state.actions !== undefined) {
        if (!Array.isArray(state.actions)) throw new Error('invalid normalized input');
        totalActions += state.actions.length;
        if (totalActions > MAX_ACTIONS) throw new Error('invalid normalized input');
        const actionIds = new Set<string>();
        for (const action of state.actions) {
          if (
            !action ||
            typeof action !== 'object' ||
            Array.isArray(action) ||
            !validId(action.id) ||
            actionIds.has(action.id)
          )
            throw new Error('invalid normalized input');
          actionIds.add(action.id);
          validateFieldList(action.requiredFields, budget);
        }
      }
    }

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
      if (edge.clearedFields !== undefined) validateFieldList(edge.clearedFields, budget);
    }
  }
}

interface MissingProducer {
  readonly stateId: string;
  readonly actionId: string;
  readonly field: string;
  readonly witnessPath: readonly string[];
  readonly source?: JourneyRequiredInputSource;
}

interface FlowAnalysis {
  readonly missing: Map<string, MissingProducer>;
}

const findingKey = (stateId: string, actionId: string, field: string) =>
  JSON.stringify([stateId, actionId, field]);

function reconstructPath(
  predecessor: Map<string, string>,
  endKey: string,
  stateOf: Map<string, string>,
): string[] {
  const path: string[] = [];
  let cursor: string | undefined = endKey;
  while (cursor !== undefined) {
    path.push(stateOf.get(cursor)!);
    cursor = predecessor.get(cursor);
  }
  path.reverse();
  return path;
}

function analyzeFlow(flow: JourneyRequiredInputFlow): FlowAnalysis | undefined {
  const budget = { steps: 0 };
  if (flow.status !== 'complete' || flow.fieldInventoryStatus === 'unknown' || !flow.startStateId) {
    return undefined;
  }
  const states = new Map(flow.states.map((state) => [state.id, state]));
  if (!states.has(flow.startStateId)) return undefined;

  const outgoing = new Map<string, JourneyRequiredInputEdge[]>();
  for (const edge of flow.edges) {
    // Any unresolved edge could represent an unknown producer path, so avoid definite claims.
    if (!states.has(edge.from) || !states.has(edge.to)) return undefined;
    const list = outgoing.get(edge.from);
    if (list) list.push(edge);
    else outgoing.set(edge.from, [edge]);
  }
  for (const list of outgoing.values()) {
    list.sort((a, b) => compare(a.to, b.to));
  }

  // First determine reachable states independently of field state.
  const reachable = new Set<string>([flow.startStateId]);
  const reachableQueue = [flow.startStateId];
  for (let index = 0; index < reachableQueue.length; index++) {
    if (++budget.steps > MAX_TRAVERSAL_STEPS) {
      throw new Error(`journey traversal limit exceeded for flow ${flow.id}`);
    }
    const current = reachableQueue[index]!;
    for (const edge of outgoing.get(current) ?? []) {
      if (!reachable.has(edge.to)) {
        reachable.add(edge.to);
        reachableQueue.push(edge.to);
      }
    }
  }

  const requiredFields = new Set<string>();
  for (const stateId of reachable) {
    for (const action of states.get(stateId)!.actions ?? []) {
      for (const field of action.requiredFields) requiredFields.add(field);
    }
  }

  const initialSet = new Set(flow.initialFields ?? []);
  const providedByState = new Map<string, Set<string>>();
  for (const state of flow.states) {
    if (state.providedFields && state.providedFields.length > 0) {
      providedByState.set(state.id, new Set(state.providedFields));
    }
  }

  const missing = new Map<string, MissingProducer>();
  const sortedFields = [...requiredFields].sort(compare);

  for (const field of sortedFields) {
    const startHas =
      initialSet.has(field) || (providedByState.get(flow.startStateId)?.has(field) ?? false);
    const nodeKey = (id: string, has: boolean) => `${has ? '1' : '0'}:${id}`;
    const startKey = nodeKey(flow.startStateId, startHas);

    const visited = new Set<string>([startKey]);
    const predecessor = new Map<string, string>();
    const stateOf = new Map<string, string>([[startKey, flow.startStateId]]);
    const queue: Array<{ id: string; has: boolean; key: string }> = [
      { id: flow.startStateId, has: startHas, key: startKey },
    ];

    for (let index = 0; index < queue.length; index++) {
      if (++budget.steps > MAX_TRAVERSAL_STEPS) {
        throw new Error(`journey traversal limit exceeded for flow ${flow.id}`);
      }
      const current = queue[index]!;
      const edges = outgoing.get(current.id) ?? [];
      for (const edge of edges) {
        const clearsField = edge.clearedFields?.includes(field) ?? false;
        const providesField = providedByState.get(edge.to)?.has(field) ?? false;
        const nextHas = providesField || (!clearsField && current.has);
        const nextKey = nodeKey(edge.to, nextHas);
        if (!visited.has(nextKey)) {
          visited.add(nextKey);
          predecessor.set(nextKey, current.key);
          stateOf.set(nextKey, edge.to);
          queue.push({ id: edge.to, has: nextHas, key: nextKey });
        }
      }
    }

    for (const stateId of [...reachable].sort(compare)) {
      const state = states.get(stateId)!;
      if (!state.actions) continue;
      if (visited.has(nodeKey(stateId, true))) continue;
      const withoutKey = nodeKey(stateId, false);
      if (!visited.has(withoutKey)) continue;
      const witnessPath = reconstructPath(predecessor, withoutKey, stateOf);
      for (const action of state.actions) {
        if (!action.requiredFields.includes(field)) continue;
        missing.set(findingKey(stateId, action.id, field), {
          stateId,
          actionId: action.id,
          field,
          witnessPath,
          ...(state.source ? { source: { ...state.source } } : {}),
        });
      }
    }
  }

  return { missing };
}

/**
 * Compare complete normalized journey graphs and flag reachable actions that newly require
 * an input field which cannot be supplied on any path.
 */
export function compareJourneyRequiredInputDeadends(input: {
  readonly previous: JourneyRequiredInputRevision;
  readonly head: JourneyRequiredInputRevision;
}): JourneyRequiredInputDeadendResult {
  if (!input || typeof input !== 'object' || !input.previous || !input.head) {
    throw new Error('invalid normalized input');
  }
  validateRevision(input.previous);
  validateRevision(input.head);

  const previousById = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const findings: JourneyRequiredInputDeadendFinding[] = [];
  for (const headFlow of input.head.flows) {
    const previousFlow = previousById.get(headFlow.id);
    if (!previousFlow) continue;
    const before = analyzeFlow(previousFlow);
    const after = analyzeFlow(headFlow);
    if (!before || !after) continue;
    for (const [key, entry] of after.missing) {
      if (before.missing.has(key)) continue;
      findings.push({
        code: 'required-input-unreachable',
        flowId: headFlow.id,
        stateId: entry.stateId,
        actionId: entry.actionId,
        field: entry.field,
        witnessPath: entry.witnessPath,
        ...(entry.source ? { source: entry.source } : {}),
        evidenceLevel: 'model_inferred',
      });
    }
  }

  findings.sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.stateId, b.stateId) ||
      compare(a.actionId, b.actionId) ||
      compare(a.field, b.field),
  );

  return { version: JOURNEY_REQUIRED_INPUT_DEADEND_VERSION, findings };
}
