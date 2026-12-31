/** Compares caller-normalized condition-wait lock-guard control flow; it does not inspect or execute code. */
export const LOCK_CONDITION_GUARD_IDENTITY_VERSION = '1.0.0';

const NODE_LIMIT = 2_000;
const EDGE_LIMIT = 20_000;
const ID_LIMIT = 256;

type NodeKind = 'entry' | 'lock-acquire' | 'lock-release' | 'condition-wait' | 'exit' | 'other';

type GuardState = 'held' | 'not-held' | 'unknown';

export interface LockConditionGuardIdentityNode {
  readonly id: string;
  readonly kind: NodeKind;
  readonly lockId?: string;
  /** False when the acquired or released lock alias cannot be statically resolved. */
  readonly aliasKnown?: boolean;
  readonly operation?: string;
  readonly conditionId?: string;
  readonly guardLockId?: string;
  /** False when the lock associated with the condition cannot be statically resolved. */
  readonly guardAliasKnown?: boolean;
}

export interface LockConditionGuardIdentityEdge {
  readonly from: string;
  readonly to: string;
}

export interface LockConditionGuardIdentityGraph {
  /** False when the caller could not supply every relevant branch, edge, or lock fact. */
  readonly complete: boolean;
  readonly entryId: string;
  readonly nodes: readonly LockConditionGuardIdentityNode[];
  readonly edges: readonly LockConditionGuardIdentityEdge[];
}

export interface LockConditionGuardIdentityInput {
  readonly before: LockConditionGuardIdentityGraph;
  readonly after: LockConditionGuardIdentityGraph;
}

export type LockConditionGuardIdentityInconclusiveReason =
  'incomplete-graph' | 'unknown-lock-alias';

export type LockConditionGuardIdentityDiagnostic =
  | {
      readonly code: 'condition-wait-guard-mismatch';
      readonly operation: string;
      readonly conditionId: string;
      readonly guardLockId: string;
      readonly heldLockIds: readonly string[];
      readonly path: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: LockConditionGuardIdentityInconclusiveReason;
      readonly operation?: string;
      readonly conditionId?: string;
      readonly waitId?: string;
      readonly path?: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface LockConditionGuardIdentityReport {
  readonly validatorVersion: typeof LOCK_CONDITION_GUARD_IDENTITY_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LockConditionGuardIdentityDiagnostic[];
}

type NormalizedNode = {
  id: string;
  kind: NodeKind;
  lockId?: string;
  aliasKnown?: boolean;
  operation?: string;
  conditionId?: string;
  guardLockId?: string;
  guardAliasKnown?: boolean;
};

type NormalizedGraph = {
  complete: boolean;
  entryId: string;
  nodes: Map<string, NormalizedNode>;
  outgoing: Map<string, string[]>;
};

const NODE_KINDS = new Set<string>([
  'entry',
  'lock-acquire',
  'lock-release',
  'condition-wait',
  'exit',
  'other',
]);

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
    !isId(value.entryId) ||
    !Array.isArray(value.nodes) ||
    value.nodes.length > NODE_LIMIT ||
    !Array.isArray(value.edges) ||
    value.edges.length > EDGE_LIMIT
  )
    return invalid();

  const nodes = new Map<string, NormalizedNode>();
  for (const raw of value.nodes) {
    if (!isRecord(raw) || !isId(raw.id) || nodes.has(raw.id)) return invalid();
    if (typeof raw.kind !== 'string' || !NODE_KINDS.has(raw.kind)) return invalid();
    const kind = raw.kind as NodeKind;

    if (kind === 'lock-acquire' || kind === 'lock-release') {
      if (!isId(raw.lockId)) return invalid();
      if (raw.aliasKnown !== undefined && typeof raw.aliasKnown !== 'boolean') return invalid();
      nodes.set(raw.id, {
        id: raw.id,
        kind,
        lockId: raw.lockId,
        aliasKnown: raw.aliasKnown ?? true,
      });
    } else if (kind === 'condition-wait') {
      if (!isId(raw.operation) || !isId(raw.conditionId) || !isId(raw.guardLockId)) {
        return invalid();
      }
      if (raw.guardAliasKnown !== undefined && typeof raw.guardAliasKnown !== 'boolean') {
        return invalid();
      }
      nodes.set(raw.id, {
        id: raw.id,
        kind,
        operation: raw.operation,
        conditionId: raw.conditionId,
        guardLockId: raw.guardLockId,
        guardAliasKnown: raw.guardAliasKnown ?? true,
      });
    } else {
      nodes.set(raw.id, { id: raw.id, kind });
    }
  }

  if (!nodes.has(value.entryId)) return invalid();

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
    entryId: value.entryId,
    nodes,
    outgoing: new Map([...outgoing].map(([id, targets]) => [id, [...targets].sort(compareText)])),
  };
}

function waitKey(node: NormalizedNode): string {
  return `${node.operation!.length}:${node.operation}${node.conditionId}`;
}

function stepGuardState(state: GuardState, node: NormalizedNode, guardLockId: string): GuardState {
  if (node.kind === 'lock-acquire') {
    if (!node.aliasKnown) return state === 'held' ? 'held' : 'unknown';
    if (node.lockId === guardLockId) return 'held';
    return state;
  }
  if (node.kind === 'lock-release') {
    if (!node.aliasKnown) return state === 'not-held' ? 'not-held' : 'unknown';
    if (node.lockId === guardLockId) return 'not-held';
    return state;
  }
  return state;
}

type WaitReachability = {
  notHeldPath: string[] | null;
  unknownPath: string[] | null;
};

/**
 * Propagates definite held-lock state for a single guard across the bounded CFG.
 * Returns the shortest lexically stable witness path for `not-held` and `unknown` arrivals.
 */
