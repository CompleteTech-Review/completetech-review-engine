import type {
  JourneyRequiredStepBypassRevision,
  JourneyRequiredStepFlow,
  JourneyRequiredStepReference,
  JourneyRequiredStepSource,
  JourneyRequiredStepState,
  JourneyRequiredStepTransition,
} from './journey-required-step-bypass.js';

/** Offline comparison of normalized journey graphs for newly reversed required-step orders. */
export const JOURNEY_REQUIRED_STEP_ORDER_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_EDGES = 20_000;
const MAX_REFERENCES = 5_000;
const MAX_WALK_STATES = 100_000;
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const validId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Caller-declared ordering requirement: `firstStateId` must be first-visited before `secondStateId`. */
export interface JourneyRequiredStepOrderRule {
  readonly flowId: string;
  readonly firstStateId: string;
  readonly secondStateId: string;
}

export interface JourneyRequiredStepOrderInput {
  readonly before: JourneyRequiredStepBypassRevision;
  readonly after: JourneyRequiredStepBypassRevision;
  readonly orderedMilestones: readonly JourneyRequiredStepOrderRule[];
  readonly entryStates: readonly JourneyRequiredStepReference[];
  readonly successStates: readonly JourneyRequiredStepReference[];
}

export interface JourneyRequiredStepOrderPathState {
  readonly id: string;
  readonly source?: JourneyRequiredStepSource;
}

export interface JourneyRequiredStepOrderPathTransition {
  readonly from: string;
  readonly to: string;
  readonly source?: JourneyRequiredStepSource;
}

export interface JourneyRequiredStepOrderPath {
  readonly stateIds: readonly string[];
  readonly states: readonly JourneyRequiredStepOrderPathState[];
  readonly transitions: readonly JourneyRequiredStepOrderPathTransition[];
}

export interface JourneyRequiredStepOrderFinding {
  readonly code: 'required-step-order-reversed';
  readonly flowId: string;
  readonly entryStateId: string;
  readonly successStateId: string;
  readonly firstStateId: string;
  readonly secondStateId: string;
  readonly path: JourneyRequiredStepOrderPath;
  readonly evidenceLevel: 'model_inferred';
}

export interface JourneyRequiredStepSkippedFinding {
  readonly code: 'milestone-skipped';
  readonly flowId: string;
  readonly entryStateId: string;
  readonly successStateId: string;
  readonly skippedStateId: string;
  readonly classification: 'pre-existing' | 'new-reachability';
  readonly path: JourneyRequiredStepOrderPath;
  readonly evidenceLevel: 'model_inferred';
}

export interface JourneyRequiredStepOrderResult {
  readonly version: typeof JOURNEY_REQUIRED_STEP_ORDER_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly { readonly code: 'inconclusive' }[];
  readonly findings: readonly JourneyRequiredStepOrderFinding[];
  readonly skipped: readonly JourneyRequiredStepSkippedFinding[];
}

/**
 * First-visit phase automaton for an ordered pair `(first, second)`:
 * - 0: neither milestone visited yet
 * - 1: `first` visited before `second` (valid order; later retries remain 1)
 * - 2: `second` visited before `first` (`first` not yet visited)
 * - 3: `second` visited first, then `first` visited later (reversed order)
 */
type Phase = 0 | 1 | 2 | 3;

function nextPhase(phase: Phase, stateId: string, first: string, second: string): Phase {
  if (phase === 0) {
    if (stateId === first) return 1;
    if (stateId === second) return 2;
    return 0;
  }
  if (phase === 2 && stateId === first) return 3;
  return phase;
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
    Array.isArray(revision) ||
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
    if (!ref || typeof ref !== 'object' || Array.isArray(ref))
      throw new Error('invalid normalized input');
    if (!validId(ref.flowId) || !validId(ref.stateId)) throw new Error('invalid normalized input');
    const identity = JSON.stringify([ref.flowId, ref.stateId]);
    if (seen.has(identity)) throw new Error('invalid normalized input');
    seen.add(identity);
    return { flowId: ref.flowId, stateId: ref.stateId };
  });
  return refs.sort((a, b) => compare(a.flowId, b.flowId) || compare(a.stateId, b.stateId));
}

