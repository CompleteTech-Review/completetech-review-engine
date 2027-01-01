/** Offline comparison of normalized journey graphs for newly introduced automatic transition cycles. */
export const JOURNEY_AUTOMATIC_CYCLES_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_TRANSITIONS = 20_000;

export interface JourneyAutomaticCycleSource {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}

export interface JourneyAutomaticCycleState {
  readonly id: string;
  readonly source?: JourneyAutomaticCycleSource;
}

export type JourneyAutomaticCycleTransitionKind = 'automatic' | 'user' | 'unknown';

export type JourneyAutomaticCycleGuard = 'unconditional' | 'conditional' | 'ambiguous';

export interface JourneyAutomaticCycleTransition {
  readonly from: string;
  readonly to: string;
  readonly kind: JourneyAutomaticCycleTransitionKind;
  readonly guard: JourneyAutomaticCycleGuard;
}

export interface JourneyAutomaticCycleFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly startStateId?: string;
  readonly states: readonly JourneyAutomaticCycleState[];
  readonly transitions: readonly JourneyAutomaticCycleTransition[];
}

export interface JourneyAutomaticCycleRevision {
  readonly flows: readonly JourneyAutomaticCycleFlow[];
}

export interface JourneyAutomaticCycleFinding {
  readonly code: 'new-automatic-cycle';
  readonly flowId: string;
  /** Deterministic closed cycle witness starting and ending at the smallest state ID. */
  readonly cycle: readonly string[];
  readonly source?: JourneyAutomaticCycleSource;
  readonly evidenceLevel: 'model_inferred';
}

export type JourneyAutomaticCycleUncertaintyReason =
  | 'flow-incomplete'
  | 'flow-ambiguous'
  | 'missing-start-state'
  | 'dangling-transition'
  | 'unknown-transition-kind'
  | 'ambiguous-guard'
  | 'multiple-automatic-successors'
  | 'mixed-automatic-transition'
  | 'unmatched-flow';

