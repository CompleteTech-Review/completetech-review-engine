import { repositoryRelativePath } from './changed-lines.js';

/** Bounded offline inspection of explicit error-message ID references on invalid controls. */
export const ARIA_ERROR_MESSAGE_LINKS_VERSION = '1.0.0';
export const ARIA_ERROR_MESSAGE_MAX_DOCUMENTS = 200;
export const ARIA_ERROR_MESSAGE_MAX_NODES = 20_000;
export const ARIA_ERROR_MESSAGE_MAX_REFERENCES = 20_000;

export interface AriaErrorMessageLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}
export interface AriaErrorMessageNode {
  readonly location: AriaErrorMessageLocation;
  readonly treeScope: string;
  readonly id?: string;
  readonly ariaInvalid?: string;
  readonly ariaErrormessage?: string;
}
export interface AriaErrorMessageDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly nodes: readonly AriaErrorMessageNode[];
}
export interface AriaErrorMessageInput {
  readonly documents: readonly AriaErrorMessageDocument[];
}
export interface AriaErrorMessageObservation {
  readonly rule: 'aria/errormessage-target';
  readonly location: AriaErrorMessageLocation;
}
export interface AriaErrorMessageResult {
  readonly document: string;
  readonly treeScope: string;
  readonly attribute: 'aria-errormessage';
  readonly token: string;
  readonly location: AriaErrorMessageLocation;
  readonly validity: 'invalid' | 'valid' | 'unknown';
  readonly status: 'resolved' | 'missing' | 'duplicate' | 'unknown' | 'not-invalid';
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
function locationIsValid(value: unknown): value is AriaErrorMessageLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as AriaErrorMessageLocation;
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
function singleId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    !hasControl(value) &&
    !/[\t\n\f\r ]/.test(value)
  );
}
function validity(value: string | undefined): AriaErrorMessageResult['validity'] {
  if (value === undefined) return 'unknown';
  switch (value.toLowerCase()) {
    case 'true':
    case 'grammar':
    case 'spelling':
      return 'invalid';
    case 'false':
      return 'valid';
    default:
      return 'unknown';
  }
}

/** Inspects caller-normalized snapshots only; does not parse source or run a browser. */
export function inspectAriaErrorMessageLinks(input: AriaErrorMessageInput): {
  readonly validatorVersion: typeof ARIA_ERROR_MESSAGE_LINKS_VERSION;
  readonly results: readonly AriaErrorMessageResult[];
  readonly observations: readonly AriaErrorMessageObservation[];
} {
  if (
    !input ||
    !Array.isArray(input.documents) ||
    input.documents.length > ARIA_ERROR_MESSAGE_MAX_DOCUMENTS
  )
    throw new Error('invalid normalized input');

  let nodeCount = 0;
  let referenceCount = 0;
  let characters = 0;
  const documentIds = new Set<string>();
  const results: AriaErrorMessageResult[] = [];
  const observations: AriaErrorMessageObservation[] = [];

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
    if (nodeCount > ARIA_ERROR_MESSAGE_MAX_NODES) throw new Error('invalid normalized input');

    const ids = new Map<string, Map<string, number>>();
    for (const node of document.nodes) {
      if (
        !node ||
        !label(node.treeScope) ||
        !locationIsValid(node.location) ||
        (node.id !== undefined && !label(node.id)) ||
        (node.ariaInvalid !== undefined &&
          (typeof node.ariaInvalid !== 'string' ||
            node.ariaInvalid.length > 512 ||
            hasControl(node.ariaInvalid))) ||
        (node.ariaErrormessage !== undefined && !singleId(node.ariaErrormessage))
      )
        throw new Error('invalid normalized input');
      characters +=
        document.id.length +
        node.treeScope.length +
        node.location.path.length +
        (node.id?.length ?? 0) +
        (node.ariaInvalid?.length ?? 0) +
        (node.ariaErrormessage?.length ?? 0);
      if (characters > 1_000_000) throw new Error('invalid normalized input');
      if (node.id !== undefined) {
        const scope = ids.get(node.treeScope) ?? new Map<string, number>();
        scope.set(node.id, (scope.get(node.id) ?? 0) + 1);
        ids.set(node.treeScope, scope);
      }
    }

    for (const node of document.nodes) {
      if (node.ariaErrormessage === undefined) continue;
      if (++referenceCount > ARIA_ERROR_MESSAGE_MAX_REFERENCES)
        throw new Error('invalid normalized input');
      const currentValidity = validity(node.ariaInvalid);
      const matches = ids.get(node.treeScope)?.get(node.ariaErrormessage) ?? 0;
      const status =
        currentValidity === 'valid'
          ? 'not-invalid'
          : currentValidity === 'unknown'
            ? 'unknown'
            : matches > 1
              ? 'duplicate'
              : matches === 1
                ? 'resolved'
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
        attribute: 'aria-errormessage',
        token: node.ariaErrormessage,
        location: located,
        validity: currentValidity,
        status,
      });
      if (status === 'missing' || status === 'duplicate')
        observations.push({ rule: 'aria/errormessage-target', location: located });
    }
  }
  return { validatorVersion: ARIA_ERROR_MESSAGE_LINKS_VERSION, results, observations };
}
