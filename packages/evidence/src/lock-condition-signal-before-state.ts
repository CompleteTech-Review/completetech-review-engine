/** Compares caller-normalized producer signaling order; it does not inspect or execute code. */
export const LOCK_CONDITION_SIGNAL_BEFORE_STATE_VERSION = '1.0.0';

const NODE_LIMIT = 2_000;
const EDGE_LIMIT = 20_000;
const ID_LIMIT = 256;
const WITNESS_PATH_LIMIT = 128;

type NodeKind = 'signal' | 'unlock' | 'predicate-update' | 'exit' | 'other';

export interface LockConditionSignalNode {
  readonly id: string;
  readonly kind: NodeKind;
  readonly operation?: string;
  readonly guardId?: string;
  readonly conditionId?: string;
  readonly predicateId?: string;
}

export interface LockConditionSignalEdge {
  readonly from: string;
  readonly to: string;
}

export interface LockConditionSignalGraph {
  /** False when the caller could not supply every relevant branch and edge. */
  readonly complete: boolean;
  readonly nodes: readonly LockConditionSignalNode[];
  readonly edges: readonly LockConditionSignalEdge[];
}

export interface LockConditionSignalBeforeStateInput {
  readonly before: LockConditionSignalGraph;
  readonly after: LockConditionSignalGraph;
}

export type LockConditionSignalBeforeStateDiagnostic =
  | {
      readonly code: 'possible-missed-wakeup-signal-before-state';
      readonly operation: string;
      readonly guardId: string;
      readonly conditionId: string;
      readonly predicateId: string;
      readonly path: readonly string[];
      readonly pathTruncated?: true;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface LockConditionSignalBeforeStateReport {
  readonly validatorVersion: typeof LOCK_CONDITION_SIGNAL_BEFORE_STATE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LockConditionSignalBeforeStateDiagnostic[];
}

type NormalizedGraph = {
  complete: boolean;
  nodes: Map<string, LockConditionSignalNode>;
  outgoing: Map<string, string[]>;
};

const NODE_KINDS: readonly NodeKind[] = ['signal', 'unlock', 'predicate-update', 'exit', 'other'];

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
function isId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > ID_LIMIT) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

function normalizeGraph(value: unknown): NormalizedGraph {
  if (
    !isRecord(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.nodes) ||
    value.nodes.length > NODE_LIMIT ||
    !Array.isArray(value.edges) ||
    value.edges.length > EDGE_LIMIT
  )
    return invalid();
  const nodes = new Map<string, LockConditionSignalNode>();
  for (const raw of value.nodes) {
    if (!isRecord(raw) || !isId(raw.id) || nodes.has(raw.id)) return invalid();
    if (!NODE_KINDS.includes(raw.kind as NodeKind)) return invalid();
    const kind = raw.kind as NodeKind;
    if (kind === 'signal') {
      if (!isId(raw.operation) || !isId(raw.guardId) || !isId(raw.conditionId)) return invalid();
    } else if (kind === 'unlock') {
      if (!isId(raw.guardId)) return invalid();
    } else if (kind === 'predicate-update') {
      if (!isId(raw.guardId) || !isId(raw.predicateId)) return invalid();
    }
    nodes.set(raw.id, {
      id: raw.id,
      kind,
      ...(kind === 'signal'
        ? {
            operation: raw.operation as string,
            guardId: raw.guardId as string,
            conditionId: raw.conditionId as string,
          }
        : {}),
      ...(kind === 'unlock' ? { guardId: raw.guardId as string } : {}),
      ...(kind === 'predicate-update'
        ? { guardId: raw.guardId as string, predicateId: raw.predicateId as string }
        : {}),
    });
  }
  const outgoing = new Map<string, Set<string>>();
  for (const raw of value.edges) {
    if (
      !isRecord(raw) ||
      !isId(raw.from) ||
      !isId(raw.to) ||
      !nodes.has(raw.from) ||
      !nodes.has(raw.to)
    )
      return invalid();
    let targets = outgoing.get(raw.from);
    if (!targets) outgoing.set(raw.from, (targets = new Set()));
    targets.add(raw.to);
  }
  return {
    complete: value.complete,
    nodes,
    outgoing: new Map([...outgoing].map(([id, targets]) => [id, [...targets].sort(compareText)])),
  };
}

