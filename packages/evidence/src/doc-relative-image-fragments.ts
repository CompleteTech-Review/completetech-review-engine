/** Compares caller-indexed local SVG fragment references across two revisions. */
export const DOC_RELATIVE_IMAGE_FRAGMENTS_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const PATH_LIMIT = 512;
const TEXT_LIMIT = 2048;
const ID_LIMIT = 512;

export interface DocRelativeImageUse {
  readonly occurrenceId: string;
  readonly sourcePath: string;
  readonly line: number;
  readonly destination: string;
}

export interface DocRelativeSvgIndex {
  readonly path: string;
  /** False means the caller could not completely index this SVG's static IDs. */
  readonly complete: boolean;
  readonly ids: readonly string[];
}

export interface DocRelativeImageFragmentSnapshot {
  readonly uses: readonly DocRelativeImageUse[];
  readonly svgIndexes: readonly DocRelativeSvgIndex[];
}

export interface DocRelativeImageFragmentDiagnostic {
  readonly status: 'new' | 'pre-existing' | 'inconclusive';
  readonly code: 'missing-target' | 'incomplete-index' | 'duplicate-id';
  readonly occurrenceId: string;
  readonly sourcePath: string;
  readonly line: number;
}

function validText(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function validPath(value: unknown): value is string {
  return (
    validText(value, PATH_LIMIT) &&
    !value.includes('\\') &&
    !value.startsWith('/') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function validateSnapshot(snapshot: DocRelativeImageFragmentSnapshot): void {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    !Array.isArray(snapshot.uses) ||
    !Array.isArray(snapshot.svgIndexes) ||
    snapshot.uses.length > ITEM_LIMIT ||
    snapshot.svgIndexes.length > ITEM_LIMIT
  )
    invalid();

  const occurrenceIds = new Set<string>();
  for (const use of snapshot.uses) {
    if (
      !use ||
      typeof use !== 'object' ||
      Array.isArray(use) ||
      !validText(use.occurrenceId, ID_LIMIT) ||
      occurrenceIds.has(use.occurrenceId) ||
      !validPath(use.sourcePath) ||
      !Number.isSafeInteger(use.line) ||
      use.line < 1 ||
      typeof use.destination !== 'string' ||
      use.destination.length > TEXT_LIMIT ||
      [...use.destination].some((character) => {
        const code = character.charCodeAt(0);
        return code < 32 || code === 127;
      })
    )
      invalid();
    occurrenceIds.add(use.occurrenceId);
  }

  const paths = new Set<string>();
  let idCount = 0;
  for (const index of snapshot.svgIndexes) {
    if (
      !index ||
      typeof index !== 'object' ||
      Array.isArray(index) ||
      !validPath(index.path) ||
      !index.path.toLowerCase().endsWith('.svg') ||
      paths.has(index.path) ||
      typeof index.complete !== 'boolean' ||
      !Array.isArray(index.ids)
    )
      invalid();
    paths.add(index.path);
    idCount += index.ids.length;
    if (idCount > ITEM_LIMIT) invalid();
    for (const id of index.ids) if (!validText(id, ID_LIMIT)) invalid();
  }
}

interface TargetAssessment {
  readonly code: DocRelativeImageFragmentDiagnostic['code'];
}

function assess(
  use: DocRelativeImageUse,
  indexes: readonly DocRelativeSvgIndex[],
): TargetAssessment | undefined {
  const destination = use.destination;
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination)) return undefined;
  const hash = destination.indexOf('#');
  if (hash < 0) return undefined;
  const beforeHash = destination.slice(0, hash);
  const query = beforeHash.indexOf('?');
  const rawPath = query < 0 ? beforeHash : beforeHash.slice(0, query);
  const rawFragment = destination.slice(hash + 1);
  let path: string;
  let fragment: string;
  try {
    // One decoding pass preserves a literal percent escape that was encoded by the author.
    path = decodeURIComponent(rawPath);
    fragment = decodeURIComponent(rawFragment);
  } catch {
    return undefined;
  }
  if (!fragment || /^svgView\(/.test(fragment) || path.startsWith('/') || path.includes('\\'))
    return undefined;

  const parts = use.sourcePath.split('/');
  if (path) {
    const pathParts = path.split('/');
    if (pathParts.at(-1) === '' || pathParts.at(-1) === '.' || pathParts.at(-1) === '..')
      return undefined;
    parts.pop();
    for (const part of pathParts) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (!parts.length) return undefined;
        parts.pop();
      } else parts.push(part);
    }
  }
  const targetPath = parts.join('/');
  if (targetPath.length > PATH_LIMIT || !targetPath.toLowerCase().endsWith('.svg'))
    return undefined;
  const index = indexes.find((candidate) => candidate.path === targetPath);
  if (!index || !index.complete) return { code: 'incomplete-index' };
  const count = index.ids.filter((id) => id === fragment).length;
  if (count > 1) return { code: 'duplicate-id' };
  if (count === 0) return { code: 'missing-target' };
  return undefined;
}

/**
 * Reports missing local SVG targets only for image uses retained by occurrence ID.
 * Inputs and SVG ID indexes are supplied by the caller; this function parses no markup.
 */
export function compareDocRelativeImageFragments(input: {
  readonly base: DocRelativeImageFragmentSnapshot;
  readonly head: DocRelativeImageFragmentSnapshot;
}): {
  readonly validatorVersion: typeof DOC_RELATIVE_IMAGE_FRAGMENTS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly DocRelativeImageFragmentDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();
  validateSnapshot(input.base);
  validateSnapshot(input.head);
  const baseUses = new Map(input.base.uses.map((use) => [use.occurrenceId, use]));
  const diagnostics: DocRelativeImageFragmentDiagnostic[] = [];
  for (const use of input.head.uses) {
    const headAssessment = assess(use, input.head.svgIndexes);
    if (!headAssessment) continue;
    const baseUse = baseUses.get(use.occurrenceId);
    const baseAssessment = baseUse ? assess(baseUse, input.base.svgIndexes) : undefined;
    const status =
      headAssessment.code !== 'missing-target' ||
      baseAssessment?.code === 'incomplete-index' ||
      baseAssessment?.code === 'duplicate-id'
        ? 'inconclusive'
        : baseAssessment?.code === headAssessment.code
          ? 'pre-existing'
          : 'new';
    diagnostics.push({
      status,
      code: headAssessment.code,
      occurrenceId: use.occurrenceId,
      sourcePath: use.sourcePath,
      line: use.line,
    });
  }
  diagnostics.sort((a, b) =>
    a.occurrenceId < b.occurrenceId ? -1 : a.occurrenceId > b.occurrenceId ? 1 : 0,
  );
  return {
    validatorVersion: DOC_RELATIVE_IMAGE_FRAGMENTS_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
