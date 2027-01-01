import {
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';

export const ARIA_DESCRIBEDBY_REGRESSIONS_VERSION = '1.0.0';
export const ARIA_DESCRIBEDBY_MAX_NODES = 20_000;
export const ARIA_DESCRIBEDBY_MAX_TOKENS = 20_000;

export interface AriaDescribedbyLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}
export interface AriaDescribedbyNode {
  /** Stable caller-provided identity for pairing this node across snapshots. */
  readonly pair: string;
  readonly kind: 'control' | 'description' | 'other';
  readonly location: AriaDescribedbyLocation;
  readonly treeScope: string;
  readonly id?: string;
  readonly ariaDescribedby?: string;
}
export interface AriaDescribedbySnapshot {
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly nodes: readonly AriaDescribedbyNode[];
}
export interface AriaDescribedbyRegressionInput {
  readonly before: AriaDescribedbySnapshot;
  readonly after: AriaDescribedbySnapshot;
  readonly changedFiles: readonly ChangedFile[];
}
export interface AriaDescribedbyRegression {
  readonly control: string;
  readonly lostDescription: string;
  readonly reason: 'association_removed' | 'association_replaced';
  readonly location: AriaDescribedbyLocation;
}

const validText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 512 && !hasControl(value, false);
const validReference = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 100_000 && !hasControl(value, true);
function hasControl(value: string, allowWhitespace: boolean): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 127 || (code < 32 && !(allowWhitespace && [9, 10, 12, 13].includes(code))))
      return true;
  }
  return false;
}
function validLocation(value: unknown): value is AriaDescribedbyLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const location = value as AriaDescribedbyLocation;
  if (
    typeof location.path !== 'string' ||
    !Number.isSafeInteger(location.line) ||
    location.line < 1 ||
    (location.column !== undefined &&
      (!Number.isSafeInteger(location.column) || location.column < 1))
  )
    return false;
  try {
    repositoryRelativePath(location.path, 'invalid_input');
    return true;
  } catch {
    return false;
  }
}
function tokens(value: string | undefined): string[] {
  return value === undefined ? [] : value.split(/[\t\n\f\r ]+/u).filter(Boolean);
}
function normalizeSnapshot(snapshot: AriaDescribedbySnapshot): Map<string, AriaDescribedbyNode> {
  if (
    !snapshot ||
    typeof snapshot.complete !== 'boolean' ||
    typeof snapshot.dynamicContent !== 'boolean' ||
    !Array.isArray(snapshot.nodes) ||
    snapshot.nodes.length > ARIA_DESCRIBEDBY_MAX_NODES
  )
    throw new Error('invalid normalized input');
  const pairs = new Map<string, AriaDescribedbyNode>();
  let chars = 0;
  let tokenCount = 0;
  for (let index = 0; index < snapshot.nodes.length; index++) {
    if (!Object.hasOwn(snapshot.nodes, index)) throw new Error('invalid normalized input');
    const node = snapshot.nodes[index];
    if (
      !node ||
      !validText(node.pair) ||
      !['control', 'description', 'other'].includes(node.kind) ||
      !validText(node.treeScope) ||
      !validLocation(node.location) ||
      (node.id !== undefined && !validText(node.id)) ||
      (node.ariaDescribedby !== undefined && !validReference(node.ariaDescribedby)) ||
      pairs.has(node.pair)
    )
      throw new Error('invalid normalized input');
    const refs = tokens(node.ariaDescribedby);
    tokenCount += refs.length;
    chars +=
      node.pair.length +
      node.treeScope.length +
      node.location.path.length +
      (node.id?.length ?? 0) +
      (node.ariaDescribedby?.length ?? 0);
    if (
      tokenCount > ARIA_DESCRIBEDBY_MAX_TOKENS ||
      chars > 1_000_000 ||
      refs.some((token) => token.length > 512)
    )
      throw new Error('invalid normalized input');
    pairs.set(node.pair, node);
  }
  return pairs;
}
type ScopeIds = Map<string, Map<string, string[]>>;
function scopeIds(nodes: Map<string, AriaDescribedbyNode>): ScopeIds {
  const scopes: ScopeIds = new Map();
  for (const candidate of nodes.values()) {
    if (candidate.id === undefined) continue;
    const ids = scopes.get(candidate.treeScope) ?? new Map<string, string[]>();
    const matches = ids.get(candidate.id) ?? [];
    matches.push(candidate.pair);
    ids.set(candidate.id, matches);
    scopes.set(candidate.treeScope, ids);
  }
  return scopes;
}
function resolved(node: AriaDescribedbyNode, ids: ScopeIds): Set<string> | null {
  const result = new Set<string>();
  for (const token of tokens(node.ariaDescribedby)) {
    const matches = ids.get(node.treeScope)?.get(token);
    if (!matches || matches.length !== 1) return null;
    result.add(matches[0]!);
  }
  return result;
}

/** Compares caller-paired normalized snapshots; it does not compute an accessibility tree. */
export function compareAriaDescribedbyRegressions(input: AriaDescribedbyRegressionInput): {
  readonly validatorVersion: typeof ARIA_DESCRIBEDBY_REGRESSIONS_VERSION;
  readonly diagnostics: readonly AriaDescribedbyRegression[];
} {
  if (!input || !Array.isArray(input.changedFiles)) throw new Error('invalid normalized input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const beforeIds = scopeIds(before);
  const afterIds = scopeIds(after);
  const changed = indexChangedLines(input.changedFiles);
  const beforeComplete = input.before.complete && !input.before.dynamicContent;
  const afterComplete = input.after.complete && !input.after.dynamicContent;
  const diagnostics: AriaDescribedbyRegression[] = [];
  for (const [pair, oldControl] of before) {
    if (oldControl.kind !== 'control') continue;
    const newControl = after.get(pair);
    if (!newControl || newControl.kind !== 'control' || !beforeComplete || !afterComplete) continue;
    const oldTargets = resolved(oldControl, beforeIds);
    const newTargets = resolved(newControl, afterIds);
    if (!oldTargets || !newTargets || oldTargets.size === 0) continue;
    const lost = [...oldTargets].filter((target) => !newTargets.has(target)).sort();
    if (lost.length === 0) continue;
    const changedControl =
      matchChange(changed, newControl.location.path, newControl.location.line) === 'changed_line';
    const changedAssociation = [...newTargets].some((target) => {
      const targetNode = after.get(target);
      return (
        targetNode !== undefined &&
        matchChange(changed, targetNode.location.path, targetNode.location.line) === 'changed_line'
      );
    });
    if (!changedControl && !changedAssociation) continue;
    const replacement = newTargets.size > 0;
    for (const lostDescription of lost)
      diagnostics.push({
        control: pair,
        lostDescription,
        reason: replacement ? 'association_replaced' : 'association_removed',
        location: { ...newControl.location },
      });
  }
  diagnostics.sort(
    (a, b) =>
      a.location.path.localeCompare(b.location.path) ||
      a.location.line - b.location.line ||
      a.control.localeCompare(b.control) ||
      a.lostDescription.localeCompare(b.lostDescription),
  );
  return { validatorVersion: ARIA_DESCRIBEDBY_REGRESSIONS_VERSION, diagnostics };
}