function signalKey(node: LockConditionSignalNode): string {
  return `${node.operation!.length}:${node.operation}${node.guardId!.length}:${node.guardId}${node.conditionId}`;
}

function updateKey(node: LockConditionSignalNode): string {
  return `${node.guardId!.length}:${node.guardId}${node.predicateId}`;
}

function isMatchingSignal(
  node: LockConditionSignalNode,
  guardId: string,
  conditionId: string,
): boolean {
  return node.kind === 'signal' && node.guardId === guardId && node.conditionId === conditionId;
}

/**
 * Iterative 3-color DFS from a predicate-update node to find a deterministic continuation
 * that exits, terminates, or loops without passing through a matching signal notification.
 */
function findUnnotifiedSuffix(
  graph: NormalizedGraph,
  startId: string,
  guardId: string,
  conditionId: string,
): string[] | null {
  const state = new Map<string, 'gray' | 'black'>();
  const stack: string[] = [startId];
  const frames: Array<{ id: string; nextIndex: number }> = [{ id: startId, nextIndex: 0 }];
  state.set(startId, 'gray');

  while (frames.length > 0) {
    const frame = frames[frames.length - 1]!;
    const node = graph.nodes.get(frame.id)!;
    const targets = graph.outgoing.get(frame.id) ?? [];
    if (node.kind === 'exit' || targets.length === 0) return [...stack];

    if (frame.nextIndex >= targets.length) {
      state.set(frame.id, 'black');
      frames.pop();
      stack.pop();
      continue;
    }

    const nextId = targets[frame.nextIndex++]!;
    const nextNode = graph.nodes.get(nextId)!;
    if (isMatchingSignal(nextNode, guardId, conditionId)) continue;

    const nextState = state.get(nextId);
    if (nextState === 'gray') return [...stack, nextId];
    if (nextState === 'black') continue;

    state.set(nextId, 'gray');
    stack.push(nextId);
    frames.push({ id: nextId, nextIndex: 0 });
  }
  return null;
}

/**
 * Finds the shortest lexically stable path from `signal` through `unlock(guardId)` to
 * `updateNode` that subsequently completes or loops without a further signal on `(guardId, conditionId)`.
 */
function signalBeforeStatePath(
  graph: NormalizedGraph,
  signal: LockConditionSignalNode,
  updateNode: LockConditionSignalNode,
): string[] | null {
  const guardId = signal.guardId!;
  const conditionId = signal.conditionId!;
  const startKey = `${signal.id}\0signaled`;
  const queue: Array<{ id: string; phase: 'signaled' | 'unlocked'; path: string[] }> = [
    { id: signal.id, phase: 'signaled', path: [signal.id] },
  ];
  const visited = new Set<string>([startKey]);

  for (let cursor = 0; cursor < queue.length; cursor++) {
    const current = queue[cursor]!;
    for (const nextId of graph.outgoing.get(current.id) ?? []) {
      const next = graph.nodes.get(nextId)!;
      if (current.phase === 'unlocked' && next.id === updateNode.id) {
        const suffix = findUnnotifiedSuffix(graph, nextId, guardId, conditionId);
        if (suffix) return [...current.path, ...suffix];
      }

      const nextPhase: 'signaled' | 'unlocked' =
        current.phase === 'unlocked' || (next.kind === 'unlock' && next.guardId === guardId)
          ? 'unlocked'
          : 'signaled';
      const visitKey = `${nextId}\0${nextPhase}`;
      if (visited.has(visitKey)) continue;
      visited.add(visitKey);
      queue.push({ id: nextId, phase: nextPhase, path: [...current.path, nextId] });
    }
  }
  return null;
}

