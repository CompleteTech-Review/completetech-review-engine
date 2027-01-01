import { validateInternalDocLinks, type DocFile, type DocLink } from './internal-doc-links.js';

/** Offline evidence for retained links whose enclosing Markdown section changed. */
export const MARKDOWN_SECTION_SCOPE_DRIFT_VERSION = '1.0.0';
const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;
const ID_LIMIT = 256;

export interface MarkdownSectionHeading {
  readonly headingId: string;
  readonly path: string;
  readonly anchor: string;
  readonly level: number;
  readonly line: number;
  /** Stable identity for a declared section boundary; omitted headings inherit their nearest ancestor. */
  readonly sectionId?: string;
}
export interface MarkdownSectionSnapshot {
  readonly files: readonly DocFile[];
  readonly headings: readonly MarkdownSectionHeading[];
}
export interface MarkdownSectionLink extends DocLink {
  readonly occurrenceId: string;
}
export type MarkdownSectionScopeDiagnostic =
  | {
      readonly status: 'drift';
      readonly occurrenceId: string;
      readonly sourcePath: string;
      readonly sourceLine: number;
      readonly targetPath: string;
      readonly targetAnchor: string;
      readonly previousTargetLine: number;
      readonly currentTargetLine: number;
      readonly previousSectionId: string;
      readonly currentSectionId: string;
    }
  | {
      readonly status: 'unknown';
      readonly occurrenceId: string;
      readonly sourcePath: string;
      readonly sourceLine: number;
      readonly targetPath: string;
      readonly targetAnchor: string;
      readonly reason:
        'incomplete-inventory' | 'ambiguous-target' | 'target-not-found' | 'missing-current-target';
    };
export type MarkdownSectionScopeResult = {
  readonly helperVersion: typeof MARKDOWN_SECTION_SCOPE_DRIFT_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly MarkdownSectionScopeDiagnostic[];
};

function invalid(): never {
  throw new Error('invalid normalized input');
}
function validText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= TEXT_LIMIT &&
    ![...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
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
function targetOf(
  sourcePath: string,
  destination: string,
): { path: string; anchor: string } | undefined {
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination)) return undefined;
  const hash = destination.indexOf('#');
  if (hash < 0) return undefined;
  let path: string;
  let anchor: string;
  try {
    path = decodeURIComponent(destination.slice(0, hash).split('?')[0] ?? '');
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
  const resolved = parts.join('/');
  return resolved.length <= PATH_LIMIT ? { path: resolved, anchor } : undefined;
}