function readRules(
  values: readonly JourneyRequiredStepOrderRule[],
): JourneyRequiredStepOrderRule[] {
  if (!Array.isArray(values) || values.length > MAX_REFERENCES)
    throw new Error('invalid normalized input');
  const seen = new Set<string>();
  const rules = values.map((rule) => {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule))
      throw new Error('invalid normalized input');
    if (
      !validId(rule.flowId) ||
      !validId(rule.firstStateId) ||
      !validId(rule.secondStateId) ||
      rule.firstStateId === rule.secondStateId
    )
      throw new Error('invalid normalized input');
    const identity = JSON.stringify([rule.flowId, rule.firstStateId, rule.secondStateId]);
    if (seen.has(identity)) throw new Error('invalid normalized input');
    seen.add(identity);
    return {
      flowId: rule.flowId,
      firstStateId: rule.firstStateId,
      secondStateId: rule.secondStateId,
    };
  });
  return rules.sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.firstStateId, b.firstStateId) ||
      compare(a.secondStateId, b.secondStateId),
  );
}

interface IndexedFlow {
  readonly statesById: Map<string, JourneyRequiredStepState>;
  readonly outgoing: Map<string, JourneyRequiredStepTransition[]>;
}

function indexFlow(flow: JourneyRequiredStepFlow): IndexedFlow {
  const statesById = new Map<string, JourneyRequiredStepState>();
  for (const state of flow.states) statesById.set(state.id, state);
  const outgoing = new Map<string, JourneyRequiredStepTransition[]>();
  for (const edge of flow.edges) {
    if (!statesById.has(edge.from) || !statesById.has(edge.to)) continue;
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge);
    outgoing.set(edge.from, list);
  }
  for (const list of outgoing.values())
    list.sort((a, b) => compare(a.to, b.to) || compare(a.from, b.from));
  return { statesById, outgoing };
}

function copyState(state: JourneyRequiredStepState): JourneyRequiredStepOrderPathState {
  return {
    id: state.id,
    ...(state.source ? { source: { ...state.source } } : {}),
  };
}

function copyEdge(edge: JourneyRequiredStepTransition): JourneyRequiredStepOrderPathTransition {
  return {
    from: edge.from,
    to: edge.to,
    ...(edge.source ? { source: { ...edge.source } } : {}),
  };
}

function findReversedOrderWitness(
  flow: IndexedFlow,
  entryStateId: string,
  successStateId: string,
  firstStateId: string,
  secondStateId: string,
  budget: { count: number },
): JourneyRequiredStepOrderPath | undefined {
  interface QueueItem {
    readonly stateId: string;
    readonly phase: Phase;
    readonly previous?: QueueItem;
    readonly via?: JourneyRequiredStepTransition;
  }
  const initialPhase = nextPhase(0, entryStateId, firstStateId, secondStateId);
  const keyOf = (stateId: string, phase: Phase) => `${stateId}\0${phase}`;
  const queue: QueueItem[] = [{ stateId: entryStateId, phase: initialPhase }];
  const visited = new Set<string>([keyOf(entryStateId, initialPhase)]);

  for (let i = 0; i < queue.length; i++) {
    if (++budget.count > MAX_WALK_STATES) throw new Error('journey traversal limit');
    const current = queue[i]!;
    if (current.stateId === successStateId && current.phase === 3) {
      const states: JourneyRequiredStepOrderPathState[] = [];
      const stateIds: string[] = [];
      const transitions: JourneyRequiredStepOrderPathTransition[] = [];
      for (let node: QueueItem | undefined = current; node; node = node.previous) {
        const stateInfo = flow.statesById.get(node.stateId)!;
        states.push(copyState(stateInfo));
        stateIds.push(node.stateId);
        if (node.via) transitions.push(copyEdge(node.via));
      }
      states.reverse();
      stateIds.reverse();
      transitions.reverse();
      return { stateIds, states, transitions };
    }
    for (const edge of flow.outgoing.get(current.stateId) ?? []) {
      const phase = nextPhase(current.phase, edge.to, firstStateId, secondStateId);
      const key = keyOf(edge.to, phase);
      if (visited.has(key)) continue;
      visited.add(key);
      queue.push({ stateId: edge.to, phase, previous: current, via: edge });
    }
  }
  return undefined;
}

