import {
  validateInternalDocLinks,
  type DocFile,
  type DocLink,
  type DocLinkDiagnosticCode,
} from './internal-doc-links.js';

/** Pure offline helper joining broken internal link diagnostics to supplied rename correspondence. */
export const DOC_LINK_FRAGMENT_RENAMES_VERSION = '1.0.0';
const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;
const ID_LIMIT = 256;

export interface DocHeadingEntry {
  /** Caller-assigned stable identity connecting a heading across base and head. */
  readonly headingId: string;
  /** Exact renderer-generated anchor ID in this revision. */
  readonly anchor: string;
}

export interface DocCorrespondenceFile {
  /** Repository-relative path in this revision. */
  readonly path: string;
  /** Optional caller-assigned stable identity connecting a file across base and head. */
  readonly fileId?: string;
  /** Complete renderer-generated anchor IDs; omitted means unavailable, not empty. */
  readonly anchors?: readonly string[];
  /** Supplied heading correspondence entries for this file; omitted means unavailable. */
  readonly headings?: readonly DocHeadingEntry[];
}

export interface DocLinkOccurrence extends DocLink {
  readonly occurrenceId: string;
}

export interface DocLinkFragmentRenameSnapshot {
  readonly files: readonly DocCorrespondenceFile[];
  readonly links: readonly DocLinkOccurrence[];
}

export type DocLinkFragmentUnresolvedReason =
  | 'unsupported-diagnostic'
  | 'missing-base-occurrence'
  | 'invalid-base-destination'
  | 'missing-base-fragment'
  | 'missing-base-file'
  | 'unavailable-base-anchors'
  | 'base-anchor-not-found'
  | 'unavailable-base-headings'
  | 'ambiguous-base-anchor'
  | 'missing-head-file-mapping'
  | 'head-target-mismatch'
  | 'unavailable-head-anchors'
  | 'unavailable-head-headings'
  | 'deleted-heading'
  | 'head-anchor-not-found'
  | 'candidate-validation-failed';

export type DocLinkFragmentRenameDiagnostic =
  | {
      readonly status: 'suggested';
      readonly code: 'missing-anchor' | 'missing-file';
      readonly occurrenceId: string;
      readonly sourcePath: string;
      readonly line: number;
      readonly suggestedDestination: string;
    }
  | {
      readonly status: 'unresolved';
      readonly code: DocLinkDiagnosticCode;
      readonly occurrenceId: string;
      readonly sourcePath: string;
      readonly line: number;
      readonly reason: DocLinkFragmentUnresolvedReason;
    };

export interface DocLinkFragmentRenameResult {
  readonly helperVersion: typeof DOC_LINK_FRAGMENT_RENAMES_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly DocLinkFragmentRenameDiagnostic[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function hasControlChars(value: string): boolean {
  return [...value].some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= TEXT_LIMIT && !hasControlChars(value);
}

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= ID_LIMIT &&
    !hasControlChars(value)
  );
}