/** Compares retained internal fragment links using normalized, caller-extracted heading inventories. */
export function compareMarkdownSectionScopeDrift(input: {
  readonly previous: MarkdownSectionSnapshot;
  readonly current: MarkdownSectionSnapshot;
  readonly links: readonly MarkdownSectionLink[];
  readonly previousComplete?: boolean;
  readonly currentComplete?: boolean;
}): MarkdownSectionScopeResult {
  if (!input || !Array.isArray(input.links) || input.links.length > LIMIT) invalid();
  const normalize = (snapshot: MarkdownSectionSnapshot) => {
    if (
      !snapshot ||
      !Array.isArray(snapshot.files) ||
      !Array.isArray(snapshot.headings) ||
      snapshot.files.length > LIMIT ||
      snapshot.headings.length > LIMIT
    )
      invalid();
    const files = new Map<string, DocFile>();
    let anchors = 0;
    for (const file of snapshot.files) {
      if (!file || !validPath(file.path) || files.has(file.path)) invalid();
      if (file.anchors !== undefined) {
        if (!Array.isArray(file.anchors)) invalid();
        anchors += file.anchors.length;
        if (anchors > LIMIT || file.anchors.some((a) => !validText(a) || !a)) invalid();
      }
      files.set(file.path, file);
    }
    const ids = new Set<string>();
    const byFile = new Map<string, MarkdownSectionHeading[]>();
    for (const heading of snapshot.headings) {
      if (
        !heading ||
        !validId(heading.headingId) ||
        ids.has(heading.headingId) ||
        !validPath(heading.path) ||
        !files.has(heading.path) ||
        !validText(heading.anchor) ||
        !heading.anchor ||
        !Number.isSafeInteger(heading.level) ||
        heading.level < 1 ||
        heading.level > 6 ||
        !Number.isSafeInteger(heading.line) ||
        heading.line < 1 ||
        (heading.sectionId !== undefined && !validId(heading.sectionId))
      )
        invalid();
      ids.add(heading.headingId);
      const list = byFile.get(heading.path) ?? [];
      list.push(heading);
      byFile.set(heading.path, list);
    }
    for (const list of byFile.values()) {
      list.sort((a, b) => a.line - b.line);
      for (let i = 1; i < list.length; i++) if (list[i]!.line <= list[i - 1]!.line) invalid();
    }
    return { files, byFile };
  };
  const previous = normalize(input.previous);
  const current = normalize(input.current);
  const seen = new Set<string>();
  for (const link of input.links) {
    if (
      !link ||
      !validId(link.occurrenceId) ||
      seen.has(link.occurrenceId) ||
      !validPath(link.sourcePath) ||
      !current.files.has(link.sourcePath) ||
      !Number.isSafeInteger(link.line) ||
      link.line < 1 ||
      !validText(link.destination)
    )
      invalid();
    seen.add(link.occurrenceId);
  }
  validateInternalDocLinks({ files: [...previous.files.values()], links: [] });
  validateInternalDocLinks({ files: [...current.files.values()], links: input.links });
  const diagnostics: MarkdownSectionScopeDiagnostic[] = [];
  for (const link of input.links) {
    const target = targetOf(link.sourcePath, link.destination);
    if (!target) continue;
    const unknown = (
      reason: Extract<MarkdownSectionScopeDiagnostic, { status: 'unknown' }>['reason'],
    ) =>
      diagnostics.push({
        status: 'unknown',
        occurrenceId: link.occurrenceId,
        sourcePath: link.sourcePath,
        sourceLine: link.line,
        targetPath: target.path,
        targetAnchor: target.anchor,
        reason,
      });
    if (input.previousComplete === false || input.currentComplete === false) {
      unknown('incomplete-inventory');
      continue;
    }
    const oldMatches = (previous.byFile.get(target.path) ?? []).filter(
      (h) => h.anchor === target.anchor,
    );
    if (oldMatches.length > 1) {
      unknown('ambiguous-target');
      continue;
    }
    const old = oldMatches[0];
    if (!old) {
      unknown('target-not-found');
      continue;
    }
    const newMatches = (current.byFile.get(target.path) ?? []).filter(
      (h) => h.anchor === target.anchor,
    );
    if (!newMatches.length) {
      unknown('missing-current-target');
      continue;
    }
    if (newMatches.length > 1) {
      unknown('ambiguous-target');
      continue;
    }
    const now = newMatches[0]!;
    const getBoundary = (
      index: { byFile: Map<string, MarkdownSectionHeading[]> },
      heading: MarkdownSectionHeading,
    ): string | undefined => {
      const list = index.byFile.get(heading.path) ?? [];
      const position = list.indexOf(heading);
      const ancestry: MarkdownSectionHeading[] = [];
      for (let i = 0; i <= position; i++) {
        const candidate = list[i]!;
        while (ancestry.length && ancestry[ancestry.length - 1]!.level >= candidate.level)
          ancestry.pop();
        ancestry.push(candidate);
      }
      for (let i = ancestry.length - 1; i >= 0; i--)
        if (ancestry[i]!.sectionId) return ancestry[i]!.sectionId;
      return undefined;
    };
    const oldSection = getBoundary(previous, old);
    const newSection = getBoundary(current, now);
    if (!oldSection || !newSection) {
      unknown('incomplete-inventory');
      continue;
    }
    if (oldSection !== newSection)
      diagnostics.push({
        status: 'drift',
        occurrenceId: link.occurrenceId,
        sourcePath: link.sourcePath,
        sourceLine: link.line,
        targetPath: target.path,
        targetAnchor: target.anchor,
        previousTargetLine: old.line,
        currentTargetLine: now.line,
        previousSectionId: oldSection,
        currentSectionId: newSection,
      });
  }
  diagnostics.sort((a, b) => compareText(a.occurrenceId, b.occurrenceId));
  return {
    helperVersion: MARKDOWN_SECTION_SCOPE_DRIFT_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
