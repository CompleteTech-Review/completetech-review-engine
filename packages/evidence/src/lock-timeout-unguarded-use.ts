/** Compares caller-normalized lock acquisition control flow; it never inspects or executes code. */
export const LOCK_TIMEOUT_UNGUARDED_USE_VERSION = '1.0.0';

const NODE_LIMIT = 2_000;
const EDGE_LIMIT = 20_000;
const ID_LIMIT = 256;
const STATE_LIMIT = 100_000;

type NodeKind = 'acquire' | 'release' | 'access' | 'exit' | 'other';
type Branch = 'success' | 'timeout' | 'next';

export interface LockTimeoutNode {
  readonly id: string;
  readonly kind: NodeKind;
  readonly operation?: string;
  readonly lockId?: string;
  readonly requiredLocks?: readonly string[];
}
export interface LockTimeoutEdge {
  readonly from: string;
  readonly to: string;
  readonly branch?: Branch;
}
export interface LockTimeoutGraph {
  readonly complete: boolean;
  readonly nodes: readonly LockTimeoutNode[];
  readonly edges: readonly LockTimeoutEdge[];
}
export interface LockTimeoutUnguardedUseInput {
  readonly before: LockTimeoutGraph;
  readonly after: LockTimeoutGraph;
}
export type LockTimeoutUnguardedUseDiagnostic =
  | {
      readonly code: 'timeout-unguarded-use';
      readonly operation: string;
      readonly accessId: string;
      readonly lockId: string;
      readonly path: readonly string[];
      readonly edgeOutcomes: readonly Branch[];
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };
export interface LockTimeoutUnguardedUseReport {
  readonly validatorVersion: typeof LOCK_TIMEOUT_UNGUARDED_USE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LockTimeoutUnguardedUseDiagnostic[];
}

