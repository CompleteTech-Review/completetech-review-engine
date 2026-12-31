/** Offline comparison of caller-normalized image occurrences across two document revisions. */
export const DOC_IMAGE_REFERENCE_ALT_LOSS_VERSION = '1.0.0';
const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;

export type DocImageReferenceTarget =
  | { readonly status: 'resolved'; readonly destination: string }
  | { readonly status: 'unavailable' | 'ambiguous' };

export interface DocImageReferenceOccurrence {
  /** Stable identity assigned by the caller across the compared revisions. */
  readonly id: string;
  readonly sourcePath: string;
  readonly line: number;
  readonly column: number;
  /** `null` means parsing could not supply a label; `''` is an available empty label. */
  readonly altText: string | null;
  readonly target: DocImageReferenceTarget;
  /** Caller knowledge that this occurrence is intentionally decorative. */
  readonly decorative: boolean;
}

function safeText(value: unknown, max = TEXT_LIMIT): value is string {
  return (
    typeof value === 'string' &&
    value.length <= max &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function safePath(value: unknown): value is string {
  return (
    safeText(value, PATH_LIMIT) &&
    value.length > 0 &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

/** Resolves a normalized local destination with the same path rules as internal-doc-links. */
function resolveTarget(sourcePath: string, destination: string): string | undefined {
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/u.test(destination)) return undefined;
  const hash = destination.indexOf('#');
  const beforeHash = hash < 0 ? destination : destination.slice(0, hash);
  const query = beforeHash.indexOf('?');
  const rawPath = query < 0 ? beforeHash : beforeHash.slice(0, query);
  let path: string;
  let fragment: string;
  try {
    path = decodeURIComponent(rawPath);
    fragment = hash < 0 ? '' : decodeURIComponent(destination.slice(hash + 1));
  } catch {
    return undefined;
  }
  if (!safeText(path) || !safeText(fragment) || path.startsWith('/') || path.includes('\\'))
    return undefined;
  const parts = sourcePath.split('/');
  if (path) {
    const pathParts = path.split('/');
    const lastPart = pathParts[pathParts.length - 1];
    if (lastPart === '' || lastPart === '.' || lastPart === '..') return undefined;
    parts.pop();
    for (const part of pathParts) {
      if (part === '..') {
        if (parts.length === 0) return undefined;
        parts.pop();
      } else if (part !== '' && part !== '.') parts.push(part);
    }
    if (parts.length === 0) return undefined;
  }
  const resolved = parts.join('/');
  return resolved.length <= PATH_LIMIT ? resolved : undefined;
}

/**
 * Reports loss of nonempty alt text only when a stable occurrence remains on the same
 * resolved local target. Input is already parsed and normalized by the caller.
 */
export function detectDocImageReferenceAltLoss(input: {
  readonly before: readonly DocImageReferenceOccurrence[];
  readonly after: readonly DocImageReferenceOccurrence[];
  /** Set true only when the caller has established the existing static-tool provenance requirements. */
  readonly provenanceVerified: boolean;
}): {
  readonly validatorVersion: typeof DOC_IMAGE_REFERENCE_ALT_LOSS_VERSION;
  readonly evidenceLevel: 'static_tool' | 'unverified';
  readonly diagnostics: readonly {
    readonly code: 'nonempty-alt-lost';
    readonly occurrenceId: string;
    readonly sourcePath: string;
    readonly line: number;
    readonly column: number;
  }[];
} {
  const invalid = () => {
    throw new Error('invalid normalized input');
  };
  if (
    !input ||
    !Array.isArray(input.before) ||
    !Array.isArray(input.after) ||
    input.before.length > LIMIT ||
    input.after.length > LIMIT ||
    typeof input.provenanceVerified !== 'boolean'
  )
    invalid();

  const validate = (occurrences: readonly DocImageReferenceOccurrence[]) => {
    const ids = new Set<string>();
    for (const occurrence of occurrences) {
      if (
        !occurrence ||
        typeof occurrence !== 'object' ||
        !safeText(occurrence.id, 256) ||
        occurrence.id.length === 0 ||
        ids.has(occurrence.id) ||
        !safePath(occurrence.sourcePath) ||
        !Number.isSafeInteger(occurrence.line) ||
        occurrence.line < 1 ||
        !Number.isSafeInteger(occurrence.column) ||
        occurrence.column < 1 ||
        (occurrence.altText !== null && !safeText(occurrence.altText)) ||
        typeof occurrence.decorative !== 'boolean' ||
        !occurrence.target ||
        typeof occurrence.target !== 'object' ||
        (occurrence.target.status !== 'resolved' &&
          occurrence.target.status !== 'unavailable' &&
          occurrence.target.status !== 'ambiguous') ||
        (occurrence.target.status === 'resolved' && !safeText(occurrence.target.destination))
      )
        invalid();
      ids.add(occurrence.id);
    }
  };
  validate(input.before);
  validate(input.after);

  const beforeById = new Map(input.before.map((item) => [item.id, item]));
  const diagnostics: {
    code: 'nonempty-alt-lost';
    occurrenceId: string;
    sourcePath: string;
    line: number;
    column: number;
  }[] = [];
  for (const after of input.after) {
    const before = beforeById.get(after.id);
    if (!before || before.decorative || after.decorative) continue;
    if (before.altText === null || before.altText.trim().length === 0) continue;
    if (after.altText === null || after.altText.trim().length > 0) continue;
    if (before.target.status !== 'resolved' || after.target.status !== 'resolved') continue;
    const previousTarget = resolveTarget(before.sourcePath, before.target.destination);
    const nextTarget = resolveTarget(after.sourcePath, after.target.destination);
    if (previousTarget === undefined || previousTarget !== nextTarget) continue;
    diagnostics.push({
      code: 'nonempty-alt-lost',
      occurrenceId: after.id,
      sourcePath: after.sourcePath,
      line: after.line,
      column: after.column,
    });
  }
  return {
    validatorVersion: DOC_IMAGE_REFERENCE_ALT_LOSS_VERSION,
    evidenceLevel: input.provenanceVerified ? 'static_tool' : 'unverified',
    diagnostics,
  };
}
