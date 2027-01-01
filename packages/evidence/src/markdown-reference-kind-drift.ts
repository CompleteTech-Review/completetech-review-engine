import {
  resolveMarkdownReferences,
  type MarkdownReferenceDefinition,
  type MarkdownReferenceUse,
} from './markdown-reference-resolution.js';

export const MARKDOWN_REFERENCE_KIND_DRIFT_VERSION = '1.0.0';
const LIMIT = 1000;
const PATH_LIMIT = 512;
const TEXT_LIMIT = 2048;

export interface MarkdownReferenceKindUse extends MarkdownReferenceUse {
  readonly kind: 'image' | 'link';
}
export interface MarkdownReferenceKindDefinition extends MarkdownReferenceDefinition {
  readonly destination: string;
}
export interface MarkdownReferenceKindRevision {
  readonly complete: boolean;
  readonly uses: readonly MarkdownReferenceKindUse[];
  readonly definitions: readonly MarkdownReferenceKindDefinition[];
}

function text(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= TEXT_LIMIT &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function documentPath(value: unknown): value is string {
  return (
    text(value) &&
    value.length <= PATH_LIMIT &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

/** Canonicalizes supported repository-relative destinations without checking live URLs. */
function resolvedDestination(sourcePath: string, destination: string): string | undefined {
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination)) return undefined;
  const hash = destination.indexOf('#');
  const beforeHash = hash < 0 ? destination : destination.slice(0, hash);
  const queryIndex = beforeHash.indexOf('?');
  const rawPath = queryIndex < 0 ? beforeHash : beforeHash.slice(0, queryIndex);
  const suffix = destination.slice(rawPath.length);
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    return undefined;
  }
  if (decodedPath.startsWith('/') || decodedPath.includes('\\')) return undefined;
  const parts = sourcePath.split('/');
  parts.pop();
  if (decodedPath) {
    const targetParts = decodedPath.split('/');
    if (targetParts.at(-1) === '' || targetParts.at(-1) === '.' || targetParts.at(-1) === '..')
      return undefined;
    for (const part of targetParts) {
      if (part === '' || part === '.') continue;
      if (part === '..') {
        if (parts.length === 0) return undefined;
        parts.pop();
      } else {
        parts.push(part);
      }
    }
  }
  if (parts.length === 0) return undefined;
  const target = parts.join('/');
  if (target.length > PATH_LIMIT) return undefined;
  return `${target}${suffix}`;
}

function validUse(value: unknown): value is MarkdownReferenceKindUse {
  if (!value || typeof value !== 'object') return false;
  const use = value as Partial<MarkdownReferenceKindUse>;
  return (
    documentPath(use.documentPath) &&
    Number.isSafeInteger(use.line) &&
    (use.line ?? 0) >= 1 &&
    text(use.label) &&
    (use.kind === 'image' || use.kind === 'link')
  );
}

function validDefinition(value: unknown): value is MarkdownReferenceKindDefinition {
  if (!value || typeof value !== 'object') return false;
  const definition = value as Partial<MarkdownReferenceKindDefinition>;
  return (
    documentPath(definition.documentPath) &&
    Number.isSafeInteger(definition.line) &&
    (definition.line ?? 0) >= 1 &&
    text(definition.label) &&
    text(definition.destination)
  );
}

interface ResolvedOccurrence {
  readonly documentPath: string;
  readonly destination: string;
  readonly kind: 'image' | 'link';
  readonly line: number;
  readonly ordinal: number;
}

function occurrences(revision: MarkdownReferenceKindRevision): ResolvedOccurrence[] {
  const resolution = resolveMarkdownReferences({
    complete: revision.complete,
    uses: revision.uses,
    definitions: revision.definitions,
  });
  const invalidLocations = new Set(
    resolution.diagnostics.map((item) => `${item.documentPath}\0${item.line}`),
  );
  const destinations = new Map<string, string>();
  for (const definition of revision.definitions) {
    const key = `${definition.documentPath}\0${definition.label}`;
    if (destinations.has(key)) destinations.set(key, '');
    else
      destinations.set(
        key,
        resolvedDestination(definition.documentPath, definition.destination) ?? '',
      );
  }
  const grouped = new Map<string, Omit<ResolvedOccurrence, 'ordinal'>[]>();
  for (const use of revision.uses) {
    if (invalidLocations.has(`${use.documentPath}\0${use.line}`)) continue;
    const destination = destinations.get(`${use.documentPath}\0${use.label}`);
    if (!destination) continue;
    const key = `${use.documentPath}\0${destination}`;
    const group = grouped.get(key) ?? [];
    group.push({ documentPath: use.documentPath, destination, kind: use.kind, line: use.line });
    grouped.set(key, group);
  }
  const result: ResolvedOccurrence[] = [];
  for (const group of grouped.values()) {
    group.sort((left, right) => left.line - right.line || left.kind.localeCompare(right.kind));
    group.forEach((item, ordinal) => result.push({ ...item, ordinal }));
  }
  return result;
}

/** Compares resolved reference occurrence kinds in two caller-extracted revisions. */
export function compareMarkdownReferenceKinds(input: {
  readonly before: MarkdownReferenceKindRevision;
  readonly after: MarkdownReferenceKindRevision;
}): {
  readonly validatorVersion: typeof MARKDOWN_REFERENCE_KIND_DRIFT_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly findings: readonly {
    readonly code: 'reference-kind-changed';
    readonly documentPath: string;
    readonly destination: string;
    readonly before: { readonly kind: 'image' | 'link'; readonly line: number };
    readonly after: { readonly kind: 'image' | 'link'; readonly line: number };
  }[];
} {
  const invalid = () => {
    throw new Error('invalid normalized input');
  };
  if (!input || !input.before || !input.after) invalid();
  for (const revision of [input.before, input.after]) {
    if (
      typeof revision.complete !== 'boolean' ||
      !Array.isArray(revision.uses) ||
      !Array.isArray(revision.definitions) ||
      revision.uses.length > LIMIT ||
      revision.definitions.length > LIMIT
    )
      invalid();
    for (const use of revision.uses) if (!validUse(use)) invalid();
    for (const definition of revision.definitions) {
      if (!validDefinition(definition)) invalid();
      if (
        !/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(definition.destination) &&
        resolvedDestination(definition.documentPath, definition.destination) === undefined
      )
        invalid();
    }
  }
  const before = occurrences(input.before);
  const after = occurrences(input.after);
  const afterByIdentity = new Map(
    after.map((item) => [`${item.documentPath}\0${item.destination}\0${item.ordinal}`, item]),
  );
  const findings = before.flatMap((old) => {
    const current = afterByIdentity.get(`${old.documentPath}\0${old.destination}\0${old.ordinal}`);
    return current && current.kind !== old.kind
      ? [
          {
            code: 'reference-kind-changed' as const,
            documentPath: old.documentPath,
            destination: old.destination,
            before: { kind: old.kind, line: old.line },
            after: { kind: current.kind, line: current.line },
          },
        ]
      : [];
  });
  findings.sort(
    (left, right) =>
      left.documentPath.localeCompare(right.documentPath) ||
      left.destination.localeCompare(right.destination) ||
      left.before.line - right.before.line,
  );
  return {
    validatorVersion: MARKDOWN_REFERENCE_KIND_DRIFT_VERSION,
    evidenceLevel: 'static_tool',
    findings,
  };
}
