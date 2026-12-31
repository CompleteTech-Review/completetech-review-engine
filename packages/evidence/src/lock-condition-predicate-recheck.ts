/** Compares caller-normalized condition-wait control flow; it does not inspect or execute code. */
export const LOCK_CONDITION_PREDICATE_RECHECK_VERSION = '1.0.0';

const NODE_LIMIT = 2_000;
const EDGE_LIMIT = 20_000;
const ID_LIMIT = 256;

type NodeKind = 'wait-return' | 'predicate-check' | 'guarded-use' | 'exit' | 'other';

export interface LockConditionPredicateNode {
  readonly id: string;
  readonly kind: NodeKind;
  readonly operation?: string;
  readonly conditionId?: string;
  readonly stateId?: string;
  readonly predicateId?: string;
}

export interface LockConditionPredicateEdge {
  readonly from: string;
  readonly to: string;
}

export interface LockConditionPredicateGraph {
  /** False when the caller could not supply every relevant branch and edge. */
  readonly complete: boolean;
  readonly nodes: readonly LockConditionPredicateNode[];
  readonly edges: readonly LockConditionPredicateEdge[];
}

export interface LockConditionPredicateRecheckInput {
  readonly before: LockConditionPredicateGraph;
  readonly after: LockConditionPredicateGraph;
}

export type LockConditionPredicateRecheckDiagnostic =
  | {
      readonly code: 'predicate-not-rechecked-after-wait';
      readonly operation: string;
      readonly conditionId: string;
      readonly stateId: string;
      readonly predicateId: string;
      readonly path: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface LockConditionPredicateRecheckReport {
  readonly validatorVersion: typeof LOCK_CONDITION_PREDICATE_RECHECK_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LockConditionPredicateRecheckDiagnostic[];
}

type NormalizedGraph = {
  complete: boolean;
  nodes: Map<string, LockConditionPredicateNode>;
  outgoing: Map<string, string[]>;
};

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
  const nodes = new Map<string, LockConditionPredicateNode>();
  for (const raw of value.nodes) {
    if (!isRecord(raw) || !isId(raw.id) || nodes.has(raw.id)) return invalid();
    if (
      !['wait-return', 'predicate-check', 'guarded-use', 'exit', 'other'].includes(
        raw.kind as string,
      )
    )
      return invalid();
    const kind = raw.kind as NodeKind;
    if (kind === 'wait-return') {
      if (!isId(raw.operation) || !isId(raw.conditionId) || !isId(raw.stateId)) return invalid();
    } else if (kind === 'predicate-check' || kind === 'guarded-use') {
      if (!isId(raw.predicateId) || !isId(raw.stateId)) return invalid();
    }
    nodes.set(raw.id, {
      id: raw.id,
      kind,
      ...(kind === 'wait-return'
        ? {
            operation: raw.operation as string,
            conditionId: raw.conditionId as string,
            stateId: raw.stateId as string,
          }
        : {}),
      ...(kind === 'predicate-check' || kind === 'guarded-use'
        ? { predicateId: raw.predicateId as string, stateId: raw.stateId as string }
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

function waitKey(node: LockConditionPredicateNode): string {
  return `${node.operation!.length}:${node.operation}${node.conditionId!.length}:${node.conditionId}${node.stateId}`;
}
function useKey(node: LockConditionPredicateNode): string {
  return `${node.stateId!.length}:${node.stateId}${node.predicateId}`;
}

/** Finds the shortest lexically stable path from a wait return to a matching guarded use without its predicate check. */
function uncheckedPath(
  graph: NormalizedGraph,
  start: string,
  guardedUse: LockConditionPredicateNode,
): string[] | null {
  const queue: string[][] = [[start]];
  const visited = new Set([start]);
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const path = queue[cursor]!;
    const currentId = path[path.length - 1]!;
    for (const nextId of graph.outgoing.get(currentId) ?? []) {
      if (visited.has(nextId)) continue;
      const next = graph.nodes.get(nextId)!;
      if (
        next.kind === 'predicate-check' &&
        next.stateId === guardedUse.stateId &&
        next.predicateId === guardedUse.predicateId
      )
        continue;
      const nextPath = [...path, nextId];
      if (next.kind === 'guarded-use' && useKey(next) === useKey(guardedUse)) return nextPath;
      visited.add(nextId);
      queue.push(nextPath);
    }
  }
  return null;
}

/** Caller supplies stable operation/condition/state identities and complete normalized control flow. */
export function compareLockConditionPredicateRecheck(
  input: LockConditionPredicateRecheckInput,
): LockConditionPredicateRecheckReport {
  if (!isRecord(input)) return invalid();
  const before = normalizeGraph(input.before);
  const after = normalizeGraph(input.after);
  const inconclusive = (): LockConditionPredicateRecheckReport => ({
    validatorVersion: LOCK_CONDITION_PREDICATE_RECHECK_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  });
  if (!before.complete || !after.complete) return inconclusive();

  const beforeWaits = new Map<string, LockConditionPredicateNode[]>();
  for (const node of before.nodes.values()) {
    if (node.kind !== 'wait-return') continue;
    const key = waitKey(node);
    beforeWaits.set(key, [...(beforeWaits.get(key) ?? []), node]);
  }
  const diagnostics: LockConditionPredicateRecheckDiagnostic[] = [];
  const afterWaits = [...after.nodes.values()]
    .filter((node) => node.kind === 'wait-return')
    .sort(
      (left, right) => compareText(waitKey(left), waitKey(right)) || compareText(left.id, right.id),
    );
  for (const wait of afterWaits) {
    const oldWaits = beforeWaits.get(waitKey(wait)) ?? [];
    if (oldWaits.length === 0) continue;
    const uses = [...after.nodes.values()]
      .filter((node) => node.kind === 'guarded-use' && node.stateId === wait.stateId)
      .sort(
        (left, right) => compareText(useKey(left), useKey(right)) || compareText(left.id, right.id),
      );
    for (const guardedUse of uses) {
      const path = uncheckedPath(after, wait.id, guardedUse);
      if (!path) continue;
      const existedBefore = oldWaits.some((oldWait) =>
        [...before.nodes.values()].some(
          (oldUse) =>
            oldUse.kind === 'guarded-use' &&
            useKey(oldUse) === useKey(guardedUse) &&
            uncheckedPath(before, oldWait.id, oldUse),
        ),
      );
      if (existedBefore) continue;
      diagnostics.push({
        code: 'predicate-not-rechecked-after-wait',
        operation: wait.operation!,
        conditionId: wait.conditionId!,
        stateId: wait.stateId!,
        predicateId: guardedUse.predicateId!,
        path,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return {
    validatorVersion: LOCK_CONDITION_PREDICATE_RECHECK_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
