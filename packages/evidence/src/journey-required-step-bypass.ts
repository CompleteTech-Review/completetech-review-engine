/** Offline comparison of normalized journey paths around caller-declared required steps. */
export const JOURNEY_REQUIRED_STEP_BYPASS_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_EDGES = 20_000;
const MAX_REFERENCES = 5_000;
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const validId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export interface JourneyRequiredStepSource {
  readonly path: string;
  readonly line: number;
}
export interface JourneyRequiredStepState {
  readonly id: string;
  readonly source?: JourneyRequiredStepSource;
}
export interface JourneyRequiredStepTransition {
  readonly from: string;
  readonly to: string;
  /** Unknown conditions make path claims inconclusive; known conditional edges remain possible. */
  readonly condition?: 'known' | 'unknown';
  readonly source?: JourneyRequiredStepSource;
}
export interface JourneyRequiredStepFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly startStateId?: string;
  readonly states: readonly JourneyRequiredStepState[];
  readonly edges: readonly JourneyRequiredStepTransition[];
}
export interface JourneyRequiredStepReference {
  readonly flowId: string;
  readonly stateId: string;
}
export interface JourneyRequiredStepBypassRevision {
  readonly flows: readonly JourneyRequiredStepFlow[];
}
export interface JourneyRequiredStepBypassTransition {
  readonly from: string;
  readonly to: string;
  readonly source?: JourneyRequiredStepSource;
}
export interface JourneyRequiredStepBypassFinding {
  readonly flowId: string;
  readonly requiredStepId: string;
  readonly terminalStateId: string;
  readonly classification: 'pre-existing' | 'new-reachability';
  readonly path: {
    readonly stateIds: readonly string[];
    readonly transitions: readonly JourneyRequiredStepBypassTransition[];
  };
  readonly evidenceLevel: 'model_inferred';
}

function validSource(value: unknown): value is JourneyRequiredStepSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as JourneyRequiredStepSource;
  return (
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function validateRevision(revision: JourneyRequiredStepBypassRevision): void {
  if (
    !revision ||
    typeof revision !== 'object' ||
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

function readReferences(
  values: readonly JourneyRequiredStepReference[],
): JourneyRequiredStepReference[] {
  if (!Array.isArray(values) || values.length > MAX_REFERENCES)
    throw new Error('invalid normalized input');
  const seen = new Set<string>();
  const refs = values.map((ref) => {
    if (!ref || typeof ref !== 'object' || !validId(ref.flowId) || !validId(ref.stateId))
      throw new Error('invalid normalized input');
    const identity = JSON.stringify([ref.flowId, ref.stateId]);
    if (seen.has(identity)) throw new Error('invalid normalized input');
    seen.add(identity);
    return { flowId: ref.flowId, stateId: ref.stateId };
  });
  return refs.sort((a, b) => compare(a.flowId, b.flowId) || compare(a.stateId, b.stateId));
}

type Witness =
  { stateIds: string[]; transitions: JourneyRequiredStepBypassTransition[] } | undefined;
function shortestBypass(
  flow: JourneyRequiredStepFlow,
  requiredStepId: string,
  terminalId: string,
): Witness {
  const states = new Set(flow.states.map(({ id }) => id));
  if (
    !flow.startStateId ||
    !states.has(flow.startStateId) ||
    !states.has(terminalId) ||
    flow.startStateId === requiredStepId
  )
    return undefined;
  const outgoing = new Map<string, JourneyRequiredStepTransition[]>();
  for (const edge of flow.edges) {
    if (
      !states.has(edge.from) ||
      !states.has(edge.to) ||
      edge.from === requiredStepId ||
      edge.to === requiredStepId
    )
      continue;
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge);
    outgoing.set(edge.from, list);
  }
  for (const list of outgoing.values())
    list.sort((a, b) => compare(a.to, b.to) || compare(a.from, b.from));
  const queue = [flow.startStateId];
  const previous = new Map<string, { from: string; edge: JourneyRequiredStepTransition }>();
  const visited = new Set(queue);
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i]!;
    if (current === terminalId) break;
    for (const edge of outgoing.get(current) ?? []) {
      if (visited.has(edge.to)) continue;
      visited.add(edge.to);
      previous.set(edge.to, { from: current, edge });
      queue.push(edge.to);
    }
  }
  if (!visited.has(terminalId)) return undefined;
  const stateIds = [terminalId];
  const transitions: JourneyRequiredStepBypassTransition[] = [];
  let current = terminalId;
  while (current !== flow.startStateId) {
    const step = previous.get(current)!;
    transitions.push({
      from: step.edge.from,
      to: step.edge.to,
      ...(step.edge.source ? { source: { ...step.edge.source } } : {}),
    });
    current = step.from;
    stateIds.push(current);
  }
  stateIds.reverse();
  transitions.reverse();
  return { stateIds, transitions };
}

/** Compare caller-bound revisions; only bypasses reachable in the head are returned. */
export function compareJourneyRequiredStepBypass(input: {
  readonly previous: JourneyRequiredStepBypassRevision;
  readonly head: JourneyRequiredStepBypassRevision;
  readonly requiredSteps: readonly JourneyRequiredStepReference[];
  readonly terminals: readonly JourneyRequiredStepReference[];
}) {
  if (!input || typeof input !== 'object') throw new Error('invalid normalized input');
  validateRevision(input.previous);
  validateRevision(input.head);
  const requiredSteps = readReferences(input.requiredSteps);
  const terminals = readReferences(input.terminals);
  const inconclusive = () => ({
    version: JOURNEY_REQUIRED_STEP_BYPASS_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
    findings: [] as JourneyRequiredStepBypassFinding[],
  });
  const terminalFlowIds = new Set(terminals.map((terminal) => terminal.flowId));
  if (
    !requiredSteps.length ||
    requiredSteps.some((required) => !terminalFlowIds.has(required.flowId))
  )
    return inconclusive();
  const previousById = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const headById = new Map(input.head.flows.map((flow) => [flow.id, flow]));
  const findings: JourneyRequiredStepBypassFinding[] = [];
  for (const required of requiredSteps) {
    const previousFlow = previousById.get(required.flowId);
    const headFlow = headById.get(required.flowId);
    if (
      !previousFlow ||
      !headFlow ||
      previousFlow.status !== 'complete' ||
      headFlow.status !== 'complete' ||
      previousFlow.edges.some((edge) => edge.condition === 'unknown') ||
      headFlow.edges.some((edge) => edge.condition === 'unknown') ||
      !previousFlow.startStateId ||
      !headFlow.startStateId ||
      !previousFlow.states.some((state) => state.id === required.stateId)
    )
      return inconclusive();
    for (const terminal of terminals) {
      if (terminal.flowId !== required.flowId) continue;
      if (
        !previousFlow.states.some((state) => state.id === terminal.stateId) ||
        !headFlow.states.some((state) => state.id === terminal.stateId)
      )
        return inconclusive();
      const headWitness = shortestBypass(headFlow, required.stateId, terminal.stateId);
      if (!headWitness) continue;
      const previousWitness = shortestBypass(previousFlow, required.stateId, terminal.stateId);
      findings.push({
        flowId: required.flowId,
        requiredStepId: required.stateId,
        terminalStateId: terminal.stateId,
        classification: previousWitness ? 'pre-existing' : 'new-reachability',
        path: headWitness,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  findings.sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.requiredStepId, b.requiredStepId) ||
      compare(a.terminalStateId, b.terminalStateId),
  );
  return {
    version: JOURNEY_REQUIRED_STEP_BYPASS_VERSION,
    status: 'complete' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [],
    findings,
  };
}
