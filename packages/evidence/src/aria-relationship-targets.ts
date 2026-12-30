import { repositoryRelativePath } from './changed-lines.js';

/** Bounded offline inspection of caller-normalized ARIA ID references. */
export const ARIA_RELATIONSHIP_TARGETS_VERSION = '1.0.0';
export const ARIA_RELATIONSHIP_MAX_DOCUMENTS = 200;
export const ARIA_RELATIONSHIP_MAX_NODES = 20_000;
export const ARIA_RELATIONSHIP_MAX_TOKENS = 20_000;

export interface AriaRelationshipLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}
export interface AriaRelationshipNode {
  readonly location: AriaRelationshipLocation;
  readonly treeScope: string;
  readonly id?: string;
  readonly ariaLabelledby?: string;
  readonly ariaDescribedby?: string;
  readonly ariaDetails?: string;
}
export interface AriaRelationshipDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly nodes: readonly AriaRelationshipNode[];
}
export interface AriaRelationshipInput {
  readonly documents: readonly AriaRelationshipDocument[];
}
export type AriaRelationshipRule =
  'aria/labelledby-target' | 'aria/describedby-target' | 'aria/details-target';
export interface AriaRelationshipObservation {
  readonly rule: AriaRelationshipRule;
  readonly location: AriaRelationshipLocation;
}
export interface AriaRelationshipResult {
  readonly document: string;
  readonly treeScope: string;
  readonly attribute: 'aria-labelledby' | 'aria-describedby' | 'aria-details';
  readonly token: string;
  readonly location: AriaRelationshipLocation;
  readonly status: 'resolved' | 'missing' | 'duplicate' | 'self-referential' | 'unknown';
}

function label(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    !hasControlCharacter(value)
  );
}
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
function locationIsValid(value: unknown): value is AriaRelationshipLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as AriaRelationshipLocation;
  if (
    typeof candidate.path !== 'string' ||
    candidate.path.length > 512 ||
    !Number.isSafeInteger(candidate.line) ||
    candidate.line < 1 ||
    (candidate.column !== undefined &&
      (!Number.isSafeInteger(candidate.column) || candidate.column < 1))
  )
    return false;
  try {
    repositoryRelativePath(candidate.path, 'invalid_input');
    return true;
  } catch {
    return false;
  }
}
function reference(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= 100_000 && !hasNonWhitespaceControlCharacter(value)
  );
}
function hasNonWhitespaceControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if ((code < 32 && code !== 9 && code !== 10 && code !== 12 && code !== 13) || code === 127)
      return true;
  }
  return false;
}

/** Inspects explicit ID-reference attributes in a bounded normalized snapshot; runs no browser or parser. */
export function inspectAriaRelationshipTargets(input: AriaRelationshipInput): {
  readonly validatorVersion: typeof ARIA_RELATIONSHIP_TARGETS_VERSION;
  readonly results: readonly AriaRelationshipResult[];
  readonly observations: readonly AriaRelationshipObservation[];
} {
  if (
    !input ||
    !Array.isArray(input.documents) ||
    input.documents.length > ARIA_RELATIONSHIP_MAX_DOCUMENTS
  )
    throw new Error('invalid normalized input');

  let nodeCount = 0;
  let tokenCount = 0;
  let characters = 0;
  const documentIds = new Set<string>();
  const results: AriaRelationshipResult[] = [];
  const observations: AriaRelationshipObservation[] = [];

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
    if (nodeCount > ARIA_RELATIONSHIP_MAX_NODES) throw new Error('invalid normalized input');

    const ids = new Map<string, Map<string, number>>();
    for (const node of document.nodes) {
      if (
        !node ||
        !label(node.treeScope) ||
        !locationIsValid(node.location) ||
        (node.id !== undefined && !label(node.id)) ||
        (node.ariaLabelledby !== undefined && !reference(node.ariaLabelledby)) ||
        (node.ariaDescribedby !== undefined && !reference(node.ariaDescribedby)) ||
        (node.ariaDetails !== undefined && !reference(node.ariaDetails))
      )
        throw new Error('invalid normalized input');
      characters +=
        document.id.length +
        node.treeScope.length +
        node.location.path.length +
        (node.id?.length ?? 0) +
        (node.ariaLabelledby?.length ?? 0) +
        (node.ariaDescribedby?.length ?? 0) +
        (node.ariaDetails?.length ?? 0);
      if (characters > 1_000_000) throw new Error('invalid normalized input');
      if (node.id !== undefined) {
        const scope = ids.get(node.treeScope) ?? new Map<string, number>();
        scope.set(node.id, (scope.get(node.id) ?? 0) + 1);
        ids.set(node.treeScope, scope);
      }
    }

    for (const node of document.nodes) {
      for (const [attribute, value, rule] of [
        ['aria-labelledby', node.ariaLabelledby, 'aria/labelledby-target'],
        ['aria-describedby', node.ariaDescribedby, 'aria/describedby-target'],
        ['aria-details', node.ariaDetails, 'aria/details-target'],
      ] as const) {
        if (value === undefined) continue;
        const tokens: string[] = [...new Set<string>(value.split(/[\t\n\f\r ]+/).filter(Boolean))];
        for (const token of tokens) {
          if (++tokenCount > ARIA_RELATIONSHIP_MAX_TOKENS || token.length > 512)
            throw new Error('invalid normalized input');
          const count = ids.get(node.treeScope)?.get(token) ?? 0;
          const status =
            count > 1
              ? 'duplicate'
              : count === 1
                ? attribute === 'aria-details' && node.id === token
                  ? 'self-referential'
                  : 'resolved'
                : document.complete && !document.dynamicContent
                  ? 'missing'
                  : 'unknown';
          const located = {
            path: node.location.path,
            line: node.location.line,
            ...(node.location.column === undefined ? {} : { column: node.location.column }),
          };
          results.push({
            document: document.id,
            treeScope: node.treeScope,
            attribute,
            token,
            location: located,
            status,
          });
          if (status === 'missing' || status === 'duplicate' || status === 'self-referential')
            observations.push({ rule, location: located });
        }
      }
    }
  }
  const compareLocation = (left: AriaRelationshipLocation, right: AriaRelationshipLocation) =>
    left.path.localeCompare(right.path) ||
    left.line - right.line ||
    (left.column ?? 0) - (right.column ?? 0);
  results.sort(
    (left, right) =>
      left.document.localeCompare(right.document) ||
      compareLocation(left.location, right.location) ||
      left.treeScope.localeCompare(right.treeScope) ||
      left.attribute.localeCompare(right.attribute) ||
      left.token.localeCompare(right.token),
  );
  observations.sort(
    (left, right) =>
      left.rule.localeCompare(right.rule) || compareLocation(left.location, right.location),
  );
  return { validatorVersion: ARIA_RELATIONSHIP_TARGETS_VERSION, results, observations };
}