function boundPath(path: readonly string[]): { path: readonly string[]; pathTruncated?: true } {
  if (path.length <= WITNESS_PATH_LIMIT) return { path };
  return { path: path.slice(0, WITNESS_PATH_LIMIT), pathTruncated: true };
}

/** Caller supplies stable operation/guard/condition/predicate identities and complete normalized control flow. */
export function compareLockConditionSignalBeforeState(
  input: LockConditionSignalBeforeStateInput,
): LockConditionSignalBeforeStateReport {
  if (!isRecord(input)) return invalid();
  const before = normalizeGraph(input.before);
  const after = normalizeGraph(input.after);
  const inconclusive = (): LockConditionSignalBeforeStateReport => ({
    validatorVersion: LOCK_CONDITION_SIGNAL_BEFORE_STATE_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  });
  if (!before.complete || !after.complete) return inconclusive();

  const beforeSignals = new Map<string, LockConditionSignalNode[]>();
  for (const node of before.nodes.values()) {
    if (node.kind !== 'signal') continue;
    const key = signalKey(node);
    beforeSignals.set(key, [...(beforeSignals.get(key) ?? []), node]);
  }

  const diagnostics: LockConditionSignalBeforeStateDiagnostic[] = [];
  const afterSignals = [...after.nodes.values()]
    .filter((node) => node.kind === 'signal')
    .sort(
      (left, right) =>
        compareText(signalKey(left), signalKey(right)) || compareText(left.id, right.id),
    );
  const afterSignalGroups = new Map<string, LockConditionSignalNode[]>();
  for (const signal of afterSignals) {
    const key = signalKey(signal);
    afterSignalGroups.set(key, [...(afterSignalGroups.get(key) ?? []), signal]);
  }

  for (const [key, signals] of afterSignalGroups) {
    const oldSignals = beforeSignals.get(key) ?? [];
    if (oldSignals.length === 0) continue;
    const guardId = signals[0]!.guardId!;
    const updates = [...after.nodes.values()].filter(
      (node) => node.kind === 'predicate-update' && node.guardId === guardId,
    );
    const updateKeys = [...new Set(updates.map(updateKey))].sort(compareText);
    for (const keyForUpdate of updateKeys) {
      const beforeBad = new Map<string, { node: LockConditionSignalNode; path: string[] }>();
      for (const oldSignal of oldSignals) {
        for (const oldUpdate of before.nodes.values()) {
          if (oldUpdate.kind !== 'predicate-update' || updateKey(oldUpdate) !== keyForUpdate)
            continue;
          const path = signalBeforeStatePath(before, oldSignal, oldUpdate);
          if (path && !beforeBad.has(oldUpdate.id)) {
            beforeBad.set(oldUpdate.id, { node: oldUpdate, path });
          }
        }
      }

      const afterBad = new Map<
        string,
        { node: LockConditionSignalNode; signal: LockConditionSignalNode; path: string[] }
      >();
      for (const updateNode of updates.filter((node) => updateKey(node) === keyForUpdate)) {
        for (const signal of signals) {
          const path = signalBeforeStatePath(after, signal, updateNode);
          if (path) {
            afterBad.set(updateNode.id, { node: updateNode, signal, path });
            break;
          }
        }
      }

      const newUpdates = [...afterBad.values()]
        .filter(({ node: updateNode }) => !beforeBad.has(updateNode.id))
        .sort((left, right) => compareText(left.node.id, right.node.id));
      for (const { node: updateNode, signal, path } of newUpdates) {
        const bounded = boundPath(path);
        diagnostics.push({
          code: 'possible-missed-wakeup-signal-before-state',
          operation: signal.operation!,
          guardId: signal.guardId!,
          conditionId: signal.conditionId!,
          predicateId: updateNode.predicateId!,
          ...bounded,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  return {
    validatorVersion: LOCK_CONDITION_SIGNAL_BEFORE_STATE_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