function findSkipWitness(
  flow: IndexedFlow,
  entryStateId: string,
  successStateId: string,
  skippedStateId: string,
  budget: { count: number },
): JourneyRequiredStepOrderPath | undefined {
  if (entryStateId === skippedStateId || successStateId === skippedStateId) return undefined;
  interface QueueItem {
    readonly stateId: string;
    readonly previous?: QueueItem;
    readonly via?: JourneyRequiredStepTransition;
  }
  const queue: QueueItem[] = [{ stateId: entryStateId }];
  const visited = new Set<string>([entryStateId]);
  for (let i = 0; i < queue.length; i++) {
    if (++budget.count > MAX_WALK_STATES) throw new Error('journey traversal limit');
    const current = queue[i]!;
    if (current.stateId === successStateId) {
      const states: JourneyRequiredStepOrderPathState[] = [];
      const stateIds: string[] = [];
      const transitions: JourneyRequiredStepOrderPathTransition[] = [];
      for (let node: QueueItem | undefined = current; node; node = node.previous) {
        states.push(copyState(flow.statesById.get(node.stateId)!));
        stateIds.push(node.stateId);
        if (node.via) transitions.push(copyEdge(node.via));
      }
      states.reverse();
      stateIds.reverse();
      transitions.reverse();
      return { stateIds, states, transitions };
    }
    for (const edge of flow.outgoing.get(current.stateId) ?? []) {
      if (edge.to === skippedStateId || visited.has(edge.to)) continue;
      visited.add(edge.to);
      queue.push({ stateId: edge.to, previous: current, via: edge });
    }
  }
  return undefined;
}

function inconclusive(): JourneyRequiredStepOrderResult {
  return {
    version: JOURNEY_REQUIRED_STEP_ORDER_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive' }],
    findings: [],
    skipped: [],
  };
}

/**
 * Compare complete before and after normalized journey graphs for newly reachable
 * paths that visit both caller-specified milestones in reversed first-visit order.
 * Skipped milestones are returned separately from order-reversal findings.
 */