export interface JourneyAutomaticCycleUncertainty {
  readonly flowId: string;
  readonly reason: JourneyAutomaticCycleUncertaintyReason;
  readonly stateId?: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface JourneyAutomaticCycleResult {
  readonly version: typeof JOURNEY_AUTOMATIC_CYCLES_VERSION;
  readonly status: 'complete' | 'uncertain';
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly JourneyAutomaticCycleFinding[];
  readonly uncertainties: readonly JourneyAutomaticCycleUncertainty[];
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

const VALID_FLOW_STATUSES = new Set(['complete', 'incomplete', 'ambiguous']);
const VALID_KINDS = new Set(['automatic', 'user', 'unknown']);
const VALID_GUARDS = new Set(['unconditional', 'conditional', 'ambiguous']);

function validSource(value: unknown): value is JourneyAutomaticCycleSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as JourneyAutomaticCycleSource;
  return (
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0 &&
    (source.column === undefined || (Number.isSafeInteger(source.column) && source.column > 0))
  );
}

function validateRevision(revision: JourneyAutomaticCycleRevision): void {
  if (
    !revision ||
    typeof revision !== 'object' ||
    Array.isArray(revision) ||
    !Array.isArray(revision.flows) ||
    revision.flows.length > MAX_FLOWS
  )
    throw new Error('invalid normalized input');
  const flowIds = new Set<string>();
  let totalStates = 0;
  let totalTransitions = 0;
  for (const flow of revision.flows) {
    if (
      !flow ||
      typeof flow !== 'object' ||
      Array.isArray(flow) ||
      !validId(flow.id) ||
      flowIds.has(flow.id) ||
      !VALID_FLOW_STATUSES.has(flow.status) ||
      !Array.isArray(flow.states) ||
      !Array.isArray(flow.transitions)
    )
      throw new Error('invalid normalized input');
    flowIds.add(flow.id);
    totalStates += flow.states.length;
    totalTransitions += flow.transitions.length;
    if (totalStates > MAX_STATES || totalTransitions > MAX_TRANSITIONS)
      throw new Error('invalid normalized input');
    const stateIds = new Set<string>();
    for (const state of flow.states) {
      if (
        !state ||
        typeof state !== 'object' ||
        Array.isArray(state) ||
        !validId(state.id) ||
        stateIds.has(state.id) ||
        (state.source !== undefined && !validSource(state.source))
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
        !VALID_KINDS.has(transition.kind) ||
        !VALID_GUARDS.has(transition.guard)
      )
        throw new Error('invalid normalized input');
    }
  }
}

function canonicalizeCycle(nodes: readonly string[]): readonly string[] {
  let minIndex = 0;
  for (let i = 1; i < nodes.length; i++) {
    if (compare(nodes[i]!, nodes[minIndex]!) < 0) minIndex = i;
  }
  const rotated: string[] = [];
  for (let i = 0; i < nodes.length; i++) {
    rotated.push(nodes[(minIndex + i) % nodes.length]!);
  }
  rotated.push(rotated[0]!);
  return rotated;
}

interface FlowAnalysis {
  readonly stateById: Map<string, JourneyAutomaticCycleState>;
  readonly cycles: Map<string, readonly string[]>;
  readonly uncertainties: JourneyAutomaticCycleUncertainty[];
}

function analyzeFlow(flow: JourneyAutomaticCycleFlow): FlowAnalysis {
  const stateById = new Map(flow.states.map((state) => [state.id, state]));
  const cycles = new Map<string, readonly string[]>();
  const uncertainties: JourneyAutomaticCycleUncertainty[] = [];

  if (flow.status === 'incomplete') {
    uncertainties.push({
      flowId: flow.id,
      reason: 'flow-incomplete',
      evidenceLevel: 'model_inferred',
    });
    return { stateById, cycles, uncertainties };
  }
  if (flow.status === 'ambiguous') {
    uncertainties.push({
      flowId: flow.id,
      reason: 'flow-ambiguous',
      evidenceLevel: 'model_inferred',
    });
    return { stateById, cycles, uncertainties };
  }
  if (!flow.startStateId || !stateById.has(flow.startStateId)) {
    uncertainties.push({
      flowId: flow.id,
      reason: 'missing-start-state',
      evidenceLevel: 'model_inferred',
    });
    return { stateById, cycles, uncertainties };
  }

  // Deduplicate exact normalized transitions while checking for dangling endpoints.
  const outgoing = new Map<string, JourneyAutomaticCycleTransition[]>();
  const seenTransitions = new Set<string>();
  let hasDangling = false;
  for (const transition of flow.transitions) {
    if (!stateById.has(transition.from) || !stateById.has(transition.to)) {
      hasDangling = true;
      continue;
    }
    const edgeKey = JSON.stringify([
      transition.from,
      transition.to,
      transition.kind,
      transition.guard,
    ]);
    if (seenTransitions.has(edgeKey)) continue;
    seenTransitions.add(edgeKey);
    const list = outgoing.get(transition.from);
    if (list) list.push(transition);
    else outgoing.set(transition.from, [transition]);
  }
  if (hasDangling) {
    uncertainties.push({
      flowId: flow.id,
      reason: 'dangling-transition',
      evidenceLevel: 'model_inferred',
    });
  }

  // Reachability uses all declared transitions so user actions can reach an automatic cycle.
  const reachable = new Set<string>([flow.startStateId]);
  const queue = [flow.startStateId];
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i]!;
    for (const transition of outgoing.get(current) ?? []) {
      if (!reachable.has(transition.to)) {
        reachable.add(transition.to);
        queue.push(transition.to);
      }
    }
  }

  const orderedReachable = [...reachable].sort(compare);
  const nextAuto = new Map<string, string>();
  for (const stateId of orderedReachable) {
    const transitions = outgoing.get(stateId) ?? [];
    if (transitions.length === 0) continue;

    let hasUnknownKind = false;
    let hasAmbiguousGuard = false;
    const autoUnconditional: JourneyAutomaticCycleTransition[] = [];
    let hasOther = false;

    for (const transition of transitions) {
      if (transition.kind === 'unknown') hasUnknownKind = true;
      if (transition.guard === 'ambiguous') hasAmbiguousGuard = true;
      if (transition.kind === 'automatic' && transition.guard === 'unconditional') {
        autoUnconditional.push(transition);
      } else if (transition.kind !== 'unknown' && transition.guard !== 'ambiguous') {
        hasOther = true;
      }
    }

    if (hasUnknownKind) {
      uncertainties.push({
        flowId: flow.id,
        reason: 'unknown-transition-kind',
        stateId,
        evidenceLevel: 'model_inferred',
      });
    }
    if (hasAmbiguousGuard) {
      uncertainties.push({
        flowId: flow.id,
        reason: 'ambiguous-guard',
        stateId,
        evidenceLevel: 'model_inferred',
      });
    }
    if (hasUnknownKind || hasAmbiguousGuard) continue;

    if (autoUnconditional.length > 1) {
      uncertainties.push({
        flowId: flow.id,
        reason: 'multiple-automatic-successors',
        stateId,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (autoUnconditional.length === 1 && hasOther) {
      uncertainties.push({
        flowId: flow.id,
        reason: 'mixed-automatic-transition',
        stateId,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (autoUnconditional.length === 1) {
      nextAuto.set(stateId, autoUnconditional[0]!.to);
    }
  }

  // Every node in nextAuto has out-degree 1, so cycle detection is linear without path explosion.
  const color = new Map<string, 1 | 2>();
  for (const startId of orderedReachable) {
    if (!nextAuto.has(startId) || color.has(startId)) continue;
    const stack: string[] = [];
    const stackIndex = new Map<string, number>();
    let current: string | undefined = startId;
    while (current !== undefined && !color.has(current)) {
      color.set(current, 1);
      stackIndex.set(current, stack.length);
      stack.push(current);
      current = nextAuto.get(current);
    }
    if (current !== undefined && color.get(current) === 1) {
      const cycleStart = stackIndex.get(current)!;
      const witness = canonicalizeCycle(stack.slice(cycleStart));
      cycles.set(JSON.stringify(witness), witness);
    }
    for (const visited of stack) {
      color.set(visited, 2);
    }
  }

  return { stateById, cycles, uncertainties };
}

function compareCycle(a: readonly string[], b: readonly string[]): number {
  const minLength = Math.min(a.length, b.length);
  for (let i = 0; i < minLength; i++) {
    const diff = compare(a[i]!, b[i]!);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

/** Compare normalized flows and report newly introduced reachable unconditional automatic cycles. */
export function compareJourneyAutomaticCycles(input: {
  readonly previous: JourneyAutomaticCycleRevision;
  readonly head: JourneyAutomaticCycleRevision;
}): JourneyAutomaticCycleResult {
  if (!input || typeof input !== 'object' || !input.previous || !input.head)
    throw new Error('invalid normalized input');
  validateRevision(input.previous);
  validateRevision(input.head);

  const previousById = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const headById = new Map(input.head.flows.map((flow) => [flow.id, flow]));

  const findings: JourneyAutomaticCycleFinding[] = [];
  const uncertainties: JourneyAutomaticCycleUncertainty[] = [];

  for (const flowId of [...headById.keys()].sort(compare)) {
    const headFlow = headById.get(flowId)!;
    const previousFlow = previousById.get(flowId);
    if (!previousFlow) {
      uncertainties.push({
        flowId,
        reason: 'unmatched-flow',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    const before = analyzeFlow(previousFlow);
    const after = analyzeFlow(headFlow);

    if (before.uncertainties.length > 0 || after.uncertainties.length > 0) {
      uncertainties.push(...before.uncertainties, ...after.uncertainties);
    }

    // Do not emit definitive new-cycle findings for a flow whose previous or head graph is
    // incomplete, ambiguous, or missing a start state.
    const blocked =
      previousFlow.status !== 'complete' ||
      headFlow.status !== 'complete' ||
      before.uncertainties.some((u) => u.reason === 'missing-start-state') ||
      after.uncertainties.some((u) => u.reason === 'missing-start-state');
    if (blocked) continue;

    for (const [cycleKey, cycle] of after.cycles) {
      if (before.cycles.has(cycleKey)) continue;
      const entryState = after.stateById.get(cycle[0]!);
      findings.push({
        code: 'new-automatic-cycle',
        flowId,
        cycle,
        ...(entryState?.source ? { source: { ...entryState.source } } : {}),
        evidenceLevel: 'model_inferred',
      });
    }
  }

  // Deduplicate identical uncertainty entries and sort deterministically.
  const uniqueUncertainties = new Map<string, JourneyAutomaticCycleUncertainty>();
  for (const entry of uncertainties) {
    const key = JSON.stringify([entry.flowId, entry.reason, entry.stateId ?? '']);
    if (!uniqueUncertainties.has(key)) uniqueUncertainties.set(key, entry);
  }
  const sortedUncertainties = [...uniqueUncertainties.values()].sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.reason, b.reason) ||
      compare(a.stateId ?? '', b.stateId ?? ''),
  );

  findings.sort((a, b) => compare(a.flowId, b.flowId) || compareCycle(a.cycle, b.cycle));

  return {
    version: JOURNEY_AUTOMATIC_CYCLES_VERSION,
    status: sortedUncertainties.length > 0 ? 'uncertain' : 'complete',
    evidenceLevel: 'model_inferred',
    findings,
    uncertainties: sortedUncertainties,
  };
}