function analyzeWaitGuard(
  graph: NormalizedGraph,
  targetWaitId: string,
  guardLockId: string,
): WaitReachability {
  const entryNode = graph.nodes.get(graph.entryId)!;
  const initialState = stepGuardState('not-held', entryNode, guardLockId);
  const startKey = `${graph.entryId}\0${initialState}`;
  const visited = new Set<string>([startKey]);
  const queue: Array<{ nodeId: string; state: GuardState; path: string[] }> = [
    { nodeId: graph.entryId, state: initialState, path: [graph.entryId] },
  ];

  let notHeldPath: string[] | null = null;
  let unknownPath: string[] | null = null;

  for (let cursor = 0; cursor < queue.length; cursor++) {
    const current = queue[cursor]!;
    if (current.nodeId === targetWaitId) {
      if (current.state === 'not-held' && notHeldPath === null) {
        notHeldPath = current.path;
      } else if (current.state === 'unknown' && unknownPath === null) {
        unknownPath = current.path;
      }
      if (notHeldPath !== null && unknownPath !== null) break;
    }

    for (const nextId of graph.outgoing.get(current.nodeId) ?? []) {
      const nextNode = graph.nodes.get(nextId)!;
      const nextState = stepGuardState(current.state, nextNode, guardLockId);
      const visitKey = `${nextId}\0${nextState}`;
      if (visited.has(visitKey)) continue;
      visited.add(visitKey);
      queue.push({ nodeId: nextId, state: nextState, path: [...current.path, nextId] });
    }
  }

  return { notHeldPath, unknownPath };
}

function definitelyHeldAlongPath(graph: NormalizedGraph, path: readonly string[]): string[] {
  const held = new Set<string>();
  for (const nodeId of path) {
    const node = graph.nodes.get(nodeId)!;
    if (node.kind === 'lock-acquire' && node.aliasKnown) {
      held.add(node.lockId!);
    } else if (node.kind === 'lock-release') {
      if (node.aliasKnown) {
        held.delete(node.lockId!);
      } else {
        held.clear();
      }
    }
  }
  return [...held].sort(compareText);
}

/**
 * Compares explicit condition-wait operations across two normalized control-flow graphs
 * and reports newly introduced mismatches between the condition's guard lock and held locks.
 */
export function compareLockConditionGuardIdentity(
  input: LockConditionGuardIdentityInput,
): LockConditionGuardIdentityReport {
  if (!isRecord(input)) return invalid();
  const before = normalizeGraph(input.before);
  const after = normalizeGraph(input.after);

  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOCK_CONDITION_GUARD_IDENTITY_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomplete-graph',
          evidenceLevel: 'model_inferred',
        },
      ],
    };
  }

  const beforeWaitGroups = new Map<string, NormalizedNode[]>();
  for (const node of before.nodes.values()) {
    if (node.kind !== 'condition-wait') continue;
    const key = waitKey(node);
    beforeWaitGroups.set(key, [...(beforeWaitGroups.get(key) ?? []), node]);
  }

  const afterWaits = [...after.nodes.values()]
    .filter((node) => node.kind === 'condition-wait')
    .sort(
      (left, right) => compareText(waitKey(left), waitKey(right)) || compareText(left.id, right.id),
    );

  const diagnostics: LockConditionGuardIdentityDiagnostic[] = [];
  let hasInconclusive = false;

  for (const wait of afterWaits) {
    const key = waitKey(wait);
    const oldWaits = beforeWaitGroups.get(key) ?? [];
    if (oldWaits.length === 0) continue;

    if (!wait.guardAliasKnown) {
      hasInconclusive = true;
      diagnostics.push({
        code: 'inconclusive',
        reason: 'unknown-lock-alias',
        operation: wait.operation!,
        conditionId: wait.conditionId!,
        waitId: wait.id,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    const beforeMismatchedIds = new Set<string>();
    let beforeHadUnknown = false;
    for (const oldWait of oldWaits) {
      if (!oldWait.guardAliasKnown) {
        beforeHadUnknown = true;
        continue;
      }
      const oldReach = analyzeWaitGuard(before, oldWait.id, oldWait.guardLockId!);
      if (oldReach.notHeldPath !== null) {
        beforeMismatchedIds.add(oldWait.id);
      } else if (oldReach.unknownPath !== null) {
        beforeHadUnknown = true;
      }
    }

    const afterReach = analyzeWaitGuard(after, wait.id, wait.guardLockId!);
    if (afterReach.notHeldPath !== null && !beforeMismatchedIds.has(wait.id)) {
      if (beforeHadUnknown) {
        hasInconclusive = true;
        diagnostics.push({
          code: 'inconclusive',
          reason: 'unknown-lock-alias',
          operation: wait.operation!,
          conditionId: wait.conditionId!,
          waitId: wait.id,
          path: afterReach.notHeldPath,
          evidenceLevel: 'model_inferred',
        });
      } else {
        diagnostics.push({
          code: 'condition-wait-guard-mismatch',
          operation: wait.operation!,
          conditionId: wait.conditionId!,
          guardLockId: wait.guardLockId!,
          heldLockIds: definitelyHeldAlongPath(after, afterReach.notHeldPath),
          path: afterReach.notHeldPath,
          evidenceLevel: 'model_inferred',
        });
      }
    } else if (afterReach.unknownPath !== null && !beforeMismatchedIds.has(wait.id)) {
      hasInconclusive = true;
      diagnostics.push({
        code: 'inconclusive',
        reason: 'unknown-lock-alias',
        operation: wait.operation!,
        conditionId: wait.conditionId!,
        waitId: wait.id,
        path: afterReach.unknownPath,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  return {
    validatorVersion: LOCK_CONDITION_GUARD_IDENTITY_VERSION,
    status: hasInconclusive ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
