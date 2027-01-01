/** Detects newly reachable closed cyclic groups in normalized journey graphs. */
export const JOURNEY_TERMINAL_TRAPS_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_EDGES = 20_000;

export interface JourneyTrapSource {
  readonly path: string;
  readonly line: number;
}

export interface JourneyTrapState {
  readonly id: string;
  readonly terminal?: 'success' | 'excluded';
  readonly source?: JourneyTrapSource;
}

export interface JourneyTrapEdge {
  readonly from: string;
  readonly to: string;
  readonly trigger?: 'automatic' | 'user';
}

export interface JourneyTrapFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly startStateId?: string;
  readonly states: readonly JourneyTrapState[];
  readonly edges: readonly JourneyTrapEdge[];
}

export interface JourneyTrapRevision {
  readonly flows: readonly JourneyTrapFlow[];
}

export interface JourneyTrapFinding {
  readonly flowId: string;
  readonly entryStateId: string;
  readonly groupStateIds: readonly string[];
  readonly source?: JourneyTrapSource;
  readonly evidenceLevel: 'model_inferred';
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

function validSource(value: unknown): value is JourneyTrapSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as JourneyTrapSource;
  return (
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function validateRevision(revision: JourneyTrapRevision): void {
  if (!revision || !Array.isArray(revision.flows) || revision.flows.length > MAX_FLOWS)
    throw new Error('invalid normalized input');
  const flowIds = new Set<string>();
  let totalStates = 0;
  let totalEdges = 0;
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
    totalStates += flow.states.length;
    totalEdges += flow.edges.length;
    if (totalStates > MAX_STATES || totalEdges > MAX_EDGES)
      throw new Error('invalid normalized input');
    const states = new Set<string>();
    for (const state of flow.states) {
      if (
        !state ||
        typeof state !== 'object' ||
        Array.isArray(state) ||
        !validId(state.id) ||
        states.has(state.id) ||
        (state.terminal !== undefined &&
          state.terminal !== 'success' &&
          state.terminal !== 'excluded') ||
        (state.source !== undefined && !validSource(state.source))
      )
        throw new Error('invalid normalized input');
      states.add(state.id);
    }
    if (flow.startStateId !== undefined && !validId(flow.startStateId))
      throw new Error('invalid normalized input');
    for (const edge of flow.edges) {
      if (
        !edge ||
        typeof edge !== 'object' ||
        Array.isArray(edge) ||
        !validId(edge.from) ||
        !validId(edge.to) ||
        (edge.trigger !== undefined && edge.trigger !== 'automatic' && edge.trigger !== 'user')
      )
        throw new Error('invalid normalized input');
    }
  }
}

function analyze(flow: JourneyTrapFlow): string[][] | undefined {
  if (flow.status !== 'complete' || !flow.startStateId) return undefined;
  const stateById = new Map(flow.states.map((state) => [state.id, state]));
  if (!stateById.has(flow.startStateId)) return undefined;
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const edge of flow.edges) {
    if (!stateById.has(edge.from) || !stateById.has(edge.to)) continue;
    (outgoing.get(edge.from) ?? (outgoing.set(edge.from, []), outgoing.get(edge.from)!)).push(
      edge.to,
    );
    (incoming.get(edge.to) ?? (incoming.set(edge.to, []), incoming.get(edge.to)!)).push(edge.from);
  }
  const reachable = new Set([flow.startStateId]);
  const queue = [flow.startStateId];
  for (let index = 0; index < queue.length; index++) {
    for (const next of outgoing.get(queue[index]!) ?? []) {
      if (!reachable.has(next)) {
        reachable.add(next);
        queue.push(next);
      }
    }
  }

