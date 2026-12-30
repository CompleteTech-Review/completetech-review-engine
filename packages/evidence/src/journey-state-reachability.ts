/** Compares caller-normalized journey state graphs without executing a browser. */
export const JOURNEY_STATE_REACHABILITY_VERSION = '1.0.0';

export interface JourneyStateSourceLocation {
  readonly path: string;
  readonly line: number;
  readonly column: number;
}
export interface JourneyState {
  readonly flowId: string;
  readonly id: string;
  readonly source: JourneyStateSourceLocation;
}
export interface JourneyStateEdge {
  readonly flowId: string;
  readonly from: string;
  readonly to: string;
}
export interface JourneyStateGraph {
  readonly complete: boolean;
  readonly states: readonly JourneyState[];
  readonly edges: readonly JourneyStateEdge[];
}
export interface JourneyStateReference {
  readonly flowId: string;
  readonly stateId: string;
}
export interface JourneyStateReachabilityInput {
  readonly before: JourneyStateGraph;
  readonly after: JourneyStateGraph;
  readonly entries: readonly JourneyStateReference[];
  readonly requiredDestinations: readonly JourneyStateReference[];
}
export type JourneyStateReachabilityDiagnostic =
  | {
      readonly code: 'destination-became-unreachable';
      readonly flowId: string;
      readonly entryStateId: string;
      readonly destinationStateId: string;
      readonly entrySource: JourneyStateSourceLocation;
      readonly destinationSource: JourneyStateSourceLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const STATE_LIMIT = 5_000;
const EDGE_LIMIT = 20_000;
const REFERENCE_LIMIT = 5_000;
const TRAVERSAL_LIMIT = 100_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const isIdentifier = (value: unknown): value is string =>
  typeof value === 'string' && IDENTIFIER.test(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const key = (flowId: string, stateId: string) => JSON.stringify([flowId, stateId]);
const validLocation = (value: JourneyStateSourceLocation): boolean =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  typeof value.path === 'string' &&
  value.path.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value.path) &&
  Number.isSafeInteger(value.line) &&
  value.line > 0 &&
  Number.isSafeInteger(value.column) &&
  value.column > 0;

function readGraph(value: JourneyStateGraph) {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.states) ||
    !Array.isArray(value.edges) ||
    value.states.length > STATE_LIMIT ||
    value.edges.length > EDGE_LIMIT
  )
    throw new Error('invalid or oversized journey state graph');
  const states = new Map<string, JourneyState>();
  for (const state of value.states) {
    if (
      !state ||
      typeof state !== 'object' ||
      !isIdentifier(state.flowId) ||
      !isIdentifier(state.id) ||
      !validLocation(state.source)
    )
      throw new Error('invalid journey state');
    const identity = key(state.flowId, state.id);
    if (states.has(identity)) throw new Error('duplicate journey state identity');
    states.set(identity, { flowId: state.flowId, id: state.id, source: { ...state.source } });
  }
  const adjacency = new Map<string, string[]>();
  const seenEdges = new Set<string>();
  let unresolved = false;
  for (const edge of value.edges) {
    if (
      !edge ||
      typeof edge !== 'object' ||
      !isIdentifier(edge.flowId) ||
      !isIdentifier(edge.from) ||
      !isIdentifier(edge.to)
    )
      throw new Error('invalid journey state edge');
    const from = key(edge.flowId, edge.from);
    const to = key(edge.flowId, edge.to);
    const identity = JSON.stringify([from, to]);
    if (seenEdges.has(identity)) throw new Error('duplicate journey state edge');
    seenEdges.add(identity);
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

function readReferences(values: readonly JourneyStateReference[]): JourneyStateReference[] {
  if (!Array.isArray(values) || values.length > REFERENCE_LIMIT)
    throw new Error('invalid or oversized journey state references');
  const unique = new Map<string, JourneyStateReference>();
  for (const value of values) {
    if (
      !value ||
      typeof value !== 'object' ||
      !isIdentifier(value.flowId) ||
      !isIdentifier(value.stateId)
    )
      throw new Error('invalid journey state reference');
    const identity = key(value.flowId, value.stateId);
    if (unique.has(identity)) throw new Error('duplicate journey state reference');
    unique.set(identity, { flowId: value.flowId, stateId: value.stateId });
  }
  return [...unique.values()].sort(
    (a, b) => compare(a.flowId, b.flowId) || compare(a.stateId, b.stateId),
  );
}

function reachable(
  adjacency: Map<string, string[]>,
  start: string,
  target: string,
  budget: { steps: number },
): boolean {
  const visited = new Set<string>([start]);
  const queue = [start];
  for (let next = 0; next < queue.length; next++) {
    if (++budget.steps > TRAVERSAL_LIMIT) throw new Error('traversal limit');
    const current = queue[next]!;
    if (current === target) return true;
    for (const child of adjacency.get(current) ?? []) {
      if (!visited.has(child)) {
        visited.add(child);
        queue.push(child);
      }
    }
  }
  return false;
}

/** Incomplete inventories, dangling edges, or unknown references prevent delta claims. */
export function compareJourneyStateReachability(input: JourneyStateReachabilityInput): {
  readonly validatorVersion: typeof JOURNEY_STATE_REACHABILITY_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyStateReachabilityDiagnostic[];
} {
  if (!input || typeof input !== 'object')
    throw new Error('invalid journey state reachability input');
  const before = readGraph(input.before);
  const after = readGraph(input.after);
  const entries = readReferences(input.entries);
  const destinations = readReferences(input.requiredDestinations);
  const inconclusive = () => ({
    validatorVersion:
      JOURNEY_STATE_REACHABILITY_VERSION as typeof JOURNEY_STATE_REACHABILITY_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  });
  if (!input.before.complete || !input.after.complete || before.unresolved || after.unresolved)
    return inconclusive();
  if (
    entries.some(
      (ref) =>
        !before.states.has(key(ref.flowId, ref.stateId)) ||
        !after.states.has(key(ref.flowId, ref.stateId)),
    )
  )
    return inconclusive();
  if (
    destinations.some(
      (ref) =>
        !before.states.has(key(ref.flowId, ref.stateId)) ||
        !after.states.has(key(ref.flowId, ref.stateId)),
    )
  )
    return inconclusive();

  const diagnostics: JourneyStateReachabilityDiagnostic[] = [];
  const budget = { steps: 0 };
  try {
    for (const entry of entries) {
      const entryKey = key(entry.flowId, entry.stateId);
      for (const destination of destinations) {
        if (entry.flowId !== destination.flowId) continue;
        const destinationKey = key(destination.flowId, destination.stateId);
        if (
          reachable(before.adjacency, entryKey, destinationKey, budget) &&
          !reachable(after.adjacency, entryKey, destinationKey, budget)
        ) {
          diagnostics.push({
            code: 'destination-became-unreachable',
            flowId: entry.flowId,
            entryStateId: entry.stateId,
            destinationStateId: destination.stateId,
            entrySource: before.states.get(entryKey)!.source,
            destinationSource: before.states.get(destinationKey)!.source,
            evidenceLevel: 'model_inferred',
          });
        }
      }
    }
  } catch {
    return inconclusive();
  }
  diagnostics.sort((a, b) =>
    a.code === 'inconclusive' || b.code === 'inconclusive'
      ? 0
      : compare(a.flowId, b.flowId) ||
        compare(a.entryStateId, b.entryStateId) ||
        compare(a.destinationStateId, b.destinationStateId),
  );
  return {
    validatorVersion: JOURNEY_STATE_REACHABILITY_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
