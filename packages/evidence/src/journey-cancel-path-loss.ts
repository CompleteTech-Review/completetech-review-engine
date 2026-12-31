/** Offline comparison of cancellation exits that now require a commit action. */
export const JOURNEY_CANCEL_PATH_LOSS_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_EDGES = 20_000;

export interface JourneyCancelSource {
  readonly path: string;
  readonly line: number;
}

export interface JourneyCancelState {
  readonly id: string;
  readonly source?: JourneyCancelSource;
}

export interface JourneyCancelEdge {
  readonly from: string;
  readonly to: string;
  /** Only explicitly classified commit actions are excluded from cancellation paths. */
  readonly action?: 'commit' | 'non_commit' | 'unknown';
  /** Conditional edges represent possible routes and are included in reachability. */
  readonly conditional?: boolean;
  readonly source?: JourneyCancelSource;
}

export interface JourneyCancelAllowance {
  readonly stateId: string;
  readonly destinationStateIds: readonly string[];
}

export interface JourneyCancelFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly startStateId?: string;
  readonly states: readonly JourneyCancelState[];
  readonly edges: readonly JourneyCancelEdge[];
  readonly cancellations: readonly JourneyCancelAllowance[];
}

export interface JourneyCancelRevision {
  readonly flows: readonly JourneyCancelFlow[];
}

export interface JourneyCancelPathLossFinding {
  readonly flowId: string;
  readonly stateId: string;
  readonly destinationStateId: string;
  readonly source?: JourneyCancelSource;
  readonly destinationSource?: JourneyCancelSource;
  readonly commitRouteSources: readonly JourneyCancelSource[];
  readonly evidenceLevel: 'model_inferred';
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

function validSource(value: unknown): value is JourneyCancelSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as JourneyCancelSource;
  return (
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function validateRevision(revision: JourneyCancelRevision): void {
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
      !Array.isArray(flow.edges) ||
      !Array.isArray(flow.cancellations)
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
        (edge.action !== undefined && !['commit', 'non_commit', 'unknown'].includes(edge.action)) ||
        (edge.conditional !== undefined && typeof edge.conditional !== 'boolean') ||
        (edge.source !== undefined && !validSource(edge.source))
      )
        throw new Error('invalid normalized input');
    }
    const allowances = new Set<string>();
    for (const allowance of flow.cancellations) {
      if (
        !allowance ||
        typeof allowance !== 'object' ||
        Array.isArray(allowance) ||
        !validId(allowance.stateId) ||
        !Array.isArray(allowance.destinationStateIds) ||
        allowance.destinationStateIds.some((id: unknown) => !validId(id)) ||
        allowances.has(allowance.stateId)
      )
        throw new Error('invalid normalized input');
      allowances.add(allowance.stateId);
    }
  }
}

function graph(flow: JourneyCancelFlow, withoutCommit: boolean) {
  const ids = new Set(flow.states.map(({ id }) => id));
  const outgoing = new Map<string, string[]>();
  const incomingEdges = new Map<string, Array<{ from: string; edge: JourneyCancelEdge }>>();
  for (const edge of flow.edges) {
    if (!ids.has(edge.from) || !ids.has(edge.to) || (withoutCommit && edge.action === 'commit'))
      continue;
    outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge.to]);
    incomingEdges.set(edge.to, [...(incomingEdges.get(edge.to) ?? []), { from: edge.from, edge }]);
  }
  return { ids, outgoing, incomingEdges };
}

