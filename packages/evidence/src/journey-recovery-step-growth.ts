/** Offline comparison of minimum user actions required to recover from UI error states. */
export const JOURNEY_RECOVERY_STEP_GROWTH_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_EDGES = 20_000;
const MAX_GOALS = 10_000;

export interface JourneyRecoveryStepGrowthSource {
  readonly path: string;
  readonly line: number;
}

export interface JourneyRecoveryGoal {
  /** Stable identifier for the recovery goal across revisions. */
  readonly id: string;
  readonly kind: 'retry' | 'return';
  /** Target state IDs that satisfy this recovery goal. */
  readonly targetStateIds: readonly string[];
}

export interface JourneyRecoveryStepGrowthError {
  readonly goals: readonly JourneyRecoveryGoal[];
}

export interface JourneyRecoveryStepGrowthState {
  readonly id: string;
  readonly terminal?: 'success' | 'excluded';
  readonly source?: JourneyRecoveryStepGrowthSource;
  readonly error?: JourneyRecoveryStepGrowthError;
}

export interface JourneyRecoveryStepGrowthEdge {
  readonly from: string;
  readonly to: string;
  /** Caller-classified transition kind: automatic costs 0 user actions, user costs 1. */
  readonly kind: 'automatic' | 'user';
}

export interface JourneyRecoveryStepGrowthFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly startStateId?: string;
  readonly states: readonly JourneyRecoveryStepGrowthState[];
  readonly edges: readonly JourneyRecoveryStepGrowthEdge[];
}

export interface JourneyRecoveryStepGrowthRevision {
  readonly flows: readonly JourneyRecoveryStepGrowthFlow[];
}

export interface JourneyRecoveryStepWitnessEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: 'automatic' | 'user';
}

export interface JourneyRecoveryStepGrowthFinding {
  readonly flowId: string;
  readonly errorStateId: string;
  readonly goalId: string;
  readonly goalKind: JourneyRecoveryGoal['kind'];
  readonly previousMinUserActions: number;
  readonly headMinUserActions: number;
  readonly deltaUserActions: number;
  /** Deterministic minimum-action, minimum-hop witness path in the head graph. */
  readonly witness: readonly JourneyRecoveryStepWitnessEdge[];
  readonly source?: JourneyRecoveryStepGrowthSource;
  readonly evidenceLevel: 'model_inferred';
}

export interface JourneyRecoveryStepGrowthLoss {
  readonly flowId: string;
  readonly errorStateId: string;
  readonly goalId: string;
  readonly goalKind: JourneyRecoveryGoal['kind'];
  readonly previousMinUserActions: number;
  readonly reason: 'unreachable_goal';
  readonly source?: JourneyRecoveryStepGrowthSource;
  readonly evidenceLevel: 'model_inferred';
}

export interface JourneyRecoveryStepGrowthResult {
  readonly version: typeof JOURNEY_RECOVERY_STEP_GROWTH_VERSION;
  readonly findings: readonly JourneyRecoveryStepGrowthFinding[];
  readonly losses: readonly JourneyRecoveryStepGrowthLoss[];
}

interface ShortestPathResult {
  readonly userActions: number;
  readonly hops: number;
  readonly targetStateId: string;
  readonly witness: readonly JourneyRecoveryStepWitnessEdge[];
}

interface ParentStep {
  readonly from: string;
  readonly kind: JourneyRecoveryStepGrowthEdge['kind'];
}

interface AnalyzedFlow {
  readonly states: ReadonlyMap<string, JourneyRecoveryStepGrowthState>;
  readonly reachableErrors: ReadonlySet<string>;
  readonly automaticAdj: ReadonlyMap<string, readonly string[]>;
  readonly userAdj: ReadonlyMap<string, readonly string[]>;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

function validSource(value: unknown): value is JourneyRecoveryStepGrowthSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as JourneyRecoveryStepGrowthSource;
  return (
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function validateRevision(revision: JourneyRecoveryStepGrowthRevision): void {
  if (!revision || !Array.isArray(revision.flows) || revision.flows.length > MAX_FLOWS)
    throw new Error('invalid normalized input');
  const flowIds = new Set<string>();
  let totalStates = 0;
  let totalEdges = 0;
  let totalGoals = 0;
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
    const stateIds = new Set<string>();
    for (const state of flow.states) {
      if (
        !state ||
        typeof state !== 'object' ||
        Array.isArray(state) ||
        !validId(state.id) ||
        stateIds.has(state.id) ||
        (state.terminal !== undefined &&
          state.terminal !== 'success' &&
          state.terminal !== 'excluded') ||
        (state.source !== undefined && !validSource(state.source))
      )
        throw new Error('invalid normalized input');
      stateIds.add(state.id);
      if (state.error !== undefined) {
        if (
          !state.error ||
          typeof state.error !== 'object' ||
          Array.isArray(state.error) ||
          !Array.isArray(state.error.goals)
        )
          throw new Error('invalid normalized input');
        totalGoals += state.error.goals.length;
        if (totalGoals > MAX_GOALS) throw new Error('invalid normalized input');
        const goalIds = new Set<string>();
        for (const goal of state.error.goals) {
          if (
            !goal ||
            typeof goal !== 'object' ||
            Array.isArray(goal) ||
            !validId(goal.id) ||
            goalIds.has(goal.id) ||
            (goal.kind !== 'retry' && goal.kind !== 'return') ||
            !Array.isArray(goal.targetStateIds) ||
            goal.targetStateIds.length === 0
          )
            throw new Error('invalid normalized input');
          goalIds.add(goal.id);
          const targetIds = new Set<string>();
          for (const targetStateId of goal.targetStateIds) {
            if (!validId(targetStateId) || targetIds.has(targetStateId))
              throw new Error('invalid normalized input');
            targetIds.add(targetStateId);
          }
        }
      }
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
        (edge.kind !== 'automatic' && edge.kind !== 'user')
      )
        throw new Error('invalid normalized input');
    }
  }
}