type NormalizedGraph = {
  complete: boolean;
  nodes: Map<string, LockTimeoutNode>;
  outgoing: Map<string, Array<{ to: string; branch: Branch }>>;
};
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
function id(v: unknown): v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > ID_LIMIT) return false;
  for (let i = 0; i < v.length; i++) {
    const c = v.charCodeAt(i);
    if (c <= 31 || c === 127) return false;
  }
  return true;
}
function normalize(value: unknown): NormalizedGraph {
  if (
    !record(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.nodes) ||
    value.nodes.length > NODE_LIMIT ||
    !Array.isArray(value.edges) ||
    value.edges.length > EDGE_LIMIT
  )
    return invalid();
  const nodes = new Map<string, LockTimeoutNode>();
  for (const raw of value.nodes) {
    if (
      !record(raw) ||
      !id(raw.id) ||
      nodes.has(raw.id) ||
      !['acquire', 'release', 'access', 'exit', 'other'].includes(raw.kind as string)
    )
      return invalid();
    const kind = raw.kind as NodeKind;
    if ((kind === 'acquire' || kind === 'release') && (!id(raw.operation) || !id(raw.lockId)))
      return invalid();
    if (kind === 'access') {
      if (
        !id(raw.operation) ||
        !Array.isArray(raw.requiredLocks) ||
        raw.requiredLocks.length === 0 ||
        raw.requiredLocks.length > 64 ||
        !raw.requiredLocks.every(id) ||
        new Set(raw.requiredLocks).size !== raw.requiredLocks.length
      )
        return invalid();
    }
    nodes.set(raw.id, {
      id: raw.id,
      kind,
      ...(kind === 'acquire' || kind === 'release'
        ? { operation: raw.operation as string, lockId: raw.lockId as string }
        : {}),
      ...(kind === 'access'
        ? {
            operation: raw.operation as string,
            requiredLocks: [...(raw.requiredLocks as string[])].sort(cmp),
          }
        : {}),
    });
  }
  const outgoing = new Map<string, Array<{ to: string; branch: Branch }>>();
  const seen = new Set<string>();
  for (const raw of value.edges) {
    if (!record(raw) || !id(raw.from) || !id(raw.to) || !nodes.has(raw.from) || !nodes.has(raw.to))
      return invalid();
    const from = nodes.get(raw.from)!;
    const branch = raw.branch === undefined ? 'next' : raw.branch;
    if (!['success', 'timeout', 'next'].includes(branch as string)) return invalid();
    if (from.kind === 'acquire' ? branch === 'next' : branch !== 'next') return invalid();
    const key = `${raw.from.length}:${raw.from}${raw.to.length}:${raw.to}:${branch}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const list = outgoing.get(raw.from) ?? [];
    list.push({ to: raw.to, branch: branch as Branch });
    outgoing.set(raw.from, list);
  }
  for (const list of outgoing.values())
    list.sort((a, b) => cmp(a.to, b.to) || cmp(a.branch, b.branch));
  return { complete: value.complete, nodes, outgoing };
}
type Witness = {
  operation: string;
  accessId: string;
  lockId: string;
  path: string[];
  edgeOutcomes: Branch[];
};
function walk(graph: NormalizedGraph): { results: Map<string, Witness>; exhausted: boolean } {
  // Include any normalized entry node by treating graph roots as possible starts.
  const incoming = new Set<string>();
  for (const edges of graph.outgoing.values()) for (const edge of edges) incoming.add(edge.to);
  const roots = [...graph.nodes.keys()].filter((n) => !incoming.has(n)).sort(cmp);
  const queue: Array<{
    node: string;
    held: readonly string[];
    path: string[];
    edgeOutcomes: Branch[];
  }> = roots.map((node) => ({ node, held: [], path: [node], edgeOutcomes: [] }));
  const visited = new Set<string>();
  const results = new Map<string, Witness>();
  let states = 0;
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const state = queue[cursor]!;
    const key = `${state.node}\0${state.held.join('\0')}`;
    if (visited.has(key)) continue;
    visited.add(key);
    if (++states > STATE_LIMIT) return { results, exhausted: true };
    const node = graph.nodes.get(state.node)!;
    const held = new Set(state.held);
    if (node.kind === 'acquire') {
      // Edge outcome is applied below, preserving success and timeout as distinct states.
    } else if (node.kind === 'release') held.delete(node.lockId!);
    else if (node.kind === 'access') {
      for (const lockId of node.requiredLocks!)
        if (!held.has(lockId)) {
          const resultKey = `${node.operation!.length}:${node.operation}${node.id.length}:${node.id}${lockId}`;
          if (!results.has(resultKey))
            results.set(resultKey, {
              operation: node.operation!,
              accessId: node.id,
              lockId,
              path: state.path,
              edgeOutcomes: state.edgeOutcomes,
            });
        }
    }
    for (const edge of graph.outgoing.get(state.node) ?? []) {
      const nextHeld = new Set(held);
      if (node.kind === 'acquire' && edge.branch === 'success') nextHeld.add(node.lockId!);
      queue.push({
        node: edge.to,
        held: [...nextHeld].sort(cmp),
        path: [...state.path, edge.to],
        edgeOutcomes: [...state.edgeOutcomes, edge.branch],
      });
    }
  }
  return { results, exhausted: false };
}
/** Reports newly reachable accesses without their caller-declared lock requirements. */
export function compareLockTimeoutUnguardedUse(
  input: LockTimeoutUnguardedUseInput,
): LockTimeoutUnguardedUseReport {
  if (!record(input)) return invalid();
  const before = normalize(input.before);
  const after = normalize(input.after);
  const inconclusive = (): LockTimeoutUnguardedUseReport => ({
    validatorVersion: LOCK_TIMEOUT_UNGUARDED_USE_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  });
  if (!before.complete || !after.complete) return inconclusive();
  const old = walk(before);
  const current = walk(after);
  if (old.exhausted || current.exhausted) return inconclusive();
  const diagnostics = [...current.results.entries()]
    .filter(([key]) => !old.results.has(key))
    .map(([, item]) => item)
    .sort(
      (a, b) =>
        cmp(a.operation, b.operation) || cmp(a.accessId, b.accessId) || cmp(a.lockId, b.lockId),
    )
    .map((item) => ({
      code: 'timeout-unguarded-use' as const,
      ...item,
      evidenceLevel: 'model_inferred' as const,
    }));
  return {
    validatorVersion: LOCK_TIMEOUT_UNGUARDED_USE_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
