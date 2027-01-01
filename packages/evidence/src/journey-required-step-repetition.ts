/** Offline comparison of minimum entries into caller-declared required steps on successful paths. */
export const JOURNEY_REQUIRED_STEP_REPETITION_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_EDGES = 20_000;
const MAX_STEPS = 5_000;
const MAX_SUCCESS_STATES = 5_000;
const MAX_TRAVERSAL_STEPS = 200_000;
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const validId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export interface JourneyRequiredStepRepetitionSource {
  readonly path: string;
  readonly line: number;
}

export interface JourneyRequiredStepRepetitionState {
  readonly id: string;
  readonly source?: JourneyRequiredStepRepetitionSource;
}

export interface JourneyRequiredStepRepetitionTransition {
  readonly from: string;
  readonly to: string;
  /** Unknown conditions make repetition claims inconclusive; known conditional edges remain possible. */
  readonly condition?: 'known' | 'unknown';
  readonly source?: JourneyRequiredStepRepetitionSource;
}

export interface JourneyRequiredStepRepetitionFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly startStateId?: string;
  readonly states: readonly JourneyRequiredStepRepetitionState[];
  readonly edges: readonly JourneyRequiredStepRepetitionTransition[];
}

export interface JourneyRequiredStepRepetitionRevision {
  readonly flows: readonly JourneyRequiredStepRepetitionFlow[];
}

export interface JourneyRequiredStepMembership {
  readonly flowId: string;
  readonly stepId: string;
  /** Caller-declared state IDs that belong to this required step. */
  readonly stateIds: readonly string[];
}

export interface JourneyRequiredStepSuccessState {
  readonly flowId: string;
  readonly stateId: string;
}

export interface JourneyRequiredStepRepetitionWitnessEdge {
  readonly from: string;
  readonly to: string;
  readonly entersStep: boolean;
  readonly source?: JourneyRequiredStepRepetitionSource;
}

export interface JourneyRequiredStepRepetitionFinding {
  readonly flowId: string;
  readonly stepId: string;
  readonly successStateId: string;
  readonly previousMinEntries: 1;
  readonly headMinEntries: number;
  readonly witness: {
    readonly stateIds: readonly string[];
    readonly transitions: readonly JourneyRequiredStepRepetitionWitnessEdge[];
    readonly entryStateIds: readonly string[];
  };
  readonly evidenceLevel: 'model_inferred';
}

export interface JourneyRequiredStepRepetitionDiagnostic {
  readonly code: 'inconclusive' | 'traversal_limit_exceeded';
}

export interface JourneyRequiredStepRepetitionResult {
  readonly version: typeof JOURNEY_REQUIRED_STEP_REPETITION_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyRequiredStepRepetitionDiagnostic[];
  readonly findings: readonly JourneyRequiredStepRepetitionFinding[];
}

interface ParentStep {
  readonly from: string;
  readonly edge: JourneyRequiredStepRepetitionTransition;
  readonly entersStep: boolean;
}

interface MinEntriesResult {
  readonly entries: number;
  readonly hops: number;
  readonly stateIds: readonly string[];
  readonly transitions: readonly JourneyRequiredStepRepetitionWitnessEdge[];
  readonly entryStateIds: readonly string[];
}