  // Iterative Kosaraju avoids recursion limits on caller-supplied graphs.
  const visited = new Set<string>();
  const finish: string[] = [];
  for (const root of [...reachable].sort(compare)) {
    if (visited.has(root)) continue;
    visited.add(root);
    const stack: Array<{ id: string; index: number; next: string[] }> = [
      {
        id: root,
        index: 0,
        next: [...(outgoing.get(root) ?? [])].filter((id) => reachable.has(id)).sort(compare),
      },
    ];
    while (stack.length) {
      const frame = stack[stack.length - 1]!;
      if (frame.index < frame.next.length) {
        const next = frame.next[frame.index++]!;
        if (!visited.has(next)) {
          visited.add(next);
          stack.push({
            id: next,
            index: 0,
            next: [...(outgoing.get(next) ?? [])].filter((id) => reachable.has(id)).sort(compare),
          });
        }
      } else {
        finish.push(frame.id);
        stack.pop();
      }
    }
  }
  const assigned = new Set<string>();
  const groups: string[][] = [];
  for (const root of finish.reverse()) {
    if (assigned.has(root)) continue;
    const group: string[] = [];
    const stack = [root];
    assigned.add(root);
    while (stack.length) {
      const id = stack.pop()!;
      group.push(id);
      for (const prior of incoming.get(id) ?? []) {
        if (reachable.has(prior) && !assigned.has(prior)) {
          assigned.add(prior);
          stack.push(prior);
        }
      }
    }
    group.sort(compare);
    const members = new Set(group);
    const cyclic = group.length > 1 || (outgoing.get(group[0]!) ?? []).includes(group[0]!);
    const closed = group.every((id) => (outgoing.get(id) ?? []).every((next) => members.has(next)));
    const hasTerminal = group.some((id) => stateById.get(id)?.terminal !== undefined);
    if (cyclic && closed && !hasTerminal) groups.push(group);
  }
  return groups.sort((a, b) => compare(a.join('\0'), b.join('\0')));
}

/** Compare complete, caller-normalized flow graphs by stable flow and state identity. */
export function compareJourneyTerminalTraps(input: {
  readonly previous: JourneyTrapRevision;
  readonly head: JourneyTrapRevision;
}): { readonly version: string; readonly findings: readonly JourneyTrapFinding[] } {
  if (!input || !input.previous || !input.head) throw new Error('invalid normalized input');
  validateRevision(input.previous);
  validateRevision(input.head);
  const previousById = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const findings: JourneyTrapFinding[] = [];
  for (const headFlow of input.head.flows) {
    const previousFlow = previousById.get(headFlow.id);
    if (!previousFlow) continue;
    const before = analyze(previousFlow);
    const after = analyze(headFlow);
    if (!before || !after) continue;
    const oldGroups = new Set(before.map((group) => JSON.stringify(group)));
    const headStates = new Map(headFlow.states.map((state) => [state.id, state]));
    const reachable = reachableFromStart(headFlow);
    for (const group of after) {
      if (oldGroups.has(JSON.stringify(group))) continue;
      const members = new Set(group);
      const entryCandidates = group.filter(
        (id) =>
          id === headFlow.startStateId ||
          incomingSources(headFlow, id).some((from) => !members.has(from) && reachable.has(from)),
      );
      const entryStateId = (entryCandidates.length ? entryCandidates : group)[0]!;
      const state = headStates.get(entryStateId)!;
      findings.push({
        flowId: headFlow.id,
        entryStateId,
        groupStateIds: [...group],
        ...(state.source ? { source: { ...state.source } } : {}),
        evidenceLevel: 'model_inferred',
      });
    }
  }
  findings.sort((a, b) => compare(a.flowId, b.flowId) || compare(a.entryStateId, b.entryStateId));
  return { version: JOURNEY_TERMINAL_TRAPS_VERSION, findings };
}

function incomingSources(flow: JourneyTrapFlow, stateId: string): string[] {
  const states = new Set(flow.states.map((state) => state.id));
  return flow.edges
    .filter((edge) => edge.to === stateId && states.has(edge.from))
    .map((edge) => edge.from);
}

function reachableFromStart(flow: JourneyTrapFlow): Set<string> {
  if (!flow.startStateId) return new Set();
  const states = new Set(flow.states.map((state) => state.id));
  const outgoing = new Map<string, string[]>();
  for (const edge of flow.edges) {
    if (!states.has(edge.from) || !states.has(edge.to)) continue;
    (outgoing.get(edge.from) ?? (outgoing.set(edge.from, []), outgoing.get(edge.from)!)).push(
      edge.to,
    );
  }
  const seen = new Set([flow.startStateId]);
  const queue = [flow.startStateId];
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index]!;
    for (const next of outgoing.get(id) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}
