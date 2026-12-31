import { repositoryRelativePath } from './changed-lines.js';

/** Bounded offline inspection of caller-normalized aria-flowto ID references. */
export const ARIA_FLOWTO_TARGETS_VERSION = '1.0.0';
export const ARIA_FLOWTO_MAX_DOCUMENTS = 200;
export const ARIA_FLOWTO_MAX_NODES = 20_000;
export const ARIA_FLOWTO_MAX_TOKENS = 20_000;

export interface AriaFlowtoLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}
export interface AriaFlowtoNode {
  readonly location: AriaFlowtoLocation;
  readonly treeScope: string;
  readonly id?: string;
  readonly ariaFlowto?: string;
}
export interface AriaFlowtoDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly nodes: readonly AriaFlowtoNode[];
}
export interface AriaFlowtoInput {
  readonly documents: readonly AriaFlowtoDocument[];
}
export interface AriaFlowtoObservation {
  readonly rule: 'aria/flowto-target';
  readonly location: AriaFlowtoLocation;
}
export interface AriaFlowtoResult {
  readonly document: string;
  readonly treeScope: string;
  readonly attribute: 'aria-flowto';
  readonly token: string;
  readonly location: AriaFlowtoLocation;
  readonly status: 'resolved' | 'missing' | 'duplicate' | 'unknown';
}

function label(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && !hasControl(value);
}
function hasControl(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
function validLocation(value: unknown): value is AriaFlowtoLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const location = value as AriaFlowtoLocation;
  if (
    typeof location.path !== 'string' ||
    location.path.length > 512 ||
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
function reference(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 100_000) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if ((code < 32 && code !== 9 && code !== 10 && code !== 12 && code !== 13) || code === 127)
      return false;
  }
  return true;
}
function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
function compareNode(left: AriaFlowtoNode, right: AriaFlowtoNode): number {
  return (
    compareText(left.location.path, right.location.path) ||
    left.location.line - right.location.line ||
    (left.location.column ?? 0) - (right.location.column ?? 0) ||
    compareText(left.treeScope, right.treeScope) ||
    compareText(left.ariaFlowto ?? '', right.ariaFlowto ?? '') ||
    compareText(left.id ?? '', right.id ?? '')
  );
}

/** Checks explicit IDREF tokens in a bounded normalized snapshot; runs no browser or parser. */
export function inspectAriaFlowtoTargets(input: AriaFlowtoInput): {
  readonly validatorVersion: typeof ARIA_FLOWTO_TARGETS_VERSION;
  readonly results: readonly AriaFlowtoResult[];
  readonly observations: readonly AriaFlowtoObservation[];
} {
  if (
    !input ||
    !Array.isArray(input.documents) ||
    input.documents.length > ARIA_FLOWTO_MAX_DOCUMENTS
  )
    throw new Error('invalid normalized input');

  let nodeCount = 0;
  let tokenCount = 0;
  let characters = 0;
  const documentIds = new Set<string>();
  const results: AriaFlowtoResult[] = [];
  const observations: AriaFlowtoObservation[] = [];
  const documents = [...input.documents].sort((a, b) => compareText(a?.id ?? '', b?.id ?? ''));

  for (const document of documents) {
    if (
      !document ||
      !label(document.id) ||
      typeof document.complete !== 'boolean' ||
      typeof document.dynamicContent !== 'boolean' ||
      !Array.isArray(document.nodes) ||
      documentIds.has(document.id)
    )
      throw new Error('invalid normalized input');
    documentIds.add(document.id);
    nodeCount += document.nodes.length;
    if (nodeCount > ARIA_FLOWTO_MAX_NODES) throw new Error('invalid normalized input');
    for (const node of document.nodes) {
      if (
        !node ||
        !label(node.treeScope) ||
        !validLocation(node.location) ||
        (node.id !== undefined && !label(node.id)) ||
        (node.ariaFlowto !== undefined && !reference(node.ariaFlowto))
      )
        throw new Error('invalid normalized input');
    }
    const nodes = [...document.nodes].sort(compareNode);
    const ids = new Map<string, Map<string, number>>();
    for (const node of nodes) {
      characters +=
        document.id.length +
        node.treeScope.length +
        node.location.path.length +
        (node.id?.length ?? 0) +
        (node.ariaFlowto?.length ?? 0);
      if (characters > 1_000_000) throw new Error('invalid normalized input');
      if (node.id !== undefined) {
        const scope = ids.get(node.treeScope) ?? new Map<string, number>();
        scope.set(node.id, (scope.get(node.id) ?? 0) + 1);
        ids.set(node.treeScope, scope);
      }
    }
    for (const node of nodes) {
      if (node.ariaFlowto === undefined) continue;
      for (const token of node.ariaFlowto.split(/[\t\n\f\r ]+/).filter(Boolean)) {
        if (++tokenCount > ARIA_FLOWTO_MAX_TOKENS || token.length > 512)
          throw new Error('invalid normalized input');
        const count = ids.get(node.treeScope)?.get(token) ?? 0;
        const status =
          count > 1
            ? 'duplicate'
            : count === 1
              ? 'resolved'
              : document.complete && !document.dynamicContent
                ? 'missing'
                : 'unknown';
        const location = {
          path: node.location.path,
          line: node.location.line,
          ...(node.location.column === undefined ? {} : { column: node.location.column }),
        };
        results.push({
          document: document.id,
          treeScope: node.treeScope,
          attribute: 'aria-flowto',
          token,
          location,
          status,
        });
        if (status === 'missing' || status === 'duplicate')
          observations.push({ rule: 'aria/flowto-target', location });
      }
    }
  }
  return { validatorVersion: ARIA_FLOWTO_TARGETS_VERSION, results, observations };
}
