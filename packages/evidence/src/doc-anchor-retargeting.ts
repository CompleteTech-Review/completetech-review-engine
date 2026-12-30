/** Detects retained internal doc links whose resolved heading identity changed. */
export const DOC_ANCHOR_RETARGETING_VERSION = '1.0.0';
const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;
const ID_LIMIT = 256;

export interface DocHeadingAnchor {
  /** Caller-assigned stable identity for this heading across revisions. */
  readonly headingId: string;
  /** Exact anchor ID supplied by the renderer, including any duplicate suffix. */
  readonly anchorId: string;
  /** One-based source line of this heading in the containing file. */
  readonly line: number;
}

export interface DocRetargetingFile {
  readonly path: string;
  /** Omitted means the renderer inventory is unavailable; [] means known empty. */
  readonly anchors?: readonly DocHeadingAnchor[];
}

export interface DocRetargetingLink {
  /** Caller-assigned stable identity for this link occurrence across revisions. */
  readonly occurrenceId: string;
  readonly sourcePath: string;
  readonly line: number;
  readonly destination: string;
}

export interface DocRetargetingSnapshot {
  readonly files: readonly DocRetargetingFile[];
  readonly links: readonly DocRetargetingLink[];
}

export interface DocHeadingLocation {
  readonly headingId: string;
  readonly path: string;
  readonly line: number;
}

export type DocAnchorRetargetingDiagnostic =
  | {
      readonly status: 'retargeted';
      readonly occurrenceId: string;
      readonly sourcePath: string;
      readonly line: number;
      readonly targetPath: string;
      readonly previousHeading: DocHeadingLocation;
      readonly currentHeading: DocHeadingLocation;
    }
  | {
      readonly status: 'inconclusive';
      readonly reason: 'unknown-anchors' | 'ambiguous-anchor';
      readonly occurrenceId: string;
      readonly sourcePath: string;
      readonly line: number;
      readonly targetPath: string;
    };

function hasControlChar(value: string): boolean {
  return [...value].some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length <= TEXT_LIMIT && !hasControlChar(value);
}

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= ID_LIMIT &&
    !hasControlChar(value)
  );
}

function filePath(value: unknown): value is string {
  return (
    text(value) &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

interface NormalizedSnapshot {
  readonly files: Map<string, Map<string, DocHeadingAnchor[]> | undefined>;
  readonly links: Map<string, DocRetargetingLink>;
}

function normalizeSnapshot(snapshot: DocRetargetingSnapshot): NormalizedSnapshot {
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
    snapshot.links.length > LIMIT
  )
    invalid();

  const files = new Map<string, Map<string, DocHeadingAnchor[]> | undefined>();
  const seenHeadingIds = new Set<string>();
  let anchorCount = 0;

  for (const file of snapshot.files) {
    if (!file || typeof file !== 'object' || !filePath(file.path) || files.has(file.path))
      invalid();
    let byAnchorId: Map<string, DocHeadingAnchor[]> | undefined;
    if (file.anchors !== undefined) {
      if (!Array.isArray(file.anchors)) invalid();
      anchorCount += file.anchors.length;
      if (anchorCount > LIMIT) invalid();
      byAnchorId = new Map<string, DocHeadingAnchor[]>();
      for (const anchor of file.anchors) {
        if (
          !anchor ||
          typeof anchor !== 'object' ||
          !validId(anchor.headingId) ||
          seenHeadingIds.has(anchor.headingId) ||
          !text(anchor.anchorId) ||
          anchor.anchorId.length === 0 ||
          !Number.isSafeInteger(anchor.line) ||
          anchor.line < 1
        )
          invalid();
        seenHeadingIds.add(anchor.headingId);
        const list = byAnchorId.get(anchor.anchorId) ?? [];
        list.push(anchor);
        byAnchorId.set(anchor.anchorId, list);
      }
    }
    files.set(file.path, byAnchorId);
  }

  const links = new Map<string, DocRetargetingLink>();
  for (const link of snapshot.links) {
    if (
      !link ||
      typeof link !== 'object' ||
      !validId(link.occurrenceId) ||
      links.has(link.occurrenceId) ||
      !filePath(link.sourcePath) ||
      !files.has(link.sourcePath) ||
      !Number.isSafeInteger(link.line) ||
      link.line < 1 ||
      !text(link.destination)
    )
      invalid();
    links.set(link.occurrenceId, link);
  }

  return { files, links };
}

/** Reuses internal-doc-links path and fragment conventions without network or I/O. */
function resolveTarget(
  sourcePath: string,
  destination: string,
): { targetPath: string; fragment: string } | undefined {
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination)) return undefined;
  const hash = destination.indexOf('#');
  const beforeHash = hash < 0 ? destination : destination.slice(0, hash);
  const query = beforeHash.indexOf('?');
  const rawPath = query < 0 ? beforeHash : beforeHash.slice(0, query);
  const rawFragment = hash < 0 ? '' : destination.slice(hash + 1);
  let path: string;
  let fragment: string;
  try {
    path = decodeURIComponent(rawPath);
    fragment = decodeURIComponent(rawFragment);
  } catch {
    return undefined;
  }
  if (!text(path) || !text(fragment) || !fragment || path.startsWith('/') || path.includes('\\'))
    return undefined;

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
      } else if (part !== '' && part !== '.') parts.push(part);
    }
    if (!parts.length) return undefined;
  }
  const targetPath = parts.join('/');
  if (targetPath.length > PATH_LIMIT) return undefined;
  return { targetPath, fragment };
}

