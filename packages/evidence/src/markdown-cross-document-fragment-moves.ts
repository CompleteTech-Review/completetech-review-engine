import { validateInternalDocLinks, type DocFile, type DocLink } from './internal-doc-links.js';

/** Offline evidence for incoming links left behind when a section moves documents. */
export const MARKDOWN_CROSS_DOCUMENT_FRAGMENT_MOVES_VERSION = '1.0.0';
const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;
const ID_LIMIT = 256;

export interface MarkdownMovedSection {
  /** Caller-confirmed identity for the same section across the two inventories. */
  readonly sectionId: string;
  readonly path: string;
  readonly anchor: string;
  /** Original section location, kept distinct from referring links. */
  readonly line: number;
}

export interface MarkdownMoveSnapshot {
  readonly files: readonly DocFile[];
  readonly sections: readonly MarkdownMovedSection[];
}

export interface MarkdownMoveLink extends DocLink {
  readonly occurrenceId: string;
}

export type MarkdownMoveResult = {
  readonly helperVersion: typeof MARKDOWN_CROSS_DOCUMENT_FRAGMENT_MOVES_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly (
    | {
        readonly status: 'suggested';
        readonly occurrenceId: string;
        readonly oldSectionPath: string;
        readonly oldSectionLine: number;
        readonly referringSourcePath: string;
        readonly referringLine: number;
        readonly suggestedDestination: string;
      }
    | {
        readonly status: 'unresolved';
        readonly occurrenceId: string;
        readonly oldSectionPath: string;
        readonly oldSectionLine: number;
        readonly referringSourcePath: string;
        readonly referringLine: number;
        readonly reason:
          | 'unavailable-old-anchors'
          | 'old-anchor-not-found'
          | 'ambiguous-old-section'
          | 'missing-current-section'
          | 'ambiguous-current-section'
          | 'unavailable-current-anchors'
          | 'current-anchor-not-found'
          | 'candidate-validation-failed';
      }
  )[];
};

function invalid(): never {
  throw new Error('invalid normalized input');
}

function validText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= TEXT_LIMIT &&
    ![...value].some((c) => {
      const n = c.charCodeAt(0);
      return n < 32 || n === 127;
    })
  );
}

function validPath(value: unknown): value is string {
  return (
    validText(value) &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= ID_LIMIT && validText(value)
  );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function parseTarget(
  sourcePath: string,
  destination: string,
): { path: string; anchor: string } | undefined {
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination)) return undefined;
  const hash = destination.indexOf('#');
  if (hash < 0) return undefined;
  const rawPath = destination.slice(0, hash).split('?')[0] ?? '';
  let path: string;
  let anchor: string;
  try {
    path = decodeURIComponent(rawPath);
    anchor = decodeURIComponent(destination.slice(hash + 1));
  } catch {
    return undefined;
  }
  if (
    !validText(path) ||
    !validText(anchor) ||
    !anchor ||
    path.startsWith('/') ||
    path.includes('\\')
  )
    return undefined;
  const parts = sourcePath.split('/');
  if (path) {
    const pathParts = path.split('/');
    if (['', '.', '..'].includes(pathParts[pathParts.length - 1] ?? '')) return undefined;
    parts.pop();
    for (const part of pathParts) {
      if (part === '..') {
        if (!parts.length) return undefined;
        parts.pop();
      } else if (part !== '.' && part !== '') parts.push(part);
    }
  }
  const targetPath = parts.join('/');
  return targetPath.length <= PATH_LIMIT ? { path: targetPath, anchor } : undefined;
}

function relativeDestination(sourcePath: string, targetPath: string, anchor: string): string {
  if (sourcePath === targetPath) return `#${encodeURIComponent(anchor)}`;
  const sourceDir = sourcePath.split('/').slice(0, -1);
  const targetParts = targetPath.split('/');
  let common = 0;
  while (
    common < sourceDir.length &&
    common < targetParts.length - 1 &&
    sourceDir[common] === targetParts[common]
  )
    common++;
  const parts = [
    ...sourceDir.slice(common).map(() => '..'),
    ...targetParts.slice(common).map((part) => encodeURIComponent(part)),
  ];
  return `${parts.join('/')}#${encodeURIComponent(anchor)}`;
}