function validFilePath(value: unknown): value is string {
  return (
    validText(value) &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

interface NormalizedFile {
  readonly path: string;
  readonly fileId: string | undefined;
  readonly anchors: Set<string> | undefined;
  readonly headingsById: Map<string, string> | undefined;
  readonly headingIdsByAnchor: Map<string, string[]> | undefined;
}

interface NormalizedSnapshot {
  readonly filesByPath: Map<string, NormalizedFile>;
  readonly filesById: Map<string, NormalizedFile>;
  readonly validatorFiles: DocFile[];
  readonly links: DocLink[];
  readonly linksByOccurrenceId: Map<string, DocLink>;
  readonly occurrenceIds: string[];
}

function normalizeSnapshot(snapshot: unknown): NormalizedSnapshot {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) invalid();
  const raw = snapshot as Partial<DocLinkFragmentRenameSnapshot>;
  if (
    !Array.isArray(raw.files) ||
    !Array.isArray(raw.links) ||
    raw.files.length > LIMIT ||
    raw.links.length > LIMIT
  )
    invalid();

  const filesByPath = new Map<string, NormalizedFile>();
  const filesById = new Map<string, NormalizedFile>();
  const validatorFiles: DocFile[] = [];
  let headingCount = 0;

  for (const file of raw.files) {
    if (!file || typeof file !== 'object' || Array.isArray(file)) invalid();
    if (!validFilePath(file.path) || filesByPath.has(file.path)) invalid();

    let fileId: string | undefined;
    if (file.fileId !== undefined) {
      if (!validId(file.fileId) || filesById.has(file.fileId)) invalid();
      fileId = file.fileId;
    }

    let anchors: Set<string> | undefined;
    let validatorAnchors: string[] | undefined;
    if (file.anchors !== undefined) {
      if (!Array.isArray(file.anchors)) invalid();
      anchors = new Set<string>();
      validatorAnchors = [];
      for (const anchor of file.anchors) {
        if (!validText(anchor) || anchor.length === 0) invalid();
        anchors.add(anchor);
        validatorAnchors.push(anchor);
      }
    }

    let headingsById: Map<string, string> | undefined;
    let headingIdsByAnchor: Map<string, string[]> | undefined;
    if (file.headings !== undefined) {
      if (!Array.isArray(file.headings)) invalid();
      headingCount += file.headings.length;
      if (headingCount > LIMIT) invalid();
      headingsById = new Map<string, string>();
      headingIdsByAnchor = new Map<string, string[]>();
      for (const entry of file.headings) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) invalid();
        if (
          !validId(entry.headingId) ||
          headingsById.has(entry.headingId) ||
          !validText(entry.anchor) ||
          entry.anchor.length === 0
        )
          invalid();
        headingsById.set(entry.headingId, entry.anchor);
        const ids = headingIdsByAnchor.get(entry.anchor) ?? [];
        ids.push(entry.headingId);
        headingIdsByAnchor.set(entry.anchor, ids);
      }
    }

    const normalizedFile: NormalizedFile = {
      path: file.path,
      fileId,
      anchors,
      headingsById,
      headingIdsByAnchor,
    };
    filesByPath.set(file.path, normalizedFile);
    if (fileId !== undefined) filesById.set(fileId, normalizedFile);
    validatorFiles.push(
      validatorAnchors === undefined
        ? { path: file.path }
        : { path: file.path, anchors: validatorAnchors },
    );
  }

  const links: DocLink[] = [];
  const linksByOccurrenceId = new Map<string, DocLink>();
  const occurrenceIds: string[] = [];

  for (const link of raw.links) {
    if (
      !link ||
      typeof link !== 'object' ||
      Array.isArray(link) ||
      !validId(link.occurrenceId) ||
      linksByOccurrenceId.has(link.occurrenceId)
    )
      invalid();
    const normalizedLink: DocLink = {
      sourcePath: link.sourcePath,
      line: link.line,
      destination: link.destination,
    };
    links.push(normalizedLink);
    linksByOccurrenceId.set(link.occurrenceId, normalizedLink);
    occurrenceIds.push(link.occurrenceId);
  }

  return {
    filesByPath,
    filesById,
    validatorFiles,
    links,
    linksByOccurrenceId,
    occurrenceIds,
  };
}

interface ParsedInternalDestination {
  readonly rawQuery: string;
  readonly targetPath: string;
  readonly fragment: string;
}

