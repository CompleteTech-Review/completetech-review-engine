/** Offline comparison of caller-normalized journey flow graphs. */
export const JOURNEY_DEAD_END_REGRESSION_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_EDGES = 20_000;

export interface JourneyDeadEndState {
  readonly id: string;
  readonly terminal: 'none' | 'success' | 'excluded';
}

export interface JourneyDeadEndEdge {
  readonly from: string;
  readonly action: string;
  readonly to: string;
}

export interface JourneyDeadEndFlow {
  readonly id: string;
  readonly complete: boolean;
  readonly entryStateId: string;
  readonly states: readonly JourneyDeadEndState[];
  readonly edges: readonly JourneyDeadEndEdge[];
}

export interface JourneyDeadEndRevision {
  readonly flows: readonly JourneyDeadEndFlow[];
}

export interface JourneyDeadEndFinding {
  readonly flowId: string;
  readonly stateId: string;
  readonly kind: 'newly-connected-orphan' | 'lost-last-action';
  readonly path: readonly JourneyDeadEndEdge[];
  readonly evidenceLevel: 'model_inferred';
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

function validate(revision: JourneyDeadEndRevision): void {
  if (
    !revision ||
    typeof revision !== 'object' ||
    !Array.isArray(revision.flows) ||
    revision.flows.length > MAX_FLOWS
  )
    throw new Error('invalid normalized input');
  const flowIds = new Set<string>();
  let statesCount = 0;
  let edgesCount = 0;
  for (const flow of revision.flows) {
    if (
      !flow ||
      typeof flow !== 'object' ||
      Array.isArray(flow) ||
      !validId(flow.id) ||
      flowIds.has(flow.id) ||
      typeof flow.complete !== 'boolean' ||
      !validId(flow.entryStateId) ||
      !Array.isArray(flow.states) ||
      !Array.isArray(flow.edges)
    )
      throw new Error('invalid normalized input');
    flowIds.add(flow.id);
    statesCount += flow.states.length;
    edgesCount += flow.edges.length;
    if (statesCount > MAX_STATES || edgesCount > MAX_EDGES)
      throw new Error('invalid normalized input');
    const ids = new Set<string>();
    for (const state of flow.states) {
      if (
        !state ||
        typeof state !== 'object' ||
        Array.isArray(state) ||
        !validId(state.id) ||
        ids.has(state.id) ||
        !['none', 'success', 'excluded'].includes(state.terminal)
      )
        throw new Error('invalid normalized input');
      ids.add(state.id);
    }
    if (!ids.has(flow.entryStateId)) throw new Error('invalid normalized input');
    for (const edge of flow.edges) {
      if (
        !edge ||
        typeof edge !== 'object' ||
        Array.isArray(edge) ||
        !validId(edge.from) ||
        !validId(edge.to) ||
        !validId(edge.action)
      )
        throw new Error('invalid normalized input');
    }
  }
}

function analyze(flow: JourneyDeadEndFlow) {
  const states = new Map(flow.states.map((state) => [state.id, state]));
  const outgoing = new Map<string, JourneyDeadEndEdge[]>();
  for (const edge of flow.edges) {
    // Dangling edges cannot connect declared states or count as usable actions.
    if (!states.has(edge.from) || !states.has(edge.to)) continue;
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge);
    outgoing.set(edge.from, list);
  }
  for (const list of outgoing.values())
    list.sort((a, b) => compare(a.action, b.action) || compare(a.to, b.to));
  const paths = new Map<string, JourneyDeadEndEdge[]>();
  paths.set(flow.entryStateId, []);
  const queue = [flow.entryStateId];
  for (let index = 0; index < queue.length; index++) {
    const source = queue[index]!;
    for (const edge of outgoing.get(source) ?? []) {
      if (paths.has(edge.to)) continue;
      paths.set(edge.to, [...paths.get(source)!, edge]);
      queue.push(edge.to);
    }
  }
  return { states, outgoing, paths };
}

/** Compares complete normalized revisions and returns stable shortest paths to new dead ends. */
export function compareJourneyDeadEndRegression(input: {
  readonly before: JourneyDeadEndRevision;
  readonly after: JourneyDeadEndRevision;
}) {
  if (!input || typeof input !== 'object') throw new Error('invalid normalized input');
  validate(input.before);
  validate(input.after);
  if (
    input.before.flows.some((flow) => !flow.complete) ||
    input.after.flows.some((flow) => !flow.complete)
  ) {
    return {
      version: JOURNEY_DEAD_END_REGRESSION_VERSION,
      status: 'inconclusive' as const,
      evidenceLevel: 'model_inferred' as const,
      findings: [] as JourneyDeadEndFinding[],
    };
  }
  const beforeFlows = new Map(input.before.flows.map((flow) => [flow.id, flow]));
  const findings: JourneyDeadEndFinding[] = [];
  for (const afterFlow of [...input.after.flows].sort((a, b) => compare(a.id, b.id))) {
    const beforeFlow = beforeFlows.get(afterFlow.id);
    if (!beforeFlow) continue;
    const before = analyze(beforeFlow);
    const after = analyze(afterFlow);
    for (const stateId of [...after.paths.keys()].sort(compare)) {
      const state = after.states.get(stateId)!;
      if (state.terminal !== 'none' || (after.outgoing.get(stateId)?.length ?? 0) !== 0) continue;
      const beforePath = before.paths.has(stateId);
      if (
        beforePath &&
        before.states.get(stateId)?.terminal === 'none' &&
        (before.outgoing.get(stateId)?.length ?? 0) === 0
      )
        continue;
      findings.push({
        flowId: afterFlow.id,
        stateId,
        kind: beforePath ? 'lost-last-action' : 'newly-connected-orphan',
        path: after.paths.get(stateId)!,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return {
    version: JOURNEY_DEAD_END_REGRESSION_VERSION,
    status: 'complete' as const,
    evidenceLevel: 'model_inferred' as const,
    findings,
  };
}