/** Diagnoses only retained links to a moved section; never edits Markdown or fetches URLs. */
export function validateMarkdownCrossDocumentFragmentMoves(input: {
  readonly previous: MarkdownMoveSnapshot;
  readonly current: MarkdownMoveSnapshot;
  readonly links: readonly MarkdownMoveLink[];
}): MarkdownMoveResult {
  if (!input || !Array.isArray(input.links) || input.links.length > LIMIT) invalid();
  const normalize = (snapshot: MarkdownMoveSnapshot) => {
    if (
      !snapshot ||
      !Array.isArray(snapshot.files) ||
      !Array.isArray(snapshot.sections) ||
      snapshot.files.length > LIMIT ||
      snapshot.sections.length > LIMIT
    )
      invalid();
    const files = new Map<string, DocFile>();
    let anchorCount = 0;
    for (const file of snapshot.files) {
      if (!file || !validPath(file.path) || files.has(file.path)) invalid();
      if (file.anchors !== undefined) {
        if (!Array.isArray(file.anchors)) invalid();
        anchorCount += file.anchors.length;
        if (
          anchorCount > LIMIT ||
          (file.anchors as readonly unknown[]).some((anchor) => !validText(anchor) || !anchor)
        )
          invalid();
      }
      files.set(file.path, file);
    }
    const sections = new Map<string, MarkdownMovedSection>();
    for (const section of snapshot.sections) {
      if (
        !section ||
        !validId(section.sectionId) ||
        sections.has(section.sectionId) ||
        !validPath(section.path) ||
        !validText(section.anchor) ||
        !section.anchor ||
        !Number.isSafeInteger(section.line) ||
        section.line < 1 ||
        !files.has(section.path)
      )
        invalid();
      sections.set(section.sectionId, section);
    }
    return { files, sections };
  };
  const previous = normalize(input.previous);
  const current = normalize(input.current);
  const linksById = new Map<string, MarkdownMoveLink>();
  for (const link of input.links) {
    if (
      !link ||
      !validId(link.occurrenceId) ||
      linksById.has(link.occurrenceId) ||
      !validPath(link.sourcePath) ||
      !current.files.has(link.sourcePath) ||
      !Number.isSafeInteger(link.line) ||
      link.line < 1 ||
      !validText(link.destination)
    )
      invalid();
    linksById.set(link.occurrenceId, link);
  }
  // Both complete file inventories and extracted links use the established validator.
  validateInternalDocLinks({ files: [...previous.files.values()], links: [] });
  const validation = validateInternalDocLinks({
    files: [...current.files.values()],
    links: [...linksById.values()],
  });
  const diagnostics: MarkdownMoveResult['diagnostics'][number][] = [];
  for (const [occurrenceIndex, link] of [...linksById.values()].entries()) {
    const target = parseTarget(link.sourcePath, link.destination);
    if (!target) continue;
    const matchingSections = [...previous.sections.entries()]
      .filter(([, section]) => target.path === section.path && target.anchor === section.anchor)
      .sort(([a], [b]) => compareText(a, b));
    if (matchingSections.length > 1) {
      const oldSection = matchingSections[0]?.[1];
      if (!oldSection) invalid();
      diagnostics.push({
        status: 'unresolved',
        occurrenceId: link.occurrenceId,
        oldSectionPath: oldSection.path,
        oldSectionLine: oldSection.line,
        referringSourcePath: link.sourcePath,
        referringLine: link.line,
        reason: 'ambiguous-old-section',
      });
      continue;
    }
    for (const [sectionId, oldSection] of matchingSections) {
      const newSection = current.sections.get(sectionId);
      let reason:
        | Extract<MarkdownMoveResult['diagnostics'][number], { status: 'unresolved' }>['reason']
        | undefined;
      const oldFile = previous.files.get(oldSection.path);
      if (!oldFile?.anchors) reason = 'unavailable-old-anchors';
      else if (!oldFile.anchors.includes(oldSection.anchor)) reason = 'old-anchor-not-found';
      else if (
        !newSection ||
        (newSection.path === oldSection.path && newSection.anchor === oldSection.anchor)
      )
        reason = 'missing-current-section';
      else if (
        [...current.sections.values()].filter(
          (section) => section.path === newSection.path && section.anchor === newSection.anchor,
        ).length !== 1
      )
        reason = 'ambiguous-current-section';
      const newFile = newSection && current.files.get(newSection.path);
      if (!reason && !newFile?.anchors) reason = 'unavailable-current-anchors';
      else if (!reason && newFile && !newFile.anchors?.includes(newSection!.anchor))
        reason = 'current-anchor-not-found';
      if (reason) {
        diagnostics.push({
          status: 'unresolved',
          occurrenceId: link.occurrenceId,
          oldSectionPath: oldSection.path,
          oldSectionLine: oldSection.line,
          referringSourcePath: link.sourcePath,
          referringLine: link.line,
          reason,
        });
        continue;
      }
      const destination = relativeDestination(
        link.sourcePath,
        newSection!.path,
        newSection!.anchor,
      );
      const candidate = validateInternalDocLinks({
        files: [...current.files.values()],
        links: [{ sourcePath: link.sourcePath, line: link.line, destination }],
      });
      if (
        destination.length > TEXT_LIMIT ||
        candidate.diagnostics.length > 0 ||
        validation.diagnostics.some(
          (d) => d.linkIndex === occurrenceIndex && d.code === 'invalid-destination',
        )
      ) {
        diagnostics.push({
          status: 'unresolved',
          occurrenceId: link.occurrenceId,
          oldSectionPath: oldSection.path,
          oldSectionLine: oldSection.line,
          referringSourcePath: link.sourcePath,
          referringLine: link.line,
          reason: 'candidate-validation-failed',
        });
      } else {
        diagnostics.push({
          status: 'suggested',
          occurrenceId: link.occurrenceId,
          oldSectionPath: oldSection.path,
          oldSectionLine: oldSection.line,
          referringSourcePath: link.sourcePath,
          referringLine: link.line,
          suggestedDestination: destination,
        });
      }
    }
  }
  diagnostics.sort((a, b) => compareText(a.occurrenceId, b.occurrenceId));
  return {
    helperVersion: MARKDOWN_CROSS_DOCUMENT_FRAGMENT_MOVES_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