function buildSortedAdjacency(map: Map<string, Set<string>>): Map<string, string[]> {
  const sorted = new Map<string, string[]>();
  for (const [from, targets] of map) {
    sorted.set(from, [...targets].sort(compare));
  }
  return sorted;
}

function analyzeFlow(flow: JourneyRecoveryStepGrowthFlow): AnalyzedFlow | undefined {
  if (flow.status !== 'complete' || !flow.startStateId) return undefined;
  const states = new Map(flow.states.map((state) => [state.id, state]));
  if (!states.has(flow.startStateId)) return undefined;

  const autoSets = new Map<string, Set<string>>();
  const userSets = new Map<string, Set<string>>();
  for (const edge of flow.edges) {
    if (!states.has(edge.from) || !states.has(edge.to)) continue;
    const targetMap = edge.kind === 'automatic' ? autoSets : userSets;
    let next = targetMap.get(edge.from);
    if (!next) {
      next = new Set<string>();
      targetMap.set(edge.from, next);
    }
    next.add(edge.to);
  }

  const automaticAdj = buildSortedAdjacency(autoSets);
  const userAdj = buildSortedAdjacency(userSets);

  const visited = new Set<string>([flow.startStateId]);
  const queue = [flow.startStateId];
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index]!;
    for (const next of [...(automaticAdj.get(current) ?? []), ...(userAdj.get(current) ?? [])]) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }

  return { states, reachableErrors: visited, automaticAdj, userAdj };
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
  if (
    !existing ||
    compare(candidate.from, existing.from) < 0 ||
    (candidate.from === existing.from && candidate.kind === 'automatic' && existing.kind === 'user')
  ) {
    layer.set(nodeId, candidate);
  }
}

function reconstructWitness(
  parents: ReadonlyMap<string, ParentStep>,
  startStateId: string,
  targetStateId: string,
): JourneyRecoveryStepWitnessEdge[] {
  const path: JourneyRecoveryStepWitnessEdge[] = [];
  let current = targetStateId;
  while (current !== startStateId) {
    const step = parents.get(current);
    if (!step) throw new Error('invalid witness reconstruction state');
    path.push({ from: step.from, to: current, kind: step.kind });
    current = step.from;
  }
  path.reverse();
  return path;
}

/**
 * Compute the minimum user actions to reach any target state using layered 0-1 BFS.
 * Automatic transitions stay on the same user-action level (weight 0) and increment hops by 1,
 * so automatic cycles terminate immediately once a state is settled.
 * Within each (userActions, hops) layer, nodes and edges are visited in canonical sorted order
 * so the returned witness is independent of input ordering.
 */