function validSource(value: unknown): value is JourneyRequiredStepRepetitionSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as JourneyRequiredStepRepetitionSource;
  return (
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function validateRevision(revision: JourneyRequiredStepRepetitionRevision): void {
  if (
    !revision ||
    typeof revision !== 'object' ||
    Array.isArray(revision) ||
    !Array.isArray(revision.flows) ||
    revision.flows.length > MAX_FLOWS
  )
    throw new Error('invalid normalized input');
  const flowIds = new Set<string>();
  let stateCount = 0;
  let edgeCount = 0;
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
    stateCount += flow.states.length;
    edgeCount += flow.edges.length;
    if (stateCount > MAX_STATES || edgeCount > MAX_EDGES)
      throw new Error('invalid normalized input');
    const states = new Set<string>();
    for (const state of flow.states) {
      if (
        !state ||
        typeof state !== 'object' ||
        Array.isArray(state) ||
        !validId(state.id) ||
        states.has(state.id) ||
        (state.source !== undefined && !validSource(state.source))
      )
        throw new Error('invalid normalized input');
      states.add(state.id);
    }
    if (
      flow.startStateId !== undefined &&
      (!validId(flow.startStateId) || !states.has(flow.startStateId))
    )
      throw new Error('invalid normalized input');
    const edges = new Set<string>();
    for (const edge of flow.edges) {
      if (
        !edge ||
        typeof edge !== 'object' ||
        Array.isArray(edge) ||
        !validId(edge.from) ||
        !validId(edge.to) ||
        (edge.condition !== undefined &&
          edge.condition !== 'known' &&
          edge.condition !== 'unknown') ||
        (edge.source !== undefined && !validSource(edge.source))
      )
        throw new Error('invalid normalized input');
      const key = JSON.stringify([edge.from, edge.to]);
      if (edges.has(key)) throw new Error('invalid normalized input');
      edges.add(key);
    }
  }
}

function readRequiredSteps(
  values: readonly JourneyRequiredStepMembership[],
): JourneyRequiredStepMembership[] {
  if (!Array.isArray(values) || values.length > MAX_STEPS)
    throw new Error('invalid normalized input');
  const seen = new Set<string>();
  const steps = values.map((step) => {
    if (
      !step ||
      typeof step !== 'object' ||
      Array.isArray(step) ||
      !validId(step.flowId) ||
      !validId(step.stepId) ||
      !Array.isArray(step.stateIds) ||
      step.stateIds.length === 0
    )
      throw new Error('invalid normalized input');
    const identity = JSON.stringify([step.flowId, step.stepId]);
    if (seen.has(identity)) throw new Error('invalid normalized input');
    seen.add(identity);
    const memberIds = new Set<string>();
    for (const stateId of step.stateIds) {
      if (!validId(stateId) || memberIds.has(stateId)) throw new Error('invalid normalized input');
      memberIds.add(stateId);
    }
    return {
      flowId: step.flowId,
      stepId: step.stepId,
      stateIds: [...memberIds].sort(compare),
    };
  });
  return steps.sort((a, b) => compare(a.flowId, b.flowId) || compare(a.stepId, b.stepId));
}

function readSuccessStates(
  values: readonly JourneyRequiredStepSuccessState[],
): JourneyRequiredStepSuccessState[] {
  if (!Array.isArray(values) || values.length > MAX_SUCCESS_STATES)
    throw new Error('invalid normalized input');
  const seen = new Set<string>();
  const states = values.map((entry) => {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      !validId(entry.flowId) ||
      !validId(entry.stateId)
    )
      throw new Error('invalid normalized input');
    const identity = JSON.stringify([entry.flowId, entry.stateId]);
    if (seen.has(identity)) throw new Error('invalid normalized input');
    seen.add(identity);
    return { flowId: entry.flowId, stateId: entry.stateId };
  });
  return states.sort((a, b) => compare(a.flowId, b.flowId) || compare(a.stateId, b.stateId));
}

function hasDanglingEdge(flow: JourneyRequiredStepRepetitionFlow): boolean {
  const states = new Set(flow.states.map((state) => state.id));
  return flow.edges.some((edge) => !states.has(edge.from) || !states.has(edge.to));
}

function buildOutgoing(
  flow: JourneyRequiredStepRepetitionFlow,
): Map<string, JourneyRequiredStepRepetitionTransition[]> {
  const outgoing = new Map<string, JourneyRequiredStepRepetitionTransition[]>();
  for (const edge of flow.edges) {
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge);
    outgoing.set(edge.from, list);
  }
  for (const list of outgoing.values()) {
    list.sort((a, b) => compare(a.to, b.to) || compare(a.from, b.from));
  }
  return outgoing;
}

function addCandidate(
  buckets: Map<number, Map<string, ParentStep>>,
  hops: number,
  nodeId: string,
  candidate: ParentStep,
): void {
  let layer = buckets.get(hops);
  if (!layer) {
    layer = new Map<string, ParentStep>();
    buckets.set(hops, layer);
  }
  const existing = layer.get(nodeId);
  if (!existing || compare(candidate.from, existing.from) < 0) {
    layer.set(nodeId, candidate);
  }
}

