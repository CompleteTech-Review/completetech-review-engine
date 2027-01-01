/** Offline comparison for newly reachable repeats of completed journey actions. */
export const JOURNEY_TERMINAL_REENTRY_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_EDGES = 20_000;

export interface JourneyTerminalReentryState {
  readonly id: string;
}

export interface JourneyTerminalReentryEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly operationId: string;
  readonly actionId: string;
  readonly status: 'completed' | 'pending';
  /** True only for a submit action whose completion is the analysis anchor. */
  readonly submission?: boolean;
  /** A declared new session ends the search, including when it targets a repeat action. */
  readonly newSession?: boolean;
}

export interface JourneyTerminalReentryFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly states: readonly JourneyTerminalReentryState[];
  readonly edges: readonly JourneyTerminalReentryEdge[];
}

export interface JourneyTerminalReentryRevision {
  readonly flows: readonly JourneyTerminalReentryFlow[];
}

export interface JourneyTerminalReentryFinding {
  readonly flowId: string;
  readonly submissionEdgeId: string;
  readonly operationId: string;
  readonly actionId: string;
  /** Edge IDs from the original completed submission through its next same-action submission. */
  readonly witness: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

function validateRevision(revision: JourneyTerminalReentryRevision): void {
  if (!revision || !Array.isArray(revision.flows) || revision.flows.length > MAX_FLOWS)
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
        states.has(state.id)
      )
        throw new Error('invalid normalized input');
      states.add(state.id);
    }
    const edges = new Set<string>();
    for (const edge of flow.edges) {
      if (
        !edge ||
        typeof edge !== 'object' ||
        Array.isArray(edge) ||
        !validId(edge.id) ||
        edges.has(edge.id) ||
        !validId(edge.from) ||
        !validId(edge.to) ||
        !validId(edge.operationId) ||
        !validId(edge.actionId) ||
        !['completed', 'pending'].includes(edge.status) ||
        (edge.submission !== undefined && typeof edge.submission !== 'boolean') ||
        (edge.newSession !== undefined && typeof edge.newSession !== 'boolean')
      )
        throw new Error('invalid normalized input');
      edges.add(edge.id);
    }
  }
}

function analyze(flow: JourneyTerminalReentryFlow) {
  if (flow.status !== 'complete') return undefined;
  const states = new Set(flow.states.map(({ id }) => id));
  const outgoing = new Map<string, JourneyTerminalReentryEdge[]>();
  for (const edge of flow.edges) {
    if (!states.has(edge.from) || !states.has(edge.to)) continue;
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge);
    outgoing.set(edge.from, list);
  }
  for (const edges of outgoing.values()) edges.sort((a, b) => compare(a.id, b.id));

  const findings: JourneyTerminalReentryFinding[] = [];
  const submissions = flow.edges
    .filter(
      (edge) =>
        edge.submission &&
        edge.status === 'completed' &&
        states.has(edge.from) &&
        states.has(edge.to),
    )
    .sort(
      (a, b) =>
        compare(a.operationId, b.operationId) ||
        compare(a.actionId, b.actionId) ||
        compare(a.id, b.id),
    );
  for (const original of submissions) {
    const queue: Array<{ stateId: string; witness: string[] }> = [
      { stateId: original.to, witness: [] },
    ];
    const visited = new Set([original.to]);
    let found: string[] | undefined;
    for (let index = 0; index < queue.length && !found; index++) {
      const current = queue[index]!;
      for (const edge of outgoing.get(current.stateId) ?? []) {
        if (edge.newSession) continue;
        const witness = [...current.witness, edge.id];
        if (
          edge.submission &&
          edge.status === 'completed' &&
          edge.operationId === original.operationId &&
          edge.actionId === original.actionId
        ) {
          found = witness;
          break;
        }
        if (!visited.has(edge.to)) {
          visited.add(edge.to);
          queue.push({ stateId: edge.to, witness });
        }
      }
    }
    if (found)
      findings.push({
        flowId: flow.id,
        submissionEdgeId: original.id,
        operationId: original.operationId,
        actionId: original.actionId,
        witness: [original.id, ...found],
        evidenceLevel: 'model_inferred',
      });
  }
  return findings;
}

/** Report newly reachable repeats on matching, complete normalized flows. */
export function compareJourneyTerminalReentry(input: {
  readonly previous: JourneyTerminalReentryRevision;
  readonly head: JourneyTerminalReentryRevision;
}) {
  if (!input || !input.previous || !input.head) throw new Error('invalid normalized input');
  validateRevision(input.previous);
  validateRevision(input.head);
  const previousById = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const findings: JourneyTerminalReentryFinding[] = [];
  for (const flow of input.head.flows) {
    const previous = previousById.get(flow.id);
    if (!previous) continue;
    const before = analyze(previous);
    const after = analyze(flow);
    if (!before || !after) continue;
    const existing = new Set(before.map((finding) => finding.submissionEdgeId));
    findings.push(...after.filter((finding) => !existing.has(finding.submissionEdgeId)));
  }
  findings.sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.operationId, b.operationId) ||
      compare(a.actionId, b.actionId),
  );
  return { version: JOURNEY_TERMINAL_REENTRY_VERSION, findings };
}