function walk(seeds: Iterable<string>, outgoing: Map<string, string[]>): Set<string> {
  const visited = new Set(seeds);
  const queue = [...visited];
  for (let i = 0; i < queue.length; i++) {
    for (const next of outgoing.get(queue[i]!) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return visited;
}

/** Compare matching, complete normalized flows without enumerating paths. */
export function compareJourneyCancelPathLoss(input: {
  readonly previous: JourneyCancelRevision;
  readonly head: JourneyCancelRevision;
}) {
  if (!input || !input.previous || !input.head) throw new Error('invalid normalized input');
  validateRevision(input.previous);
  validateRevision(input.head);
  const previousById = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const headById = new Map(input.head.flows.map((flow) => [flow.id, flow]));
  const findings: JourneyCancelPathLossFinding[] = [];
  for (const [flowId, after] of headById) {
    const before = previousById.get(flowId);
    if (
      !before ||
      before.status !== 'complete' ||
      after.status !== 'complete' ||
      !before.startStateId ||
      !after.startStateId
    )
      continue;
    const beforeGraph = graph(before, false);
    const afterGraph = graph(after, false);
    const allAfterGraph = graph(after, false);
    // Compute start reachability separately; it is a positive guard against disconnected subgraphs.
    if (!beforeGraph.ids.has(before.startStateId) || !afterGraph.ids.has(after.startStateId))
      continue;
    const beforeReachable = walk([before.startStateId], beforeGraph.outgoing);
    const afterReachable = walk([after.startStateId], afterGraph.outgoing);
    const beforeAllowances = new Map(
      before.cancellations.map((item) => [item.stateId, new Set(item.destinationStateIds)]),
    );
    const afterAllowances = new Map(
      after.cancellations.map((item) => [item.stateId, new Set(item.destinationStateIds)]),
    );
    const afterStates = new Map(after.states.map((state) => [state.id, state]));
    const beforeStateIds = new Set(before.states.map((state) => state.id));
    const commitGraph = graph(after, false);
    // Rebuild the non-commit graph by excluding only explicitly marked commit edges.
    const withoutCommit = graph(after, true);
    for (const [stateId, destinations] of afterAllowances) {
      const oldDestinations = beforeAllowances.get(stateId);
      if (
        !oldDestinations ||
        !beforeStateIds.has(stateId) ||
        !beforeReachable.has(stateId) ||
        !afterReachable.has(stateId)
      )
        continue;
      const reachableBefore = walk([stateId], beforeGraph.outgoing);
      const reachableWithoutCommit = walk([stateId], withoutCommit.outgoing);
      const reachableWithCommit = walk([stateId], commitGraph.outgoing);
      for (const destinationStateId of destinations) {
        if (
          !oldDestinations.has(destinationStateId) ||
          !beforeReachable.has(destinationStateId) ||
          !reachableBefore.has(destinationStateId) ||
          reachableWithoutCommit.has(destinationStateId) ||
          !reachableWithCommit.has(destinationStateId)
        )
          continue;
        const canReachDestination = new Set<string>([destinationStateId]);
        const reverseQueue = [destinationStateId];
        for (let i = 0; i < reverseQueue.length; i++) {
          for (const { from } of allAfterGraph.incomingEdges.get(reverseQueue[i]!) ?? []) {
            if (!canReachDestination.has(from)) {
              canReachDestination.add(from);
              reverseQueue.push(from);
            }
          }
        }
        const reachableFromCancellable = walk([stateId], commitGraph.outgoing);
        const route = [...after.edges].filter(
          (edge) =>
            edge.action === 'commit' &&
            reachableFromCancellable.has(edge.from) &&
            canReachDestination.has(edge.to) &&
            afterStates.has(edge.from) &&
            afterStates.has(edge.to),
        );
        const routeSources = route.flatMap((edge) => (edge.source ? [edge.source] : []));
        const source = afterStates.get(stateId)?.source;
        const destinationSource = afterStates.get(destinationStateId)?.source;
        findings.push({
          flowId,
          stateId,
          destinationStateId,
          ...(source ? { source: { ...source } } : {}),
          ...(destinationSource ? { destinationSource: { ...destinationSource } } : {}),
          commitRouteSources: routeSources.map((item) => ({ ...item })),
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  findings.sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.stateId, b.stateId) ||
      compare(a.destinationStateId, b.destinationStateId),
  );
  return { version: JOURNEY_CANCEL_PATH_LOSS_VERSION, findings };
}
