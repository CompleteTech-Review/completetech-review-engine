/** Finds normalized paths where a successful condition predicate check is invalidated before use. */
export const CONDITION_RECHECK_INVALIDATION_VERSION = '1.0.0';

const NODE_LIMIT = 2_000;
const EDGE_LIMIT = 20_000;
const ID_LIMIT = 256;
const DIAGNOSTIC_LIMIT = 200;

type Kind = 'wait-return' | 'predicate-check' | 'invalidate-state' | 'guarded-use' | 'other';
interface Node {
  readonly id: string;
  readonly kind: Kind;
  readonly operation?: string;
  readonly conditionId?: string;
  readonly stateId?: string;
  readonly predicateId?: string;
}
interface Graph {
  readonly complete: boolean;
  readonly nodes: readonly Node[];
  readonly edges: readonly { from: string; to: string }[];
}
export interface ConditionRecheckInvalidationInput {
  readonly before: Graph;
  readonly after: Graph;
}
export type ConditionRecheckInvalidationDiagnostic =
  | {
      readonly code: 'predicate-recheck-invalidated-before-use';
      readonly operation: string;
      readonly conditionId: string;
      readonly stateId: string;
      readonly predicateId: string;
      readonly invalidationOperation: string;
      readonly path: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };
export interface ConditionRecheckInvalidationReport {
  readonly validatorVersion: typeof CONDITION_RECHECK_INVALIDATION_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ConditionRecheckInvalidationDiagnostic[];
}
interface Normalized {
  complete: boolean;
  nodes: Map<string, Node>;
  outgoing: Map<string, string[]>;
}
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const record = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x);
function id(x: unknown): x is string {
  if (typeof x !== 'string' || x.length === 0 || x.length > ID_LIMIT) return false;
  for (let i = 0; i < x.length; i++) {
    const c = x.charCodeAt(i);
    if (c <= 31 || c === 127) return false;
  }
  return true;
}
function normalize(value: unknown): Normalized {
  if (
    !record(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.nodes) ||
    value.nodes.length > NODE_LIMIT ||
    !Array.isArray(value.edges) ||
    value.edges.length > EDGE_LIMIT
  )
    return invalid();
  const nodes = new Map<string, Node>();
  for (const raw of value.nodes) {
    if (
      !record(raw) ||
      !id(raw.id) ||
      nodes.has(raw.id) ||
      !['wait-return', 'predicate-check', 'invalidate-state', 'guarded-use', 'other'].includes(
        raw.kind as string,
      )
    )
      return invalid();
    const kind = raw.kind as Kind;
    if (kind === 'wait-return' && (!id(raw.operation) || !id(raw.conditionId) || !id(raw.stateId)))
      return invalid();
    if (
      (kind === 'predicate-check' || kind === 'guarded-use') &&
      (!id(raw.stateId) || !id(raw.predicateId))
    )
      return invalid();
    if (kind === 'invalidate-state' && (!id(raw.stateId) || !id(raw.operation))) return invalid();
    nodes.set(raw.id, raw as unknown as Node);
  }
  const out = new Map<string, Set<string>>();
  for (const edge of value.edges) {
    if (
      !record(edge) ||
      !id(edge.from) ||
      !id(edge.to) ||
      !nodes.has(edge.from) ||
      !nodes.has(edge.to)
    )
      return invalid();
    let targets = out.get(edge.from);
    if (!targets) out.set(edge.from, (targets = new Set()));
    targets.add(edge.to);
  }
  return {
    complete: value.complete,
    nodes,
    outgoing: new Map([...out].map(([k, v]) => [k, [...v].sort(cmp)])),
  };
}
interface Witness {
  wait: Node;
  use: Node;
  invalidation: Node;
  path: string[];
}
function find(graph: Normalized): Witness[] {
  const found: Witness[] = [];
  const waits = [...graph.nodes.values()]
    .filter((n) => n.kind === 'wait-return')
    .sort((a, b) => cmp(a.id, b.id));
  for (const wait of waits) {
    const uses = [...graph.nodes.values()]
      .filter((n) => n.kind === 'guarded-use' && n.stateId === wait.stateId)
      .sort((a, b) => cmp(a.id, b.id));
    for (const use of uses) {
      // Track the exact wait, protected state, and predicate. Rechecking clears prior invalidation.
      const queue: { id: string; checked: boolean; invalidation: Node | null; path: string[] }[] = [
        { id: wait.id, checked: false, invalidation: null, path: [wait.id] },
      ];
      const seen = new Set<string>();
      for (let cursor = 0; cursor < queue.length; cursor++) {
        const current = queue[cursor]!;
        for (const nextId of graph.outgoing.get(current.id) ?? []) {
          const next = graph.nodes.get(nextId)!;
          let checked = current.checked;
          let invalidation = current.invalidation;
          if (
            next.kind === 'predicate-check' &&
            next.stateId === wait.stateId &&
            next.predicateId === use.predicateId
          ) {
            checked = true;
            invalidation = null;
          }
          if (next.kind === 'invalidate-state' && next.stateId === wait.stateId && checked)
            invalidation = next;
          const path = [...current.path, nextId];
          if (next.id === use.id && invalidation) found.push({ wait, use, invalidation, path });
          const stateKey = `${nextId}\0${checked ? 1 : 0}\0${invalidation?.id ?? ''}`;
          if (!seen.has(stateKey)) {
            seen.add(stateKey);
            queue.push({ id: nextId, checked, invalidation, path });
          }
        }
      }
    }
  }
  return found;
}
function key(w: Witness): string {
  return `${w.wait.operation!.length}:${w.wait.operation}${w.wait.conditionId!.length}:${w.wait.conditionId}${w.wait.stateId!.length}:${w.wait.stateId}${w.use.predicateId!.length}:${w.use.predicateId}:${w.use.id}`;
}
/** Compare caller-normalized graphs. This is model evidence; it does not execute source or schedule threads. */
export function compareConditionRecheckInvalidation(
  input: ConditionRecheckInvalidationInput,
): ConditionRecheckInvalidationReport {
  if (!record(input)) return invalid();
  const before = normalize(input.before);
  const after = normalize(input.after);
  const inconclusive = (): ConditionRecheckInvalidationReport => ({
    validatorVersion: CONDITION_RECHECK_INVALIDATION_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  });
  if (!before.complete || !after.complete) return inconclusive();
  const old = new Set(find(before).map((w) => `${key(w)}:${w.invalidation.operation}`));
  const witnesses = find(after).sort(
    (a, b) =>
      cmp(key(a), key(b)) ||
      cmp(a.invalidation.operation!, b.invalidation.operation!) ||
      a.path.length - b.path.length ||
      cmp(a.path.join('\0'), b.path.join('\0')),
  );
  const emitted = new Set<string>();
  const diagnostics: ConditionRecheckInvalidationDiagnostic[] = [];
  for (const w of witnesses) {
    const k = `${key(w)}:${w.invalidation.operation}`;
    if (old.has(k) || emitted.has(k)) continue;
    emitted.add(k);
    diagnostics.push({
      code: 'predicate-recheck-invalidated-before-use',
      operation: w.wait.operation!,
      conditionId: w.wait.conditionId!,
      stateId: w.wait.stateId!,
      predicateId: w.use.predicateId!,
      invalidationOperation: w.invalidation.operation!,
      path: w.path,
      evidenceLevel: 'model_inferred',
    });
    if (diagnostics.length === DIAGNOSTIC_LIMIT) break;
  }
  return {
    validatorVersion: CONDITION_RECHECK_INVALIDATION_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
