/** Detects retained relative links that now resolve to a different document. */
export const DOC_RELATIVE_LINK_RETARGETING_VERSION = '1.0.0';
const LIMIT = 1000;
const ID_LIMIT = 256;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;

export interface DocRelativeRetargetingFile {
  readonly documentId: string;
  readonly path: string;
}

export interface DocRelativeRetargetingLink {
  readonly linkId: string;
  readonly sourceDocumentId: string;
  readonly sourcePath: string;
  readonly line: number;
  readonly destination: string;
}

export interface DocRelativeRetargetingSnapshot {
  readonly files: readonly DocRelativeRetargetingFile[];
  readonly links: readonly DocRelativeRetargetingLink[];
}

export type DocRelativeLinkRetargetingDiagnostic =
  | {
      readonly status: 'retargeted';
      readonly reason: 'different-document' | 'target-moved';
      readonly linkId: string;
      readonly sourcePath: string;
      readonly line: number;
      readonly destinationPath: string;
      readonly previousDocumentId: string;
      readonly currentDocumentId: string;
    }
  | {
      readonly status: 'inconclusive';
      readonly reason: 'unknown-document-mapping';
      readonly linkId: string;
      readonly sourcePath: string;
      readonly line: number;
      readonly destinationPath: string;
    };

function hasControl(value: string): boolean {
  return [...value].some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= TEXT_LIMIT && !hasControl(value);
}

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= ID_LIMIT &&
    !hasControl(value)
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

interface NormalizedSnapshot {
  readonly filesById: Map<string, string>;
  readonly idsByPath: Map<string, string>;
  readonly links: Map<string, DocRelativeRetargetingLink>;
}

function normalizeSnapshot(snapshot: DocRelativeRetargetingSnapshot): NormalizedSnapshot {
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

  const filesById = new Map<string, string>();
  const idsByPath = new Map<string, string>();
  for (const file of snapshot.files) {
    if (
      !file ||
      typeof file !== 'object' ||
      Array.isArray(file) ||
      !validId(file.documentId) ||
      filesById.has(file.documentId) ||
      !validPath(file.path) ||
      idsByPath.has(file.path)
    )
      invalid();
    filesById.set(file.documentId, file.path);
    idsByPath.set(file.path, file.documentId);
  }

  const links = new Map<string, DocRelativeRetargetingLink>();
  for (const link of snapshot.links) {
    if (
      !link ||
      typeof link !== 'object' ||
      Array.isArray(link) ||
      !validId(link.linkId) ||
      links.has(link.linkId) ||
      !validId(link.sourceDocumentId) ||
      filesById.get(link.sourceDocumentId) !== link.sourcePath ||
      !validPath(link.sourcePath) ||
      !Number.isSafeInteger(link.line) ||
      link.line < 1 ||
      !validText(link.destination)
    )
      invalid();
    links.set(link.linkId, link);
  }
  return { filesById, idsByPath, links };
}

/** Resolves file paths using internal-doc-links conventions; fragments are ignored. */
function resolveTarget(sourcePath: string, destination: string): string | undefined {
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination)) return undefined;
  const hash = destination.indexOf('#');
  const beforeHash = hash < 0 ? destination : destination.slice(0, hash);
  const query = beforeHash.indexOf('?');
  const rawPath = query < 0 ? beforeHash : beforeHash.slice(0, query);
  let path: string;
  try {
    path = decodeURIComponent(rawPath);
  } catch {
    return undefined;
  }
  if (!validText(path) || path.startsWith('/') || path.includes('\\')) return undefined;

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
  return targetPath.length <= PATH_LIMIT ? targetPath : undefined;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Compare stable link and document identities across two complete file snapshots. */
export function detectDocRelativeLinkRetargeting(input: {
  readonly base: DocRelativeRetargetingSnapshot;
  readonly head: DocRelativeRetargetingSnapshot;
}): {
  readonly validatorVersion: typeof DOC_RELATIVE_LINK_RETARGETING_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly DocRelativeLinkRetargetingDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  const base = normalizeSnapshot(input.base);
  const head = normalizeSnapshot(input.head);
  const diagnostics: DocRelativeLinkRetargetingDiagnostic[] = [];

  for (const [linkId, headLink] of head.links) {
    const baseLink = base.links.get(linkId);
    if (!baseLink || baseLink.destination !== headLink.destination) continue;
    const baseSourcePath = base.filesById.get(baseLink.sourceDocumentId);
    const headSourcePath = head.filesById.get(headLink.sourceDocumentId);
    if (
      !baseSourcePath ||
      !headSourcePath ||
      baseLink.sourceDocumentId !== headLink.sourceDocumentId
    )
      continue;
    const baseTargetPath = resolveTarget(baseSourcePath, baseLink.destination);
    const headTargetPath = resolveTarget(headSourcePath, headLink.destination);
    if (!baseTargetPath || !headTargetPath) continue;
    const previousDocumentId = base.idsByPath.get(baseTargetPath);
    const currentDocumentId = head.idsByPath.get(headTargetPath);
    if (!previousDocumentId || !currentDocumentId || previousDocumentId === currentDocumentId) continue;

    const location = {
      linkId,
      sourcePath: headLink.sourcePath,
      line: headLink.line,
      destinationPath: headTargetPath,
    };
    const previousPathNow = head.filesById.get(previousDocumentId);
    if (!previousPathNow) {
      diagnostics.push({ status: 'inconclusive', reason: 'unknown-document-mapping', ...location });
      continue;
    }
    diagnostics.push({
      status: 'retargeted',
      reason: previousPathNow === baseTargetPath ? 'different-document' : 'target-moved',
      ...location,
      previousDocumentId,
      currentDocumentId,
    });
  }
  diagnostics.sort((left, right) => compareText(left.linkId, right.linkId));
  return {
    validatorVersion: DOC_RELATIVE_LINK_RETARGETING_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
