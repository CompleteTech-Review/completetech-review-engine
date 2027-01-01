import { NormalizationError } from './sarif.js';

/** Compares caller-normalized lock stacks; it does not inspect code or prove a deadlock. */
export const LOCK_RELEASE_ORDER_STACK_VERSION = '1.0.0';

const NODE_LIMIT = 2_000;
const EDGE_LIMIT = 20_000;
const STATE_LIMIT = 20_000;
const STACK_LIMIT = 64;
const ID_LIMIT = 256;
const PATH_LIMIT = 1_024;

export interface LockReleaseOrderLocation {
  readonly path: string;
  readonly line: number;
}

export interface LockReleaseOrderNode {
  readonly id: string;
  readonly kind: 'acquire' | 'release' | 'other';
  readonly lockId?: string;
  /** Stable identity of the matching acquisition site, for a release. */
  readonly acquisitionSiteId?: string;
  /** Required on acquisition sites so nested same-lock behavior is explicit. */
  readonly reentrancy?: 'non-reentrant' | 'reentrant' | 'unknown';
  readonly location: LockReleaseOrderLocation;
}

export interface LockReleaseOrderGraph {
  readonly complete: boolean;
  /** True only when the caller confirms stack discipline for this graph. */
  readonly stackDiscipline: boolean;
  readonly nodes: readonly LockReleaseOrderNode[];
  readonly edges: readonly { readonly from: string; readonly to: string }[];
  readonly entries: readonly string[];
}

export interface LockReleaseOrderStackInput {
  readonly before: LockReleaseOrderGraph;
  readonly after: LockReleaseOrderGraph;
}

export interface LockReleaseOrderStackFinding {
  readonly code: 'outer-lock-released-before-inner';
  readonly lockId: string;
  readonly outerAcquisitionSiteId: string;
  readonly innerAcquisitionSiteId: string;
  readonly witness: readonly {
    readonly siteId: string;
    readonly kind: LockReleaseOrderNode['kind'];
    readonly location: LockReleaseOrderLocation;
  }[];
  readonly evidenceLevel: 'model_inferred';
}

export type LockReleaseOrderStackDiagnostic =
  | LockReleaseOrderStackFinding
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface LockReleaseOrderStackReport {
  readonly validatorVersion: typeof LOCK_RELEASE_ORDER_STACK_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LockReleaseOrderStackDiagnostic[];
}

type Graph = {
  complete: boolean;
  stackDiscipline: boolean;
  nodes: Map<string, LockReleaseOrderNode>;
  outgoing: Map<string, string[]>;
  entries: string[];
};

const invalid = (): never => {
  throw new NormalizationError('invalid_input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function isId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return value.trim().length > 0 && value.length <= ID_LIMIT;
}

function isPath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return (
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    !value.startsWith('/') &&
    !value.includes('\\') &&
    value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
  );
}

