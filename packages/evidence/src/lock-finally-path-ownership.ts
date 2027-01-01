import { NormalizationError } from './sarif.js';

const MAX_NODES = 2000;
const MAX_EDGES = 8000;
const MAX_ID_LENGTH = 256;
const MAX_PATH_LENGTH = 1024;
const MAX_STATES = 12000;

export interface LockFinallyNode {
  readonly id: string;
  readonly operation: 'none' | 'acquire' | 'release';
  /** Defaults to the analyzed lock; set explicitly for unrelated lock operations. */
  readonly lock?: string;
  readonly location: { readonly path: string; readonly line: number };
}
export interface LockFinallyEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: 'normal' | 'success' | 'failure' | 'exception' | 'return';
}
export interface LockFinallyFinding {
  readonly lock: string;
  readonly release: { readonly path: string; readonly line: number };
  readonly acquisition: { readonly path: string; readonly line: number };
  readonly witness: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}
export interface LockFinallyResult {
  readonly complete: boolean;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly LockFinallyFinding[];
  readonly summary: string;
}
export interface LockFinallyInput {
  readonly lock: string;
  readonly entry: string;
  readonly complete: boolean;
  readonly nodes: readonly LockFinallyNode[];
  readonly edges: readonly LockFinallyEdge[];
  /** Reentrancy semantics are unsupported and must not be inferred. */
  readonly reentrant?: boolean;
}

function invalid(): never {
  throw new NormalizationError('invalid_input');
}
function hasControlCharacter(value: string): boolean {
  return [...value].some((character) => {
    const code = character.codePointAt(0)!;
    return code <= 0x1f || code === 0x7f;
  });
}
function id(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= MAX_ID_LENGTH &&
    !hasControlCharacter(value)
  );
}
function validPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_PATH_LENGTH &&
    !value.startsWith('/') &&
    !value.includes('\\') &&
    !hasControlCharacter(value) &&
    value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
  );
}
function validate(input: LockFinallyInput): void {
  if (
    !input ||
    typeof input !== 'object' ||
    !id(input.lock) ||
    !id(input.entry) ||
    typeof input.complete !== 'boolean' ||
    input.reentrant !== undefined ||
    !Array.isArray(input.nodes) ||
    !Array.isArray(input.edges) ||
    input.nodes.length === 0 ||
    input.nodes.length > MAX_NODES ||
    input.edges.length > MAX_EDGES
  )
    invalid();
  const ids = new Set<string>();
  for (const node of input.nodes) {
    if (
      !node ||
      !id(node.id) ||
      ids.has(node.id) ||
      !['none', 'acquire', 'release'].includes(node.operation) ||
      (node.lock !== undefined && !id(node.lock)) ||
      !node.location ||
      !validPath(node.location.path) ||
      !Number.isSafeInteger(node.location.line) ||
      node.location.line < 1
    )
      invalid();
    ids.add(node.id);
  }
  if (!ids.has(input.entry)) invalid();
  for (const edge of input.edges) {
    if (
      !edge ||
      !ids.has(edge.from) ||
      !ids.has(edge.to) ||
      !['normal', 'success', 'failure', 'exception', 'return'].includes(edge.kind)
    )
      invalid();
  }
}

/** Bounded graph interpretation only; this does not execute or instrument source code. */
export function analyzeLockFinallyPathOwnership(input: LockFinallyInput): LockFinallyResult {
  validate(input);
  const nodes = new Map(input.nodes.map((item) => [item.id, item]));
  const outgoing = new Map<string, LockFinallyEdge[]>();
  for (const item of input.edges)
    outgoing.set(item.from, [...(outgoing.get(item.from) ?? []), item]);
  for (const list of outgoing.values())
    list.sort((a, b) => a.kind.localeCompare(b.kind) || a.to.localeCompare(b.to));

  type State = { at: string; owned: boolean; acquiredAt?: string; witness: string[] };
  const queue: State[] = [{ at: input.entry, owned: false, witness: [] }];
  const visited = new Set<string>();
  const found = new Map<string, LockFinallyFinding>();
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const state = queue[cursor]!;
    const key = JSON.stringify([state.at, state.owned, state.acquiredAt]);
    if (visited.has(key)) continue;
    visited.add(key);
    if (visited.size > MAX_STATES) break;
    const current = nodes.get(state.at)!;
    const appliesToLock = current.lock === undefined || current.lock === input.lock;
    if (appliesToLock && current.operation === 'release' && !state.owned && state.acquiredAt) {
      const finding: LockFinallyFinding = {
        lock: input.lock,
        release: { ...current.location },
        acquisition: { ...nodes.get(state.acquiredAt)!.location },
        witness: state.witness,
        evidenceLevel: 'model_inferred',
      };
      const findingKey = JSON.stringify([finding.release, finding.acquisition]);
      const prior = found.get(findingKey);
      if (!prior || finding.witness.length < prior.witness.length) found.set(findingKey, finding);
    }
    for (const transition of outgoing.get(state.at) ?? []) {
      let owned = state.owned;
      let acquiredAt = state.acquiredAt;
      if (appliesToLock && current.operation === 'acquire') {
        if (transition.kind === 'success') {
          owned = true;
          acquiredAt = current.id;
        } else if (transition.kind === 'failure' || transition.kind === 'exception') {
          owned = false;
          acquiredAt = current.id;
        }
      }
      queue.push({
        at: transition.to,
        owned,
        ...(acquiredAt === undefined ? {} : { acquiredAt }),
        witness: [...state.witness, `${current.id}:${transition.kind}`],
      });
    }
  }
  const findings = [...found.values()].sort(
    (a, b) =>
      a.witness.length - b.witness.length ||
      a.witness.join('\0').localeCompare(b.witness.join('\0')) ||
      a.release.line - b.release.line,
  );
  return Object.freeze({
    complete: input.complete,
    evidenceLevel: 'model_inferred',
    findings: Object.freeze(findings),
    summary: !input.complete
      ? 'Control flow is incomplete; findings are model-inferred and missing paths remain unknown.'
      : findings.length
        ? `Reachable release without ownership found for ${findings.length} path${findings.length === 1 ? '' : 's'}.`
        : 'Complete modeled control flow contains no release reachable without ownership.',
  });
}
