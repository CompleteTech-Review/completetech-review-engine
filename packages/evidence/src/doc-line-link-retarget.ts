/** Detects unchanged source-line links that resolve to a different declaration. */
export const DOC_LINE_LINK_RETARGET_VERSION = '1.0.0';
const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;
const ID_LIMIT = 256;

export interface DocLineDeclarationSpan {
  /** Caller-assigned stable identity for this declaration across snapshots. */
  readonly declarationId: string;
  readonly startLine: number;
  readonly endLine: number;
}

export interface DocLineRetargetFile {
  readonly path: string;
  /** Exact count for this snapshot; omitted means unavailable. */
  readonly lineCount?: number;
  /** Omitted means declaration extraction is incomplete for this file. */
  readonly declarations?: readonly DocLineDeclarationSpan[];
}

export interface DocLineRetargetLink {
  /** Caller-assigned stable identity for this link occurrence across snapshots. */
  readonly occurrenceId: string;
  readonly sourcePath: string;
  readonly sourceLine: number;
  readonly destination: string;
}

export interface DocLineRetargetSnapshot {
  readonly files: readonly DocLineRetargetFile[];
  readonly links: readonly DocLineRetargetLink[];
  /** Whether the caller's file inventory is complete for this snapshot. */
  readonly inventoryComplete: boolean;
}

export type DocLineLinkRetargetDiagnostic =
  | {
      readonly status: 'retargeted';
      readonly occurrenceId: string;
      readonly sourcePath: string;
      readonly sourceLine: number;
      readonly targetPath: string;
      readonly startLine: number;
      readonly endLine: number;
      readonly previousDeclaration: {
        readonly declarationId: string;
        readonly startLine: number;
        readonly endLine: number;
      };
      readonly currentDeclaration: {
        readonly declarationId: string;
        readonly startLine: number;
        readonly endLine: number;
      };
    }
  | {
      readonly status: 'inconclusive';
      readonly reason:
        | 'line-count-unavailable'
        | 'inventory-incomplete'
        | 'declarations-incomplete'
        | 'unresolved-range'
        | 'partial-overlap'
        | 'ambiguous-declarations';
      readonly occurrenceId: string;
      readonly sourcePath: string;
      readonly sourceLine: number;
      readonly targetPath: string;
      readonly startLine: number;
      readonly endLine: number;
    };

function text(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= TEXT_LIMIT &&
    ![...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  );
}
function validPath(value: unknown): value is string {
  return (
    text(value) &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
function validId(value: unknown): value is string {
  return text(value) && value.length > 0 && value.length <= ID_LIMIT;
}
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

interface NormalizedSnapshot {
  readonly files: Map<string, DocLineRetargetFile>;
  readonly links: Map<string, DocLineRetargetLink>;
  readonly inventoryComplete: boolean;
}

function normalize(snapshot: DocLineRetargetSnapshot): NormalizedSnapshot {
  const invalid = (): never => {
    throw new Error('invalid normalized input');
  };
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    !Array.isArray(snapshot.files) ||
    !Array.isArray(snapshot.links) ||
    snapshot.files.length > LIMIT ||
    snapshot.links.length > LIMIT ||
    typeof snapshot.inventoryComplete !== 'boolean'
  )
    invalid();
  const files = new Map<string, DocLineRetargetFile>();
  let declarationCount = 0;
  const ids = new Set<string>();
  for (const file of snapshot.files) {
    if (
      !file ||
      typeof file !== 'object' ||
      !validPath(file.path) ||
      files.has(file.path) ||
      (file.lineCount !== undefined &&
        (!Number.isSafeInteger(file.lineCount) || file.lineCount < 0))
    )
      invalid();
    if (file.declarations !== undefined) {
      if (!Array.isArray(file.declarations)) invalid();
      declarationCount += file.declarations.length;
      if (declarationCount > LIMIT) invalid();
      for (const span of file.declarations) {
        if (
          !span ||
          typeof span !== 'object' ||
          !validId(span.declarationId) ||
          ids.has(span.declarationId) ||
          !Number.isSafeInteger(span.startLine) ||
          !Number.isSafeInteger(span.endLine) ||
          span.startLine < 1 ||
          span.endLine < span.startLine ||
          (file.lineCount !== undefined && span.endLine > file.lineCount)
        )
          invalid();
        ids.add(span.declarationId);
      }
    }
    files.set(file.path, file);
  }
  const links = new Map<string, DocLineRetargetLink>();
  for (const link of snapshot.links) {
    if (
      !link ||
      typeof link !== 'object' ||
      !validId(link.occurrenceId) ||
      links.has(link.occurrenceId) ||
      !validPath(link.sourcePath) ||
      !files.has(link.sourcePath) ||
      !Number.isSafeInteger(link.sourceLine) ||
      link.sourceLine < 1 ||
      !text(link.destination)
    )
      invalid();
    links.set(link.occurrenceId, link);
  }
  return { files, links, inventoryComplete: snapshot.inventoryComplete };
}

function resolve(
  sourcePath: string,
  destination: string,
): { path: string; start: number; end: number } | undefined {
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination)) return undefined;
  const hash = destination.indexOf('#');
  if (hash < 0) return undefined;
  const before = destination.slice(0, hash);
  const query = before.indexOf('?');
  let rawPath: string;
  let fragment: string;
  try {
    rawPath = decodeURIComponent(query < 0 ? before : before.slice(0, query));
    fragment = decodeURIComponent(destination.slice(hash + 1));
  } catch {
    return undefined;
  }
  if (!text(rawPath) || !text(fragment) || rawPath.startsWith('/') || rawPath.includes('\\'))
    return undefined;
  const match = /^L([0-9]+)(?:-L([0-9]+))?$/.exec(fragment);
  if (!match) return undefined;
  const start = Number(match[1]);
  const end = match[2] === undefined ? start : Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start)
    return undefined;
  const parts = sourcePath.split('/');
  if (rawPath) {
    const segments = rawPath.split('/');
    if (['', '.', '..'].includes(segments[segments.length - 1] ?? '')) return undefined;
    parts.pop();
    for (const segment of segments) {
      if (segment === '..') {
        if (!parts.length) return undefined;
        parts.pop();
      } else if (segment !== '' && segment !== '.') parts.push(segment);
    }
  }
  const path = parts.join('/');
  return path && path.length <= PATH_LIMIT ? { path, start, end } : undefined;
}