/**
 * Compares retained links with unchanged destinations across two caller-supplied
 * revisions. Missing files, missing anchors, and invalid destinations are left
 * to existing checks. No heading text or destination string is emitted.
 */
export function detectDocAnchorRetargeting(input: {
  readonly base: DocRetargetingSnapshot;
  readonly head: DocRetargetingSnapshot;
}): {
  readonly validatorVersion: typeof DOC_ANCHOR_RETARGETING_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly DocAnchorRetargetingDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  const base = normalizeSnapshot(input.base);
  const head = normalizeSnapshot(input.head);

  const diagnostics: DocAnchorRetargetingDiagnostic[] = [];
  for (const [occurrenceId, headLink] of head.links) {
    const baseLink = base.links.get(occurrenceId);
    if (!baseLink || baseLink.destination !== headLink.destination) continue;

    const baseTarget = resolveTarget(baseLink.sourcePath, baseLink.destination);
    const headTarget = resolveTarget(headLink.sourcePath, headLink.destination);
    if (!baseTarget || !headTarget || baseTarget.targetPath !== headTarget.targetPath) continue;

    const targetPath = headTarget.targetPath;
    if (!base.files.has(targetPath) || !head.files.has(targetPath)) continue;

    const baseAnchors = base.files.get(targetPath);
    const headAnchors = head.files.get(targetPath);
    const baseMatches = baseAnchors?.get(baseTarget.fragment);
    const headMatches = headAnchors?.get(headTarget.fragment);

    if ((baseAnchors !== undefined && !baseMatches) || (headAnchors !== undefined && !headMatches))
      continue;

    if (baseAnchors === undefined || headAnchors === undefined) {
      diagnostics.push({
        status: 'inconclusive',
        reason: 'unknown-anchors',
        occurrenceId,
        sourcePath: headLink.sourcePath,
        line: headLink.line,
        targetPath,
      });
      continue;
    }

    if (!baseMatches || !headMatches || baseMatches.length !== 1 || headMatches.length !== 1) {
      diagnostics.push({
        status: 'inconclusive',
        reason: 'ambiguous-anchor',
        occurrenceId,
        sourcePath: headLink.sourcePath,
        line: headLink.line,
        targetPath,
      });
      continue;
    }

    const previous = baseMatches[0];
    const current = headMatches[0];
    if (!previous || !current || previous.headingId === current.headingId) continue;

    diagnostics.push({
      status: 'retargeted',
      occurrenceId,
      sourcePath: headLink.sourcePath,
      line: headLink.line,
      targetPath,
      previousHeading: {
        headingId: previous.headingId,
        path: targetPath,
        line: previous.line,
      },
      currentHeading: {
        headingId: current.headingId,
        path: targetPath,
        line: current.line,
      },
    });
  }

  diagnostics.sort((left, right) => compareText(left.occurrenceId, right.occurrenceId));
  return {
    validatorVersion: DOC_ANCHOR_RETARGETING_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
