import { repositoryRelativePath } from './changed-lines.js';
import {
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaRuleMapping,
} from './aria-rule-evidence.js';

/** Bounded offline inspection of caller-normalized aria-controls ID references. */
export const ARIA_CONTROL_TARGETS_VERSION = '1.0.0';
export const ARIA_CONTROL_MAX_DOCUMENTS = 200;
export const ARIA_CONTROL_MAX_NODES = 20_000;
export const ARIA_CONTROL_MAX_TOKENS = 20_000;
const RULE = 'aria/controls-target';

export interface AriaControlLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}
export interface AriaControlNode {
  readonly location: AriaControlLocation;
  readonly treeScope: string;
  readonly id?: string;
  readonly ariaControls?: string;
}
export interface AriaControlDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly nodes: readonly AriaControlNode[];
}
export interface AriaControlInput {
  readonly documents: readonly AriaControlDocument[];
}
export interface AriaControlResult {
  readonly document: string;
  readonly treeScope: string;
  readonly token: string;
  readonly location: AriaControlLocation;
  readonly status: 'resolved' | 'missing' | 'duplicate' | 'unknown';
}

function label(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return false;
  }
  return true;
}
function validReference(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 100_000) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if ((code < 32 && code !== 9 && code !== 10 && code !== 12 && code !== 13) || code === 127)
      return false;
  }
  return true;
}
function validLocation(value: unknown): value is AriaControlLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const location = value as AriaControlLocation;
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

/** Inspects explicit aria-controls values and maps attributable failures; runs no DOM or parser. */
export function inspectAriaControlTargets(
  input: AriaControlInput,
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
): {
  readonly validatorVersion: typeof ARIA_CONTROL_TARGETS_VERSION;
  readonly mappingVersion: string;
  readonly results: readonly AriaControlResult[];
  readonly diagnostics: ReturnType<typeof mapAriaRuleEvidence>['diagnostics'];
} {
  if (
    !input ||
    !Array.isArray(input.documents) ||
    input.documents.length > ARIA_CONTROL_MAX_DOCUMENTS
  )
    throw new Error('invalid normalized input');

  let nodeCount = 0;
  let tokenCount = 0;
  let characters = 0;
  const documentIds = new Set<string>();
  const results: AriaControlResult[] = [];
  for (const document of input.documents) {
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
    if (nodeCount > ARIA_CONTROL_MAX_NODES) throw new Error('invalid normalized input');
    const ids = new Map<string, Map<string, number>>();
    for (const node of document.nodes) {
      if (
        !node ||
        !label(node.treeScope) ||
        !validLocation(node.location) ||
        (node.id !== undefined && !label(node.id)) ||
        (node.ariaControls !== undefined && !validReference(node.ariaControls))
      )
        throw new Error('invalid normalized input');
      characters +=
        document.id.length +
        node.treeScope.length +
        node.location.path.length +
        (node.id?.length ?? 0) +
        (node.ariaControls?.length ?? 0);
      if (characters > 1_000_000) throw new Error('invalid normalized input');
      if (node.id !== undefined) {
        const scope = ids.get(node.treeScope) ?? new Map<string, number>();
        scope.set(node.id, (scope.get(node.id) ?? 0) + 1);
        ids.set(node.treeScope, scope);
      }
    }
    for (const node of document.nodes) {
      if (node.ariaControls === undefined) continue;
      for (const token of node.ariaControls.split(/[\t\n\f\r ]+/).filter(Boolean)) {
        if (++tokenCount > ARIA_CONTROL_MAX_TOKENS || token.length > 512)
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
        results.push({ document: document.id, treeScope: node.treeScope, token, location, status });
      }
    }
  }

  const observations = results
    .filter(({ status }) => status === 'missing' || status === 'duplicate')
    .map(({ location }) => ({ rule: RULE, location }));
  const mapped = mapAriaRuleEvidence(provenance, mappings, observations);
  return {
    validatorVersion: ARIA_CONTROL_TARGETS_VERSION,
    mappingVersion: mapped.mappingVersion,
    results,
    diagnostics: mapped.diagnostics,
  };
}