type InconclusiveReason =
  | 'line-count-unavailable'
  | 'inventory-incomplete'
  | 'declarations-incomplete'
  | 'unresolved-range'
  | 'partial-overlap'
  | 'ambiguous-declarations';

function resolution(
  file: DocLineRetargetFile | undefined,
  range: { start: number; end: number },
  complete: boolean,
): { declaration?: DocLineDeclarationSpan; reason?: InconclusiveReason } {
  if (!file) return { reason: complete ? 'unresolved-range' : 'inventory-incomplete' };
  if (file.lineCount === undefined) return { reason: 'line-count-unavailable' };
  if (range.end > file.lineCount) return { reason: 'unresolved-range' };
  if (file.declarations === undefined) return { reason: 'declarations-incomplete' };
  const overlaps = file.declarations.filter(
    (d) => d.startLine <= range.end && d.endLine >= range.start,
  );
  if (overlaps.some((d) => d.startLine > range.start || d.endLine < range.end))
    return { reason: 'partial-overlap' };
  if (overlaps.length > 1) return { reason: 'ambiguous-declarations' };
  if (!overlaps[0]) return { reason: 'unresolved-range' };
  return { declaration: overlaps[0] };
}

/** Compares unchanged links against caller-normalized base/head inventories; performs no I/O. */
export function detectDocLineLinkRetargeting(input: {
  readonly base: DocLineRetargetSnapshot;
  readonly head: DocLineRetargetSnapshot;
}): {
  readonly validatorVersion: typeof DOC_LINE_LINK_RETARGET_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly DocLineLinkRetargetDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  const base = normalize(input.base);
  const head = normalize(input.head);
  const diagnostics: DocLineLinkRetargetDiagnostic[] = [];
  for (const [occurrenceId, currentLink] of head.links) {
    const previousLink = base.links.get(occurrenceId);
    if (!previousLink || previousLink.destination !== currentLink.destination) continue;
    const previousRange = resolve(previousLink.sourcePath, previousLink.destination);
    const currentRange = resolve(currentLink.sourcePath, currentLink.destination);
    if (
      !previousRange ||
      !currentRange ||
      previousRange.path !== currentRange.path ||
      previousRange.start !== currentRange.start ||
      previousRange.end !== currentRange.end
    )
      continue;
    const targetPath = currentRange.path;
    const before = resolution(base.files.get(targetPath), previousRange, base.inventoryComplete);
    const after = resolution(head.files.get(targetPath), currentRange, head.inventoryComplete);
    if (before.reason || after.reason) {
      diagnostics.push({
        status: 'inconclusive',
        reason: before.reason ?? after.reason ?? 'unresolved-range',
        occurrenceId,
        sourcePath: currentLink.sourcePath,
        sourceLine: currentLink.sourceLine,
        targetPath,
        startLine: currentRange.start,
        endLine: currentRange.end,
      });
      continue;
    }
    if (
      before.declaration &&
      after.declaration &&
      before.declaration.declarationId !== after.declaration.declarationId
    ) {
      diagnostics.push({
        status: 'retargeted',
        occurrenceId,
        sourcePath: currentLink.sourcePath,
        sourceLine: currentLink.sourceLine,
        targetPath,
        startLine: currentRange.start,
        endLine: currentRange.end,
        previousDeclaration: {
          declarationId: before.declaration.declarationId,
          startLine: before.declaration.startLine,
          endLine: before.declaration.endLine,
        },
        currentDeclaration: {
          declarationId: after.declaration.declarationId,
          startLine: after.declaration.startLine,
          endLine: after.declaration.endLine,
        },
      });
    }
  }
  diagnostics.sort((a, b) => compareText(a.occurrenceId, b.occurrenceId));
  return {
    validatorVersion: DOC_LINE_LINK_RETARGET_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