function parseInternalDestination(
  sourcePath: string,
  destination: string,
): ParsedInternalDestination | undefined {
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination)) return undefined;
  const hash = destination.indexOf('#');
  const beforeHash = hash < 0 ? destination : destination.slice(0, hash);
  const query = beforeHash.indexOf('?');
  const rawPath = query < 0 ? beforeHash : beforeHash.slice(0, query);
  const rawQuery = query < 0 ? '' : beforeHash.slice(query);
  const rawFragment = hash < 0 ? '' : destination.slice(hash + 1);
  let path: string;
  let fragment: string;
  try {
    path = decodeURIComponent(rawPath);
    fragment = decodeURIComponent(rawFragment);
  } catch {
    return undefined;
  }
  if (!validText(path) || !validText(fragment) || path.startsWith('/') || path.includes('\\')) {
    return undefined;
  }
  const parts = sourcePath.split('/');
  if (path) {
    const pathParts = path.split('/');
    const lastPart = pathParts[pathParts.length - 1];
    if (lastPart === '' || lastPart === '.' || lastPart === '..') return undefined;
    parts.pop();
    for (const part of pathParts) {
      if (part === '..') {
        if (!parts.length) return undefined;
        parts.pop();
      } else if (part !== '' && part !== '.') {
        parts.push(part);
      }
    }
    if (!parts.length) return undefined;
  }
  const targetPath = parts.join('/');
  if (targetPath.length > PATH_LIMIT) return undefined;
  return { rawQuery, targetPath, fragment };
}

function buildRelativeDestination(
  sourcePath: string,
  targetPath: string,
  rawQuery: string,
  anchor: string,
): string {
  const encodedFragment = encodeURIComponent(anchor);
  if (sourcePath === targetPath) return `${rawQuery}#${encodedFragment}`;
  const sourceDir = sourcePath.split('/').slice(0, -1);
  const targetParts = targetPath.split('/');
  let common = 0;
  while (
    common < sourceDir.length &&
    common < targetParts.length - 1 &&
    sourceDir[common] === targetParts[common]
  ) {
    common += 1;
  }
  const relativeParts: string[] = [];
  for (let i = common; i < sourceDir.length; i += 1) relativeParts.push('..');
  for (let i = common; i < targetParts.length; i += 1) {
    const part = targetParts[i];
    if (part !== undefined) relativeParts.push(encodeURIComponent(part));
  }
  return `${relativeParts.join('/')}${rawQuery}#${encodedFragment}`;
}

function resolveSuggestion(
  base: NormalizedSnapshot,
  head: NormalizedSnapshot,
  occurrenceId: string,
  headLink: DocLink,
  code: 'missing-anchor' | 'missing-file',
):
  | { readonly ok: true; readonly suggestedDestination: string }
  | { readonly ok: false; readonly reason: DocLinkFragmentUnresolvedReason } {
  const baseLink = base.linksByOccurrenceId.get(occurrenceId);
  if (!baseLink) return { ok: false, reason: 'missing-base-occurrence' };

  const baseParsed = parseInternalDestination(baseLink.sourcePath, baseLink.destination);
  if (!baseParsed) return { ok: false, reason: 'invalid-base-destination' };
  if (!baseParsed.fragment) return { ok: false, reason: 'missing-base-fragment' };

  const baseTargetFile = base.filesByPath.get(baseParsed.targetPath);
  if (!baseTargetFile) return { ok: false, reason: 'missing-base-file' };
  if (!baseTargetFile.anchors) return { ok: false, reason: 'unavailable-base-anchors' };
  if (!baseTargetFile.anchors.has(baseParsed.fragment))
    return { ok: false, reason: 'base-anchor-not-found' };
  if (!baseTargetFile.headingIdsByAnchor) return { ok: false, reason: 'unavailable-base-headings' };

  const matchingHeadingIds = baseTargetFile.headingIdsByAnchor.get(baseParsed.fragment);
  if (!matchingHeadingIds || matchingHeadingIds.length !== 1)
    return { ok: false, reason: 'ambiguous-base-anchor' };
  const headingId = matchingHeadingIds[0];
  if (headingId === undefined) return { ok: false, reason: 'ambiguous-base-anchor' };

  const headTargetFile =
    baseTargetFile.fileId !== undefined
      ? head.filesById.get(baseTargetFile.fileId)
      : (() => {
          const candidate = head.filesByPath.get(baseTargetFile.path);
          return candidate && candidate.fileId === undefined ? candidate : undefined;
        })();
  if (!headTargetFile) return { ok: false, reason: 'missing-head-file-mapping' };
  const headParsed = parseInternalDestination(headLink.sourcePath, headLink.destination);
  if (
    !headParsed ||
    (code === 'missing-anchor' && headParsed.targetPath !== headTargetFile.path) ||
    (code === 'missing-file' && head.filesByPath.has(headParsed.targetPath))
  )
    return { ok: false, reason: 'head-target-mismatch' };
  if (!headTargetFile.anchors) return { ok: false, reason: 'unavailable-head-anchors' };
  if (!headTargetFile.headingsById) return { ok: false, reason: 'unavailable-head-headings' };

  const headAnchor = headTargetFile.headingsById.get(headingId);
  if (headAnchor === undefined) return { ok: false, reason: 'deleted-heading' };
  if (!headTargetFile.anchors.has(headAnchor))
    return { ok: false, reason: 'head-anchor-not-found' };

  const candidateDestination = buildRelativeDestination(
    headLink.sourcePath,
    headTargetFile.path,
    headParsed.rawQuery,
    headAnchor,
  );
  if (candidateDestination.length > TEXT_LIMIT)
    return { ok: false, reason: 'candidate-validation-failed' };

  const check = validateInternalDocLinks({
    files: head.validatorFiles,
    links: [
      {
        sourcePath: headLink.sourcePath,
        line: headLink.line,
        destination: candidateDestination,
      },
    ],
  });
  if (check.diagnostics.length > 0) return { ok: false, reason: 'candidate-validation-failed' };

  return { ok: true, suggestedDestination: candidateDestination };
}