export function compareJourneyRequiredStepOrder(
  input: JourneyRequiredStepOrderInput,
): JourneyRequiredStepOrderResult {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  validateRevision(input.before);
  validateRevision(input.after);
  const rules = readRules(input.orderedMilestones);
  const entries = readReferences(input.entryStates);
  const successes = readReferences(input.successStates);

  if (!rules.length) return inconclusive();

  const entriesByFlow = new Map<string, string[]>();
  for (const entry of entries) {
    const list = entriesByFlow.get(entry.flowId) ?? [];
    list.push(entry.stateId);
    entriesByFlow.set(entry.flowId, list);
  }
  const successesByFlow = new Map<string, string[]>();
  for (const success of successes) {
    const list = successesByFlow.get(success.flowId) ?? [];
    list.push(success.stateId);
    successesByFlow.set(success.flowId, list);
  }

  const beforeById = new Map(input.before.flows.map((flow) => [flow.id, flow]));
  const afterById = new Map(input.after.flows.map((flow) => [flow.id, flow]));
  const indexedBefore = new Map<string, IndexedFlow>();
  const indexedAfter = new Map<string, IndexedFlow>();
  const findings: JourneyRequiredStepOrderFinding[] = [];
  const skipped: JourneyRequiredStepSkippedFinding[] = [];
  const seenSkipped = new Set<string>();
  const budget = { count: 0 };

  try {
    for (const rule of rules) {
      const beforeFlow = beforeById.get(rule.flowId);
      const afterFlow = afterById.get(rule.flowId);
      const flowEntries = entriesByFlow.get(rule.flowId);
      const flowSuccesses = successesByFlow.get(rule.flowId);
      if (
        !beforeFlow ||
        !afterFlow ||
        beforeFlow.status !== 'complete' ||
        afterFlow.status !== 'complete' ||
        beforeFlow.edges.some((edge) => edge.condition === 'unknown') ||
        afterFlow.edges.some((edge) => edge.condition === 'unknown') ||
        !flowEntries?.length ||
        !flowSuccesses?.length
      )
        return inconclusive();

      let beforeIndexed = indexedBefore.get(rule.flowId);
      if (!beforeIndexed) {
        beforeIndexed = indexFlow(beforeFlow);
        indexedBefore.set(rule.flowId, beforeIndexed);
      }
      let afterIndexed = indexedAfter.get(rule.flowId);
      if (!afterIndexed) {
        afterIndexed = indexFlow(afterFlow);
        indexedAfter.set(rule.flowId, afterIndexed);
      }

      const requiredIds = [rule.firstStateId, rule.secondStateId, ...flowEntries, ...flowSuccesses];
      if (
        requiredIds.some(
          (id) => !beforeIndexed.statesById.has(id) || !afterIndexed.statesById.has(id),
        )
      )
        return inconclusive();

      for (const entryStateId of flowEntries) {
        for (const successStateId of flowSuccesses) {
          const afterWitness = findReversedOrderWitness(
            afterIndexed,
            entryStateId,
            successStateId,
            rule.firstStateId,
            rule.secondStateId,
            budget,
          );
          if (afterWitness) {
            const beforeWitness = findReversedOrderWitness(
              beforeIndexed,
              entryStateId,
              successStateId,
              rule.firstStateId,
              rule.secondStateId,
              budget,
            );
            if (!beforeWitness) {
              findings.push({
                code: 'required-step-order-reversed',
                flowId: rule.flowId,
                entryStateId,
                successStateId,
                firstStateId: rule.firstStateId,
                secondStateId: rule.secondStateId,
                path: afterWitness,
                evidenceLevel: 'model_inferred',
              });
            }
          }

          for (const milestoneId of [rule.firstStateId, rule.secondStateId]) {
            const skipKey = JSON.stringify([
              rule.flowId,
              entryStateId,
              successStateId,
              milestoneId,
            ]);
            if (seenSkipped.has(skipKey)) continue;
            const afterSkip = findSkipWitness(
              afterIndexed,
              entryStateId,
              successStateId,
              milestoneId,
              budget,
            );
            if (!afterSkip) continue;
            seenSkipped.add(skipKey);
            const beforeSkip = findSkipWitness(
              beforeIndexed,
              entryStateId,
              successStateId,
              milestoneId,
              budget,
            );
            skipped.push({
              code: 'milestone-skipped',
              flowId: rule.flowId,
              entryStateId,
              successStateId,
              skippedStateId: milestoneId,
              classification: beforeSkip ? 'pre-existing' : 'new-reachability',
              path: afterSkip,
              evidenceLevel: 'model_inferred',
            });
          }
        }
      }
    }
  } catch {
    return inconclusive();
  }

  findings.sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.firstStateId, b.firstStateId) ||
      compare(a.secondStateId, b.secondStateId) ||
      compare(a.entryStateId, b.entryStateId) ||
      compare(a.successStateId, b.successStateId),
  );
  skipped.sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.entryStateId, b.entryStateId) ||
      compare(a.successStateId, b.successStateId) ||
      compare(a.skippedStateId, b.skippedStateId),
  );

  return {
    version: JOURNEY_REQUIRED_STEP_ORDER_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics: [],
    findings,
    skipped,
  };
}
