import {
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaRuleMapping,
} from './aria-rule-evidence.js';
import { repositoryRelativePath } from './changed-lines.js';

/** Bounded offline inspection of caller-normalized explicit HTML label associations. */
export const ARIA_NATIVE_LABEL_ASSOCIATION_VERSION = '1.0.0';
export const ARIA_NATIVE_LABEL_MAX_DOCUMENTS = 200;
export const ARIA_NATIVE_LABEL_MAX_NODES = 20_000;

export interface AriaNativeLabelLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}
export interface AriaNativeLabelNode {
  readonly location: AriaNativeLabelLocation;
  readonly treeScope: string;
  readonly id?: string;
  /** Caller-normalized native semantics. Custom or unresolved semantics must be unknown. */
  readonly labelable: 'yes' | 'no' | 'unknown';
  readonly labelFor?: string;
}
export interface AriaNativeLabelDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly nodes: readonly AriaNativeLabelNode[];
}
export interface AriaNativeLabelInput {
  readonly provenance: AriaExecutionProvenance;
  readonly mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] };
  readonly documents: readonly AriaNativeLabelDocument[];
}
export interface AriaNativeLabelResult {
  readonly document: string;
  readonly treeScope: string;
  readonly targetId: string;
  readonly location: AriaNativeLabelLocation;
  readonly status: 'resolved' | 'missing' | 'duplicate' | 'non-labelable' | 'unknown';
}

function label(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return false;
  }
  return true;
}
function validLocation(value: unknown): value is AriaNativeLabelLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const location = value as AriaNativeLabelLocation;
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

/** Inspects explicit `for` references in a bounded normalized snapshot; it runs no parser or browser. */
export function inspectAriaNativeLabelAssociation(input: AriaNativeLabelInput): {
  readonly validatorVersion: typeof ARIA_NATIVE_LABEL_ASSOCIATION_VERSION;
  readonly mappingVersion: string;
  readonly results: readonly AriaNativeLabelResult[];
  readonly observations: ReturnType<typeof mapAriaRuleEvidence>['diagnostics'];
} {
  if (
    !input ||
    !Array.isArray(input.documents) ||
    input.documents.length > ARIA_NATIVE_LABEL_MAX_DOCUMENTS
  )
    throw new Error('invalid normalized input');
  // Validate provenance and mapping even when this snapshot has no findings.
  mapAriaRuleEvidence(input.provenance, input.mappings, []);
  let nodes = 0;
  let characters = 0;
  const documentIds = new Set<string>();
  const results: AriaNativeLabelResult[] = [];
  const observations: { rule: string; location: AriaNativeLabelLocation }[] = [];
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
    nodes += document.nodes.length;
    if (nodes > ARIA_NATIVE_LABEL_MAX_NODES) throw new Error('invalid normalized input');
    const ids = new Map<string, Map<string, AriaNativeLabelNode[]>>();
    for (const node of document.nodes) {
      if (
        !node ||
        !validLocation(node.location) ||
        !label(node.treeScope) ||
        (node.id !== undefined && !label(node.id)) ||
        !['yes', 'no', 'unknown'].includes(node.labelable) ||
        (node.labelFor !== undefined && !label(node.labelFor))
      )
        throw new Error('invalid normalized input');
      characters +=
        document.id.length +
        node.treeScope.length +
        node.location.path.length +
        (node.id?.length ?? 0) +
        (node.labelFor?.length ?? 0);
      if (characters > 1_000_000) throw new Error('invalid normalized input');
      if (node.id !== undefined) {
        const scope = ids.get(node.treeScope) ?? new Map<string, AriaNativeLabelNode[]>();
        const matches = scope.get(node.id) ?? [];
        matches.push(node);
        scope.set(node.id, matches);
        ids.set(node.treeScope, scope);
      }
    }
    for (const node of document.nodes) {
      if (node.labelFor === undefined) continue;
      const candidates = ids.get(node.treeScope)?.get(node.labelFor) ?? [];
      const status: AriaNativeLabelResult['status'] =
        candidates.length > 1
          ? 'duplicate'
          : candidates.length === 1
            ? candidates[0]!.labelable === 'yes'
              ? 'resolved'
              : candidates[0]!.labelable === 'no'
                ? 'non-labelable'
                : 'unknown'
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
        targetId: node.labelFor,
        location,
        status,
      });
      if (status === 'missing' || status === 'duplicate' || status === 'non-labelable')
        observations.push({ rule: 'html/label-for-target', location });
    }
  }
  const mapped = mapAriaRuleEvidence(input.provenance, input.mappings, observations);
  return {
    validatorVersion: ARIA_NATIVE_LABEL_ASSOCIATION_VERSION,
    mappingVersion: mapped.mappingVersion,
    results,
    observations: mapped.diagnostics,
  };
}