function findMinUserActions(
  analyzed: AnalyzedFlow,
  startStateId: string,
  targetIds: ReadonlySet<string>,
): ShortestPathResult | undefined {
  const settled = new Set<string>();
  const parents = new Map<string, ParentStep>();
  let currentBuckets = new Map<number, Map<string, ParentStep>>();
  currentBuckets.set(
    0,
    new Map<string, ParentStep>([[startStateId, { from: startStateId, kind: 'automatic' }]]),
  );

  let userActions = 0;
  while (currentBuckets.size > 0) {
    const nextBuckets = new Map<number, Map<string, ParentStep>>();
    let bestTargetAtLevel: string | undefined;
    let bestHopsAtLevel = Number.POSITIVE_INFINITY;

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
        settled.add(nodeId);
        const parent = layer.get(nodeId)!;
        if (nodeId !== startStateId) parents.set(nodeId, parent);

        if (targetIds.has(nodeId) && minHops < bestHopsAtLevel) {
          bestHopsAtLevel = minHops;
          bestTargetAtLevel = nodeId;
        }

        for (const next of analyzed.automaticAdj.get(nodeId) ?? []) {
          if (!settled.has(next)) {
            addCandidate(currentBuckets, minHops + 1, next, { from: nodeId, kind: 'automatic' });
          }
        }
        for (const next of analyzed.userAdj.get(nodeId) ?? []) {
          if (!settled.has(next)) {
            addCandidate(nextBuckets, minHops + 1, next, { from: nodeId, kind: 'user' });
          }
        }
      }

      if (bestTargetAtLevel !== undefined) {
        return {
          userActions,
          hops: bestHopsAtLevel,
          targetStateId: bestTargetAtLevel,
          witness: reconstructWitness(parents, startStateId, bestTargetAtLevel),
        };
      }
    }

    currentBuckets = nextBuckets;
    userActions += 1;
  }

  return undefined;
}

function goalsEquivalent(a: JourneyRecoveryGoal, b: JourneyRecoveryGoal): boolean {
  if (a.id !== b.id || a.kind !== b.kind || a.targetStateIds.length !== b.targetStateIds.length)
    return false;
  const targetsA = [...a.targetStateIds].sort(compare);
  const targetsB = [...b.targetStateIds].sort(compare);
  for (let index = 0; index < targetsA.length; index++) {
    if (targetsA[index] !== targetsB[index]) return false;
  }
  return true;
}

/**
 * Compare minimum user actions needed to satisfy equivalent recovery goals
 * from reachable error states in matched complete normalized flow snapshots.
 */
export function compareJourneyRecoveryStepGrowth(input: {
  readonly previous: JourneyRecoveryStepGrowthRevision;
  readonly head: JourneyRecoveryStepGrowthRevision;
}): JourneyRecoveryStepGrowthResult {
  if (!input || !input.previous || !input.head) throw new Error('invalid normalized input');
  validateRevision(input.previous);
  validateRevision(input.head);

  const previousById = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const headById = new Map(input.head.flows.map((flow) => [flow.id, flow]));
  const findings: JourneyRecoveryStepGrowthFinding[] = [];
  const losses: JourneyRecoveryStepGrowthLoss[] = [];

  for (const [flowId, headFlow] of headById) {
    const previousFlow = previousById.get(flowId);
    if (!previousFlow) continue;
    const before = analyzeFlow(previousFlow);
    const after = analyzeFlow(headFlow);
    if (!before || !after) continue;

    for (const priorState of previousFlow.states) {
      if (!priorState.error || !before.reachableErrors.has(priorState.id)) continue;
      const currentState = after.states.get(priorState.id);
      if (!currentState?.error || !after.reachableErrors.has(priorState.id)) continue;

      const currentGoalsById = new Map(currentState.error.goals.map((goal) => [goal.id, goal]));
      for (const priorGoal of priorState.error.goals) {
        const currentGoal = currentGoalsById.get(priorGoal.id);
        if (!currentGoal || !goalsEquivalent(priorGoal, currentGoal)) continue;

        const targetSet = new Set(priorGoal.targetStateIds);
        const beforeMin = findMinUserActions(before, priorState.id, targetSet);
        if (!beforeMin) continue;

        const afterMin = findMinUserActions(after, priorState.id, targetSet);
        if (!afterMin) {
          losses.push({
            flowId,
            errorStateId: priorState.id,
            goalId: priorGoal.id,
            goalKind: priorGoal.kind,
            previousMinUserActions: beforeMin.userActions,
            reason: 'unreachable_goal',
            ...(currentState.source ? { source: { ...currentState.source } } : {}),
            evidenceLevel: 'model_inferred',
          });
          continue;
        }

        if (afterMin.userActions > beforeMin.userActions) {
          findings.push({
            flowId,
            errorStateId: priorState.id,
            goalId: priorGoal.id,
            goalKind: priorGoal.kind,
            previousMinUserActions: beforeMin.userActions,
            headMinUserActions: afterMin.userActions,
            deltaUserActions: afterMin.userActions - beforeMin.userActions,
            witness: afterMin.witness,
            ...(currentState.source ? { source: { ...currentState.source } } : {}),
            evidenceLevel: 'model_inferred',
          });
        }
      }
    }
  }

  findings.sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.errorStateId, b.errorStateId) ||
      compare(a.goalId, b.goalId),
  );
  losses.sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.errorStateId, b.errorStateId) ||
      compare(a.goalId, b.goalId),
  );

  return {
    version: JOURNEY_RECOVERY_STEP_GROWTH_VERSION,
    findings,
    losses,
  };
}