/**
 * Joins head internal link diagnostics to caller-supplied base and head file/heading
 * correspondence and emits exact relative target suggestions only when verified against
 * the head link validator. Never edits documents or guesses replacements.
 */
export function suggestDocLinkFragmentRenames(input: {
  readonly base: DocLinkFragmentRenameSnapshot;
  readonly head: DocLinkFragmentRenameSnapshot;
}): DocLinkFragmentRenameResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();
  const base = normalizeSnapshot(input.base);
  const head = normalizeSnapshot(input.head);

  // Validate both snapshots through the existing internal link checker.
  validateInternalDocLinks({ files: base.validatorFiles, links: base.links });
  const headValidation = validateInternalDocLinks({
    files: head.validatorFiles,
    links: head.links,
  });

  const diagnostics: DocLinkFragmentRenameDiagnostic[] = [];
  for (const diagnostic of headValidation.diagnostics) {
    const occurrenceId = head.occurrenceIds[diagnostic.linkIndex];
    const headLink = head.links[diagnostic.linkIndex];
    if (occurrenceId === undefined || !headLink) invalid();

    if (diagnostic.code !== 'missing-anchor' && diagnostic.code !== 'missing-file') {
      diagnostics.push({
        status: 'unresolved',
        code: diagnostic.code,
        occurrenceId,
        sourcePath: headLink.sourcePath,
        line: headLink.line,
        reason: 'unsupported-diagnostic',
      });
      continue;
    }

    const resolution = resolveSuggestion(base, head, occurrenceId, headLink, diagnostic.code);
    if (resolution.ok) {
      diagnostics.push({
        status: 'suggested',
        code: diagnostic.code,
        occurrenceId,
        sourcePath: headLink.sourcePath,
        line: headLink.line,
        suggestedDestination: resolution.suggestedDestination,
      });
    } else {
      diagnostics.push({
        status: 'unresolved',
        code: diagnostic.code,
        occurrenceId,
        sourcePath: headLink.sourcePath,
        line: headLink.line,
        reason: resolution.reason,
      });
    }
  }

  diagnostics.sort((left, right) => compareText(left.occurrenceId, right.occurrenceId));

  return {
    helperVersion: DOC_LINK_FRAGMENT_RENAMES_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
