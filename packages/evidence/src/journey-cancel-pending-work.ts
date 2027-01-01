/** Offline comparison for stale operation completions after a journey cancellation. */
export const JOURNEY_CANCEL_PENDING_WORK_VERSION = '1.0.0';

const MAX_FLOWS = 1_000;
const MAX_STATES = 10_000;
const MAX_TRANSITIONS = 20_000;
const MAX_ATTEMPTS = 5_000;
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const validId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export interface JourneyCancelPendingWorkSource {
  readonly path: string;
  readonly line: number;
}
export interface JourneyCancelPendingWorkState {
  readonly id: string;
  readonly source?: JourneyCancelPendingWorkSource;
}
export interface JourneyCancelPendingWorkTransition {
  readonly from: string;
  readonly to: string;
  readonly kind: 'navigate' | 'start' | 'cancel' | 'reset' | 'complete';
  readonly operationId?: string;
  readonly attemptId?: string;
  readonly source?: JourneyCancelPendingWorkSource;
}
export interface JourneyCancelPendingWorkAttempt {
  readonly operationId: string;
  readonly attemptId: string;
  readonly startStateId: string;
  readonly cancellationStateId: string;
  readonly completionStateId: string;
  readonly resetStateId: string;
}
export interface JourneyCancelPendingWorkFlow {
  readonly id: string;
  readonly status: 'complete' | 'incomplete' | 'ambiguous';
  readonly startStateId?: string;
  readonly states: readonly JourneyCancelPendingWorkState[];
  readonly transitions: readonly JourneyCancelPendingWorkTransition[];
  readonly attempts: readonly JourneyCancelPendingWorkAttempt[];
}
export interface JourneyCancelPendingWorkRevision {
  readonly flows: readonly JourneyCancelPendingWorkFlow[];
}
export interface JourneyCancelPendingWorkFinding {
  readonly flowId: string;
  readonly operationId: string;
  readonly attemptId: string;
  readonly classification: 'pre-existing' | 'new-reachability';
  readonly path: {
    readonly stateIds: readonly string[];
    readonly transitions: readonly JourneyCancelPendingWorkTransition[];
  };
  readonly evidenceLevel: 'model_inferred';
}

function validSource(value: unknown): value is JourneyCancelPendingWorkSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as JourneyCancelPendingWorkSource;
  return (
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}
function validate(revision: JourneyCancelPendingWorkRevision): void {
  if (
    !revision ||
    typeof revision !== 'object' ||
    !Array.isArray(revision.flows) ||
    revision.flows.length > MAX_FLOWS
  )
    throw new Error('invalid normalized input');
  let statesCount = 0,
    transitionCount = 0,
    attemptCount = 0;
  const flowIds = new Set<string>();
  for (const flow of revision.flows) {
    if (
      !flow ||
      typeof flow !== 'object' ||
      Array.isArray(flow) ||
      !validId(flow.id) ||
      flowIds.has(flow.id) ||
      !['complete', 'incomplete', 'ambiguous'].includes(flow.status) ||
      !Array.isArray(flow.states) ||
      !Array.isArray(flow.transitions) ||
      !Array.isArray(flow.attempts)
    )
      throw new Error('invalid normalized input');
    flowIds.add(flow.id);
    statesCount += flow.states.length;
    transitionCount += flow.transitions.length;
    attemptCount += flow.attempts.length;
    if (
      statesCount > MAX_STATES ||
      transitionCount > MAX_TRANSITIONS ||
      attemptCount > MAX_ATTEMPTS
    )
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
    if (
      flow.startStateId !== undefined &&
      (!validId(flow.startStateId) || !stateIds.has(flow.startStateId))
    )
      throw new Error('invalid normalized input');
    const attemptIds = new Set<string>();
    for (const attempt of flow.attempts) {
      if (
        !attempt ||
        typeof attempt !== 'object' ||
        Array.isArray(attempt) ||
        !validId(attempt.operationId) ||
        !validId(attempt.attemptId) ||
        attemptIds.has(JSON.stringify([attempt.operationId, attempt.attemptId])) ||
        ![
          attempt.startStateId,
          attempt.cancellationStateId,
          attempt.completionStateId,
          attempt.resetStateId,
        ].every((id) => validId(id) && stateIds.has(id))
      )
        throw new Error('invalid normalized input');
      attemptIds.add(JSON.stringify([attempt.operationId, attempt.attemptId]));
    }
    for (const transition of flow.transitions) {
      if (
        !transition ||
        typeof transition !== 'object' ||
        Array.isArray(transition) ||
        !validId(transition.from) ||
        !validId(transition.to) ||
        !['navigate', 'start', 'cancel', 'reset', 'complete'].includes(transition.kind) ||
        (transition.operationId !== undefined && !validId(transition.operationId)) ||
        (transition.attemptId !== undefined && !validId(transition.attemptId)) ||
        (transition.source !== undefined && !validSource(transition.source))
      )
        throw new Error('invalid normalized input');
    }
  }
}

