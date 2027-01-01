/** Offline comparison of caller-declared mutually exclusive journey states. */
export const JOURNEY_EXCLUSIVE_BRANCH_REENTRY_VERSION = '1.0.0';

import type {
  JourneyStateGraph,
  JourneyStateReference,
  JourneyStateSourceLocation,
} from './journey-state-reachability.js';

const STATE_LIMIT = 5_000;
const EDGE_LIMIT = 20_000;
const REFERENCE_LIMIT = 5_000;
const TRAVERSAL_LIMIT = 100_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const validId = (value: unknown): value is string =>
  typeof value === 'string' && IDENTIFIER.test(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const key = (flowId: string, stateId: string) => JSON.stringify([flowId, stateId]);

export interface JourneyExclusiveBranchPair {
  readonly flowId: string;
  readonly firstStateId: string;
  readonly secondStateId: string;
}
export interface JourneyExclusiveBranchReentryInput {
  readonly before: JourneyStateGraph;
  readonly after: JourneyStateGraph;
  readonly entries: readonly JourneyStateReference[];
  readonly exclusivePairs: readonly JourneyExclusiveBranchPair[];
  /** Entering one of these states clears prior exclusive-state visits. */
  readonly resetStates: readonly JourneyStateReference[];
}
export interface JourneyExclusiveBranchWitnessTransition {
  readonly from: string;
  readonly to: string;
  readonly source?: JourneyStateSourceLocation;
}
export type JourneyExclusiveBranchReentryDiagnostic =
  | {
      readonly code: 'exclusive-branch-reentry';
      readonly flowId: string;
      readonly entryStateId: string;
      readonly firstStateId: string;
      readonly secondStateId: string;
      readonly visitOrder: readonly [string, string];
      readonly stateIds: readonly string[];
      readonly transitions: readonly JourneyExclusiveBranchWitnessTransition[];
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };
export interface JourneyExclusiveBranchReentryResult {
  readonly validatorVersion: typeof JOURNEY_EXCLUSIVE_BRANCH_REENTRY_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyExclusiveBranchReentryDiagnostic[];
}

function graphData(graph: JourneyStateGraph) {
  if (
    !graph ||
    typeof graph !== 'object' ||
    typeof graph.complete !== 'boolean' ||
    !Array.isArray(graph.states) ||
    !Array.isArray(graph.edges) ||
    graph.states.length > STATE_LIMIT ||
    graph.edges.length > EDGE_LIMIT
  )
    throw new Error('invalid or oversized journey state graph');
  const states = new Map<string, JourneyStateGraph['states'][number]>();
  for (const state of graph.states) {
    if (
      !state ||
      !validId(state.flowId) ||
      !validId(state.id) ||
      !state.source ||
      typeof state.source.path !== 'string' ||
      !Number.isSafeInteger(state.source.line) ||
      state.source.line < 1 ||
      !Number.isSafeInteger(state.source.column) ||
      state.source.column < 1
    )
      throw new Error('invalid journey state');
    const identity = key(state.flowId, state.id);
    if (states.has(identity)) throw new Error('duplicate journey state identity');
    states.set(identity, { ...state, source: { ...state.source } });
  }
  const adjacency = new Map<string, string[]>();
  const seen = new Set<string>();
  let unresolved = false;
  for (const edge of graph.edges) {
    if (!edge || !validId(edge.flowId) || !validId(edge.from) || !validId(edge.to))
      throw new Error('invalid journey state edge');
    const from = key(edge.flowId, edge.from);
    const to = key(edge.flowId, edge.to);
    const identity = JSON.stringify([from, to]);
    if (seen.has(identity)) throw new Error('duplicate journey state edge');
    seen.add(identity);
    if (!states.has(from) || !states.has(to)) {
      unresolved = true;
      continue;
    }
    const children = adjacency.get(from) ?? [];
    children.push(to);
    adjacency.set(from, children);
  }
  for (const children of adjacency.values()) children.sort(compare);
  return { states, adjacency, unresolved };
}

function references(values: readonly JourneyStateReference[]): JourneyStateReference[] {
  if (!Array.isArray(values) || values.length > REFERENCE_LIMIT)
    throw new Error('invalid or oversized journey state references');
  const seen = new Set<string>();
  const result = values.map((ref) => {
    if (!ref || !validId(ref.flowId) || !validId(ref.stateId))
      throw new Error('invalid journey state reference');
    const identity = key(ref.flowId, ref.stateId);
    if (seen.has(identity)) throw new Error('duplicate journey state reference');
    seen.add(identity);
    return { flowId: ref.flowId, stateId: ref.stateId };
  });
  return result.sort((a, b) => compare(a.flowId, b.flowId) || compare(a.stateId, b.stateId));
}

function witness(
  data: ReturnType<typeof graphData>,
  entry: JourneyStateReference,
  first: JourneyStateReference,
  second: JourneyStateReference,
  resets: Set<string>,
  budget: { steps: number },
):
  | {
      stateIds: string[];
      transitions: JourneyExclusiveBranchWitnessTransition[];
      order: [string, string];
    }
  | undefined {
  const initial = key(entry.flowId, entry.stateId);
  const a = key(first.flowId, first.stateId);
  const b = key(second.flowId, second.stateId);
  const initialFlags = resets.has(initial) ? [false, false] : [initial === a, initial === b];
  type Node = { id: string; seenA: boolean; seenB: boolean; prev?: number };
  const nodes: Node[] = [{ id: initial, seenA: initialFlags[0]!, seenB: initialFlags[1]! }];
  const visited = new Set([JSON.stringify([initial, ...initialFlags])]);
  for (let index = 0; index < nodes.length; index++) {
    if (++budget.steps > TRAVERSAL_LIMIT) throw new Error('traversal limit');
    const node = nodes[index]!;
    if (node.seenA && node.seenB) {
      const chain: number[] = [];
      for (
        let current: number | undefined = index;
        current !== undefined;
        current = nodes[current]!.prev
      )
        chain.push(current);
      chain.reverse();
      const stateIds = chain.map((i) => data.states.get(nodes[i]!.id)!.id);
      const transitions = chain.slice(1).map((i, j) => {
        const from = data.states.get(nodes[chain[j]!]!.id)!;
        const to = data.states.get(nodes[i]!.id)!;
        return { from: from.id, to: to.id, source: to.source };
      });
      const firstIndex = stateIds.findIndex(
        (id, i) => id === first.stateId && nodes[chain[i]!]!.id === a,
      );
      const secondIndex = stateIds.findIndex(
        (id, i) => id === second.stateId && nodes[chain[i]!]!.id === b,
      );
      return {
        stateIds,
        transitions,
        order:
          firstIndex < secondIndex
            ? [first.stateId, second.stateId]
            : [second.stateId, first.stateId],
      };
    }
    for (const child of data.adjacency.get(node.id) ?? []) {
      const reset = resets.has(child);
      const nextA = !reset && (node.seenA || child === a);
      const nextB = !reset && (node.seenB || child === b);
      const identity = JSON.stringify([child, nextA, nextB]);
      if (visited.has(identity)) continue;
      visited.add(identity);
      nodes.push({ id: child, seenA: nextA, seenB: nextB, prev: index });
    }
  }
  return undefined;
}

/** Reports newly reachable paths that visit both declared exclusive states without an intervening reset. */
export function compareJourneyExclusiveBranchReentry(
  input: JourneyExclusiveBranchReentryInput,
): JourneyExclusiveBranchReentryResult {
  if (!input || typeof input !== 'object')
    throw new Error('invalid journey exclusive branch input');
  const before = graphData(input.before);
  const after = graphData(input.after);
  const entries = references(input.entries);
  const resets = references(input.resetStates);
  if (!Array.isArray(input.exclusivePairs) || input.exclusivePairs.length > REFERENCE_LIMIT)
    throw new Error('invalid or oversized exclusive pairs');
  const pairs = input.exclusivePairs
    .map((pair) => {
      if (
        !pair ||
        !validId(pair.flowId) ||
        !validId(pair.firstStateId) ||
        !validId(pair.secondStateId) ||
        pair.firstStateId === pair.secondStateId
      )
        throw new Error('invalid exclusive pair');
      return { ...pair };
    })
    .sort(
      (x, y) =>
        compare(x.flowId, y.flowId) ||
        compare(x.firstStateId, y.firstStateId) ||
        compare(x.secondStateId, y.secondStateId),
    );
  const inconclusive = (): JourneyExclusiveBranchReentryResult => ({
    validatorVersion: JOURNEY_EXCLUSIVE_BRANCH_REENTRY_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive' }],
  });
  if (!input.before.complete || !input.after.complete || before.unresolved || after.unresolved)
    return inconclusive();
  if (
    entries.some(
      (ref) =>
        !before.states.has(key(ref.flowId, ref.stateId)) ||
        !after.states.has(key(ref.flowId, ref.stateId)),
    ) ||
    resets.some((ref) => !after.states.has(key(ref.flowId, ref.stateId)))
  )
    return inconclusive();
  for (const pair of pairs) {
    if (
      !after.states.has(key(pair.flowId, pair.firstStateId)) ||
      !after.states.has(key(pair.flowId, pair.secondStateId))
    )
      return inconclusive();
  }
  const resetKeys = new Set(resets.map((ref) => key(ref.flowId, ref.stateId)));
  const diagnostics: JourneyExclusiveBranchReentryDiagnostic[] = [];
  const budget = { steps: 0 };
  try {
    for (const entry of entries)
      for (const pair of pairs) {
        if (entry.flowId !== pair.flowId) continue;
        const first = { flowId: pair.flowId, stateId: pair.firstStateId };
        const second = { flowId: pair.flowId, stateId: pair.secondStateId };
        const current = witness(after, entry, first, second, resetKeys, budget);
        if (!current) continue;
        const existed =
          before.states.has(key(first.flowId, first.stateId)) &&
          before.states.has(key(second.flowId, second.stateId)) &&
          witness(before, entry, first, second, resetKeys, budget);
        if (existed) continue;
        diagnostics.push({
          code: 'exclusive-branch-reentry',
          flowId: pair.flowId,
          entryStateId: entry.stateId,
          firstStateId: pair.firstStateId,
          secondStateId: pair.secondStateId,
          visitOrder: current.order,
          stateIds: current.stateIds,
          transitions: current.transitions,
          evidenceLevel: 'model_inferred',
        });
      }
  } catch {
    return inconclusive();
  }
  return {
    validatorVersion: JOURNEY_EXCLUSIVE_BRANCH_REENTRY_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
