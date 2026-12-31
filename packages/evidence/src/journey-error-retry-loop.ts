/** Offline comparison of user-triggered retry cycles that trap declared error states. */
export const JOURNEY_ERROR_RETRY_LOOP_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_TRANSITIONS = 20_000;

export interface JourneyErrorRetryState {
  readonly id: string;
  readonly classification?: 'error' | 'success' | 'safe_exit';
}

export interface JourneyErrorRetryTransition {
  readonly from: string;
  readonly to: string;
  readonly trigger: 'user' | 'automatic';
  readonly action: 'retry' | 'other';
}

export interface JourneyErrorRetryFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly startStateId?: string;
  readonly states: readonly JourneyErrorRetryState[];
  readonly transitions: readonly JourneyErrorRetryTransition[];
}

export interface JourneyErrorRetryRevision {
  readonly flows: readonly JourneyErrorRetryFlow[];
}

export interface JourneyErrorRetryLoopFinding {
  readonly flowId: string;
  readonly errorStateId: string;
  readonly cycleStateIds: readonly string[];
  readonly cycleWitness: readonly string[];
  readonly lostDestinations: readonly {
    readonly stateId: string;
    readonly classification: 'success' | 'safe_exit';
  }[];
  readonly evidenceLevel: 'model_inferred';
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

function validateRevision(revision: JourneyErrorRetryRevision): void {
  if (!revision || !Array.isArray(revision.flows) || revision.flows.length > MAX_FLOWS)
    throw new Error('invalid normalized input');
  const flowIds = new Set<string>();
  let stateCount = 0;
  let transitionCount = 0;
  for (const flow of revision.flows) {
    if (
      !flow ||
      typeof flow !== 'object' ||
      Array.isArray(flow) ||
      !validId(flow.id) ||
      flowIds.has(flow.id) ||
      !['complete', 'incomplete', 'ambiguous'].includes(flow.status) ||
      !Array.isArray(flow.states) ||
      !Array.isArray(flow.transitions)
    )
      throw new Error('invalid normalized input');
    flowIds.add(flow.id);
    stateCount += flow.states.length;
    transitionCount += flow.transitions.length;
    if (stateCount > MAX_STATES || transitionCount > MAX_TRANSITIONS)
      throw new Error('invalid normalized input');
    const stateIds = new Set<string>();
    for (const state of flow.states) {
      if (
        !state ||
        typeof state !== 'object' ||
        Array.isArray(state) ||
        !validId(state.id) ||
        stateIds.has(state.id) ||
        (state.classification !== undefined &&
          !['error', 'success', 'safe_exit'].includes(state.classification))
      )
        throw new Error('invalid normalized input');
      stateIds.add(state.id);
    }
    if (flow.startStateId !== undefined && !validId(flow.startStateId))
      throw new Error('invalid normalized input');
    for (const transition of flow.transitions) {
      if (
        !transition ||
        typeof transition !== 'object' ||
        Array.isArray(transition) ||
        !validId(transition.from) ||
        !validId(transition.to) ||
        !['user', 'automatic'].includes(transition.trigger) ||
        !['retry', 'other'].includes(transition.action)
      )
        throw new Error('invalid normalized input');
    }
  }
}

function graph(flow: JourneyErrorRetryFlow) {
  const states = new Map(flow.states.map((state) => [state.id, state]));
  const outgoing = new Map<string, string[]>();
  const retry = new Map<string, string[]>();
  for (const transition of flow.transitions) {
    if (!states.has(transition.from) || !states.has(transition.to)) continue;
    const next = outgoing.get(transition.from) ?? [];
    next.push(transition.to);
    outgoing.set(transition.from, next);
    if (transition.trigger === 'user' && transition.action === 'retry') {
      const retryNext = retry.get(transition.from) ?? [];
      retryNext.push(transition.to);
      retry.set(transition.from, retryNext);
    }
  }
  return { states, outgoing, retry };
}

function walk(seeds: Iterable<string>, outgoing: Map<string, string[]>): Set<string> {
  const visited = new Set(seeds);
  const queue = [...visited];
  for (let index = 0; index < queue.length; index++) {
    for (const next of outgoing.get(queue[index]!) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return visited;
}

function cycleWitness(ids: readonly string[], retry: Map<string, string[]>): string[] {
  const members = new Set(ids);
  const start = ids[0]!;
  const predecessor = new Map<string, string>();
  const visited = new Set([start]);
  const queue = [start];
  for (let index = 0; index < queue.length; index++) {
    const from = queue[index]!;
    for (const to of [...(retry.get(from) ?? [])].filter((id) => members.has(id)).sort(compare)) {
      if (to === start) {
        const path = [from];
        while (path[0] !== start) path.unshift(predecessor.get(path[0]!)!);
        return [...path, start];
      }
      if (!visited.has(to)) {
        visited.add(to);
        predecessor.set(to, from);
        queue.push(to);
      }
    }
  }
  throw new Error('invalid normalized input');
}

function retryCycles(flow: JourneyErrorRetryFlow, reachable: Set<string>) {
  const { states, retry } = graph(flow);
  const unseen = new Set([...reachable].filter((id) => states.has(id)));
  const result: string[][] = [];
  while (unseen.size) {
    const root = [...unseen].sort(compare)[0]!;
    // Mutual reachability on retry-only edges yields deterministic cyclic components.
    const forward = walk([root], retry);
    const reverse = new Map<string, string[]>();
    for (const [from, tos] of retry)
      for (const to of tos) {
        const next = reverse.get(to) ?? [];
        next.push(from);
        reverse.set(to, next);
      }
    const backward = walk([root], reverse);
    const component = [...forward].filter((id) => backward.has(id) && unseen.has(id)).sort(compare);
    for (const id of component) unseen.delete(id);
    if (component.length > 1 || retry.get(root)?.includes(root)) result.push(component);
  }
  return result;
}

/** Compare matched complete flows and report newly trapped user retry cycles. */
export function compareJourneyErrorRetryLoops(input: {
  readonly previous: JourneyErrorRetryRevision;
  readonly head: JourneyErrorRetryRevision;
}) {
  if (!input || !input.previous || !input.head) throw new Error('invalid normalized input');
  validateRevision(input.previous);
  validateRevision(input.head);
  const previousById = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const findings: JourneyErrorRetryLoopFinding[] = [];
  for (const headFlow of input.head.flows) {
    const previousFlow = previousById.get(headFlow.id);
    if (
      !previousFlow ||
      previousFlow.status !== 'complete' ||
      headFlow.status !== 'complete' ||
      !previousFlow.startStateId ||
      !headFlow.startStateId
    )
      continue;
    const before = graph(previousFlow);
    const after = graph(headFlow);
    if (!before.states.has(previousFlow.startStateId) || !after.states.has(headFlow.startStateId))
      continue;
    const beforeReachable = walk([previousFlow.startStateId], before.outgoing);
    const afterReachable = walk([headFlow.startStateId], after.outgoing);
    for (const cycleStateIds of retryCycles(headFlow, afterReachable)) {
      const witness = cycleWitness(cycleStateIds, after.retry);
      if (
        witness
          .slice(0, -1)
          .every((from, index) => before.retry.get(from)?.includes(witness[index + 1]!))
      )
        continue;
      const reachableFromCycle = walk(cycleStateIds, after.outgoing);
      const hasExit = [...reachableFromCycle].some((id) => {
        const kind = after.states.get(id)?.classification;
        return kind === 'success' || kind === 'safe_exit';
      });
      if (hasExit) continue;
      for (const errorStateId of cycleStateIds) {
        if (after.states.get(errorStateId)?.classification !== 'error') continue;
        const previousError = before.states.get(errorStateId);
        if (
          !previousError ||
          previousError.classification !== 'error' ||
          !beforeReachable.has(errorStateId)
        )
          continue;
        const formerlyReachable = walk([errorStateId], before.outgoing);
        const reachableFromCurrentError = walk([errorStateId], after.outgoing);
        const lostDestinations = [...formerlyReachable]
          .filter((id) => {
            const kind = before.states.get(id)?.classification;
            return (
              (kind === 'success' || kind === 'safe_exit') && !reachableFromCurrentError.has(id)
            );
          })
          .map((stateId) => ({
            stateId,
            classification: before.states.get(stateId)!.classification as 'success' | 'safe_exit',
          }))
          .sort((a, b) => compare(a.stateId, b.stateId));
        if (!lostDestinations.length) continue;
        findings.push({
          flowId: headFlow.id,
          errorStateId,
          cycleStateIds,
          cycleWitness: witness,
          lostDestinations,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  findings.sort((a, b) => compare(a.flowId, b.flowId) || compare(a.errorStateId, b.errorStateId));
  return { version: JOURNEY_ERROR_RETRY_LOOP_VERSION, findings };
}