function normalizeGraph(value: unknown): Graph {
  if (
    !isRecord(value) ||
    typeof value.complete !== 'boolean' ||
    typeof value.stackDiscipline !== 'boolean' ||
    !Array.isArray(value.nodes) ||
    value.nodes.length > NODE_LIMIT ||
    !Array.isArray(value.edges) ||
    value.edges.length > EDGE_LIMIT ||
    !Array.isArray(value.entries) ||
    value.entries.length === 0 ||
    value.entries.length > NODE_LIMIT
  )
    return invalid();
  const nodes = new Map<string, LockReleaseOrderNode>();
  for (const raw of value.nodes) {
    if (!isRecord(raw) || !isId(raw.id) || nodes.has(raw.id)) return invalid();
    if (!['acquire', 'release', 'other'].includes(raw.kind as string)) return invalid();
    if (
      !isRecord(raw.location) ||
      !isPath(raw.location.path) ||
      !Number.isSafeInteger(raw.location.line) ||
      (raw.location.line as number) < 1
    )
      return invalid();
    const kind = raw.kind as LockReleaseOrderNode['kind'];
    if (kind === 'acquire') {
      if (
        !isId(raw.lockId) ||
        !['non-reentrant', 'reentrant', 'unknown'].includes(raw.reentrancy as string)
      )
        return invalid();
    }
    if (kind === 'release' && (!isId(raw.lockId) || !isId(raw.acquisitionSiteId))) return invalid();
    nodes.set(raw.id, {
      id: raw.id,
      kind,
      ...(kind === 'acquire'
        ? {
            lockId: raw.lockId as string,
            reentrancy: raw.reentrancy as NonNullable<LockReleaseOrderNode['reentrancy']>,
          }
        : {}),
      ...(kind === 'release'
        ? { lockId: raw.lockId as string, acquisitionSiteId: raw.acquisitionSiteId as string }
        : {}),
      location: { path: raw.location.path, line: raw.location.line as number },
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
  const entries: string[] = [];
  for (const entry of value.entries) {
    if (!isId(entry) || !nodes.has(entry) || entries.includes(entry)) return invalid();
    entries.push(entry);
  }
  for (const node of nodes.values()) {
    if (node.kind === 'release') {
      const acquisition = nodes.get(node.acquisitionSiteId!);
      if (!acquisition || acquisition.kind !== 'acquire' || acquisition.lockId !== node.lockId)
        return invalid();
    }
  }
  return {
    complete: value.complete,
    stackDiscipline: value.stackDiscipline,
    nodes,
    outgoing: new Map([...outgoing].map(([id, targets]) => [id, [...targets].sort(compareText)])),
    entries: entries.sort(compareText),
  };
}

type WalkResult = { findings: Map<string, LockReleaseOrderStackFinding>; exhausted: boolean };
type State = { id: string; stack: string[]; path: string[] };
function walk(graph: Graph): WalkResult {
  const queue: State[] = graph.entries.map((id) => ({ id, stack: [], path: [id] }));
  const visited = new Set<string>();
  const findings = new Map<string, LockReleaseOrderStackFinding>();
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const state = queue[cursor]!;
    const stateKey = JSON.stringify([state.id, state.stack]);
    if (visited.has(stateKey)) continue;
    visited.add(stateKey);
    if (visited.size > STATE_LIMIT) return { findings, exhausted: true };
    const node = graph.nodes.get(state.id)!;
    let stack = state.stack;
    if (node.kind === 'acquire') {
      if (node.reentrancy === 'unknown') return { findings, exhausted: true };
      const sameLockHeld = stack.some((siteId) => graph.nodes.get(siteId)!.lockId === node.lockId);
      if (sameLockHeld && node.reentrancy !== 'reentrant') return { findings, exhausted: true };
      stack = [...stack, node.id];
      if (stack.length > STACK_LIMIT) return { findings, exhausted: true };
    } else if (node.kind === 'release') {
      const index = stack.lastIndexOf(node.acquisitionSiteId!);
      if (index >= 0 && index !== stack.length - 1) {
        const outer = node.acquisitionSiteId!;
        const inner = stack[stack.length - 1]!;
        const key = JSON.stringify([node.id, outer, inner]);
        if (!findings.has(key)) {
          findings.set(key, {
            code: 'outer-lock-released-before-inner',
            lockId: node.lockId!,
            outerAcquisitionSiteId: outer,
            innerAcquisitionSiteId: inner,
            witness: [...state.path].map((siteId) => {
              const site = graph.nodes.get(siteId)!;
              return { siteId, kind: site.kind, location: { ...site.location } };
            }),
            evidenceLevel: 'model_inferred',
          });
        }
      }
      if (index >= 0) stack = [...stack.slice(0, index), ...stack.slice(index + 1)];
    }
    for (const next of graph.outgoing.get(node.id) ?? [])
      queue.push({ id: next, stack, path: [...state.path, next] });
  }
  return { findings, exhausted: false };
}

/** Caller supplies complete normalized control flow and confirms stack discipline in both snapshots. */
export function compareLockReleaseOrderStack(
  input: LockReleaseOrderStackInput,
): LockReleaseOrderStackReport {
  if (!isRecord(input)) return invalid();
  const before = normalizeGraph(input.before);
  const after = normalizeGraph(input.after);
  const inconclusive = (): LockReleaseOrderStackReport => ({
    validatorVersion: LOCK_RELEASE_ORDER_STACK_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  });
  if (!before.complete || !after.complete || !before.stackDiscipline || !after.stackDiscipline)
    return inconclusive();
  const oldWalk = walk(before);
  const newWalk = walk(after);
  if (oldWalk.exhausted || newWalk.exhausted) return inconclusive();
  const diagnostics = [...newWalk.findings]
    .filter(([key]) => !oldWalk.findings.has(key))
    .map(([, finding]) => finding)
    .sort(
      (a, b) =>
        a.witness.length - b.witness.length ||
        compareText(
          a.witness.map((step) => step.siteId).join('\u0000'),
          b.witness.map((step) => step.siteId).join('\u0000'),
        ),
    );
  return {
    validatorVersion: LOCK_RELEASE_ORDER_STACK_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