function reconstructWitness(
  parents: ReadonlyMap<string, ParentStep>,
  startStateId: string,
  targetStateId: string,
  startInStep: boolean,
): Omit<MinEntriesResult, 'entries' | 'hops'> {
  const stateIds = [targetStateId];
  const transitions: JourneyRequiredStepRepetitionWitnessEdge[] = [];
  const entryStateIds: string[] = [];
  let current = targetStateId;
  while (current !== startStateId) {
    const step = parents.get(current)!;
    transitions.push({
      from: step.edge.from,
      to: step.edge.to,
      entersStep: step.entersStep,
      ...(step.edge.source ? { source: { ...step.edge.source } } : {}),
    });
    if (step.entersStep) entryStateIds.push(step.edge.to);
    current = step.from;
    stateIds.push(current);
  }
  stateIds.reverse();
  transitions.reverse();
  entryStateIds.reverse();
  if (startInStep) entryStateIds.unshift(startStateId);
  return { stateIds, transitions, entryStateIds };
}

/**
 * Compute minimum entries into `stepStates` from `startStateId` to `successStateId`
 * using layered 0-1 BFS. Entering `stepStates` from outside costs 1; all other
 * transitions cost 0. Starting inside `stepStates` counts as an initial entry of 1.
 */
function findMinEntries(
  outgoing: ReadonlyMap<string, readonly JourneyRequiredStepRepetitionTransition[]>,
  startStateId: string,
  stepStates: ReadonlySet<string>,
  successStateId: string,
  budget: { remaining: number },
): MinEntriesResult | 'limit_exceeded' | undefined {
  const startInStep = stepStates.has(startStateId);
  let entries = startInStep ? 1 : 0;
  const settled = new Set<string>();
  const parents = new Map<string, ParentStep>();
  let currentBuckets = new Map<number, Map<string, ParentStep>>();
  currentBuckets.set(
    0,
    new Map<string, ParentStep>([
      [
        startStateId,
        {
          from: startStateId,
          edge: { from: startStateId, to: startStateId },
          entersStep: startInStep,
        },
      ],
    ]),
  );

  while (currentBuckets.size > 0) {
    const nextBuckets = new Map<number, Map<string, ParentStep>>();
    while (currentBuckets.size > 0) {
      let minHops = Number.POSITIVE_INFINITY;
      for (const hops of currentBuckets.keys()) {
        if (hops < minHops) minHops = hops;
      }
      const layer = currentBuckets.get(minHops)!;
      currentBuckets.delete(minHops);
      const nodeIds = [...layer.keys()].sort(compare);
      for (const nodeId of nodeIds) {
        if (settled.has(nodeId)) continue;
        if (budget.remaining <= 0) return 'limit_exceeded';
        budget.remaining -= 1;
        settled.add(nodeId);
        const parent = layer.get(nodeId)!;
        if (nodeId !== startStateId) parents.set(nodeId, parent);
        if (nodeId === successStateId) {
          return {
            entries,
            hops: minHops,
            ...reconstructWitness(parents, startStateId, successStateId, startInStep),
          };
        }
        const fromInStep = stepStates.has(nodeId);
        for (const edge of outgoing.get(nodeId) ?? []) {
          if (settled.has(edge.to)) continue;
          const entersStep = !fromInStep && stepStates.has(edge.to);
          const targetBuckets = entersStep ? nextBuckets : currentBuckets;
          addCandidate(targetBuckets, minHops + 1, edge.to, {
            from: nodeId,
            edge,
            entersStep,
          });
        }
      }
    }
    currentBuckets = nextBuckets;
    entries += 1;
  }

  return undefined;
}

/**
 * Compare caller-bound complete revisions for newly unavoidable repetition of
 * caller-declared required steps on successful paths (min entries increasing from 1 to > 1).
 */