type Witness = JourneyCancelPendingWorkFinding['path'] | undefined;
function witness(
  flow: JourneyCancelPendingWorkFlow,
  attempt: JourneyCancelPendingWorkAttempt,
): Witness {
  const states = new Set(flow.states.map(({ id }) => id));
  const targetStages = [
    { state: attempt.startStateId, kind: 'start' },
    { state: attempt.cancellationStateId, kind: 'cancel' },
    { state: attempt.resetStateId, kind: 'reset' },
    { state: attempt.completionStateId, kind: 'complete' },
  ] as const;
  if (!flow.startStateId || targetStages.some(({ state }) => !states.has(state))) return undefined;
  const outgoing = new Map<string, JourneyCancelPendingWorkTransition[]>();
  for (const edge of flow.transitions) {
    if (!states.has(edge.from) || !states.has(edge.to)) continue;
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge);
    outgoing.set(edge.from, list);
  }
  for (const list of outgoing.values())
    list.sort(
      (a, b) =>
        compare(a.to, b.to) ||
        compare(a.kind, b.kind) ||
        compare(a.operationId ?? '', b.operationId ?? '') ||
        compare(a.attemptId ?? '', b.attemptId ?? ''),
    );
  const key = (state: string, stage: number) => `${state}\0${stage}`;
  const begin = key(flow.startStateId, 0),
    queue = [begin];
  const previous = new Map<string, { prior: string; edge: JourneyCancelPendingWorkTransition }>();
  const visited = new Set(queue);
  let found: string | undefined;
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i]!;
    const split = current.lastIndexOf('\0');
    const state = current.slice(0, split);
    const stage = Number(current.slice(split + 1));
    if (stage === 4) {
      found = current;
      break;
    }
    for (const edge of outgoing.get(state) ?? []) {
      let nextStage = stage;
      if (
        stage === 0 &&
        edge.kind === 'start' &&
        edge.operationId === attempt.operationId &&
        edge.attemptId === attempt.attemptId &&
        edge.to === attempt.startStateId
      )
        nextStage = 1;
      else if (
        stage === 1 &&
        edge.kind === 'cancel' &&
        edge.operationId === attempt.operationId &&
        edge.attemptId === attempt.attemptId &&
        edge.to === attempt.cancellationStateId
      )
        nextStage = 2;
      else if (
        stage === 2 &&
        edge.kind === 'reset' &&
        edge.operationId === attempt.operationId &&
        edge.attemptId === attempt.attemptId &&
        edge.to === attempt.resetStateId
      )
        nextStage = 3;
      else if (
        stage === 3 &&
        edge.kind === 'complete' &&
        edge.operationId === attempt.operationId &&
        edge.attemptId === attempt.attemptId &&
        edge.to === attempt.completionStateId
      )
        nextStage = 4;
      else if (edge.kind !== 'navigate') continue;
      const next = key(edge.to, nextStage);
      if (visited.has(next)) continue;
      visited.add(next);
      previous.set(next, { prior: current, edge });
      queue.push(next);
    }
  }
  if (!found) return undefined;
  const pathStates: string[] = [],
    pathTransitions: JourneyCancelPendingWorkTransition[] = [];
  let current = found;
  while (current !== begin) {
    const step = previous.get(current)!;
    pathStates.push(current.slice(0, current.lastIndexOf('\0')));
    pathTransitions.push({
      ...step.edge,
      ...(step.edge.source ? { source: { ...step.edge.source } } : {}),
    });
    current = step.prior;
  }
  pathStates.push(flow.startStateId);
  pathStates.reverse();
  pathTransitions.reverse();
  return { stateIds: pathStates, transitions: pathTransitions };
}

/** Reports newly reachable same-attempt completions after cancellation and reset. */
export function compareJourneyCancelPendingWork(input: {
  readonly previous: JourneyCancelPendingWorkRevision;
  readonly head: JourneyCancelPendingWorkRevision;
}) {
  if (!input || typeof input !== 'object') throw new Error('invalid normalized input');
  validate(input.previous);
  validate(input.head);
  const inconclusive = () => ({
    version: JOURNEY_CANCEL_PENDING_WORK_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
    findings: [] as JourneyCancelPendingWorkFinding[],
  });
  const oldFlows = new Map(input.previous.flows.map((flow) => [flow.id, flow]));
  const findings: JourneyCancelPendingWorkFinding[] = [];
  for (const head of input.head.flows) {
    const old = oldFlows.get(head.id);
    if (
      !old ||
      old.status !== 'complete' ||
      head.status !== 'complete' ||
      !old.startStateId ||
      !head.startStateId
    )
      return inconclusive();
    const oldAttempts = new Map(
      old.attempts.map((item) => [JSON.stringify([item.operationId, item.attemptId]), item]),
    );
    for (const attempt of head.attempts) {
      const identity = JSON.stringify([attempt.operationId, attempt.attemptId]);
      const previousAttempt = oldAttempts.get(identity);
      if (!previousAttempt) continue;
      const relevant = [...old.transitions, ...head.transitions].filter(
        (edge) =>
          ['start', 'cancel', 'reset', 'complete'].includes(edge.kind) &&
          (edge.operationId === undefined || edge.operationId === attempt.operationId),
      );
      if (relevant.some((edge) => !edge.operationId || !edge.attemptId)) return inconclusive();
      const headWitness = witness(head, attempt);
      if (!headWitness) continue;
      const wasReachable = !!witness(old, previousAttempt);
      findings.push({
        flowId: head.id,
        operationId: attempt.operationId,
        attemptId: attempt.attemptId,
        classification: wasReachable ? 'pre-existing' : 'new-reachability',
        path: headWitness,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  findings.sort(
    (a, b) =>
      compare(a.flowId, b.flowId) ||
      compare(a.operationId, b.operationId) ||
      compare(a.attemptId, b.attemptId),
  );
  return {
    version: JOURNEY_CANCEL_PENDING_WORK_VERSION,
    status: 'complete' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [],
    findings,
  };
}