export function compareJourneyRequiredStepRepetition(input: {
  readonly previous: JourneyRequiredStepRepetitionRevision;
  readonly head: JourneyRequiredStepRepetitionRevision;
  readonly requiredSteps: readonly JourneyRequiredStepMembership[];
  readonly successStates: readonly JourneyRequiredStepSuccessState[];
  readonly maxTraversalSteps?: number;
}): JourneyRequiredStepRepetitionResult {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  validateRevision(input.previous);
  validateRevision(input.head);
  const requiredSteps = readRequiredSteps(input.requiredSteps);
  const successStates = readSuccessStates(input.successStates);
  const maxTraversalSteps = input.maxTraversalSteps ?? MAX_TRAVERSAL_STEPS;
  if (
    !Number.isSafeInteger(maxTraversalSteps) ||
    maxTraversalSteps <= 0 ||
    maxTraversalSteps > MAX_TRAVERSAL_STEPS
  )
    throw new Error('invalid normalized input');

  const inconclusive = (
    code: JourneyRequiredStepRepetitionDiagnostic['code'] = 'inconclusive',
  ): JourneyRequiredStepRepetitionResult => ({
    version: JOURNEY_REQUIRED_STEP_REPETITION_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code }],
    findings: [],
  });

  const successFlowIds = new Set(successStates.map((entry) => entry.flowId));
  if (!requiredSteps.length || requiredSteps.some((step) => !successFlowIds.has(step.flowId)))
    return inconclusive();

  const previousById = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const headById = new Map(input.head.flows.map((flow) => [flow.id, flow]));
  const budget = { remaining: maxTraversalSteps };
  const outgoingCache = new Map<string, Map<string, JourneyRequiredStepRepetitionTransition[]>>();
  const getOutgoing = (prefix: string, flow: JourneyRequiredStepRepetitionFlow) => {
    const key = `${prefix}\0${flow.id}`;
    let map = outgoingCache.get(key);
    if (!map) {
      map = buildOutgoing(flow);
      outgoingCache.set(key, map);
    }
    return map;
  };

  const findings: JourneyRequiredStepRepetitionFinding[] = [];
  for (const step of requiredSteps) {
    const previousFlow = previousById.get(step.flowId);
    const headFlow = headById.get(step.flowId);
    if (
      !previousFlow ||
      !headFlow ||
      previousFlow.status !== 'complete' ||
      headFlow.status !== 'complete' ||
      !previousFlow.startStateId ||
      !headFlow.startStateId ||
      previousFlow.edges.some((edge) => edge.condition === 'unknown') ||
      headFlow.edges.some((edge) => edge.condition === 'unknown') ||
      hasDanglingEdge(previousFlow) ||
      hasDanglingEdge(headFlow)
    )
      return inconclusive();

    const stepStateSet = new Set(step.stateIds);
    const previousOutgoing = getOutgoing('prev', previousFlow);
    const headOutgoing = getOutgoing('head', headFlow);

    for (const success of successStates) {
      if (success.flowId !== step.flowId) continue;
      if (
        !previousFlow.states.some((state) => state.id === success.stateId) ||
        !headFlow.states.some((state) => state.id === success.stateId)
      )
        return inconclusive();

      const previousMin = findMinEntries(
        previousOutgoing,
        previousFlow.startStateId,
        stepStateSet,
        success.stateId,
        budget,
      );
      if (previousMin === 'limit_exceeded') return inconclusive('traversal_limit_exceeded');
      if (!previousMin || previousMin.entries !== 1) continue;

      const headMin = findMinEntries(
        headOutgoing,
        headFlow.startStateId,
        stepStateSet,
        success.stateId,
        budget,
      );
      if (headMin === 'limit_exceeded') return inconclusive('traversal_limit_exceeded');
      if (!headMin || headMin.entries <= 1) continue;

      findings.push({
        flowId: step.flowId,
        stepId: step.stepId,
        successStateId: success.stateId,
        previousMinEntries: 1,
        headMinEntries: headMin.entries,
        witness: {
          stateIds: headMin.stateIds,
          transitions: headMin.transitions,
          entryStateIds: headMin.entryStateIds,
        },
        evidenceLevel: 'model_inferred',
      });
    }
  }

  findings.sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.stepId, b.stepId) ||
      compare(a.successStateId, b.successStateId),
  );

  return {
    version: JOURNEY_REQUIRED_STEP_REPETITION_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics: [],
    findings,
  };
}
