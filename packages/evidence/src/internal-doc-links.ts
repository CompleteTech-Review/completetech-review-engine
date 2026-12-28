/** Pure checks over caller-extracted links and a complete repository inventory. */
export const INTERNAL_DOC_LINKS_VERSION = '1.0.0';
const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;

export interface DocFile {
  readonly path: string;
  /** Exact renderer-generated anchor IDs; omitted means unavailable, not empty. */
  readonly anchors?: readonly string[];
}
export interface DocLink {
  readonly sourcePath: string;
  readonly line: number;
  readonly destination: string;
}
export type DocLinkDiagnosticCode =
  'missing-file' | 'missing-anchor' | 'unknown-anchors' | 'invalid-destination';

function text(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= TEXT_LIMIT &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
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

/** Provenance and authorization must be established separately by the caller. */
export function validateInternalDocLinks(input: {
  readonly files: readonly DocFile[];
  readonly links: readonly DocLink[];
}): {
  readonly validatorVersion: typeof INTERNAL_DOC_LINKS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly {
    readonly code: DocLinkDiagnosticCode;
    readonly linkIndex: number;
  }[];
} {
  const invalid = () => {
    throw new Error('invalid normalized input');
  };
  if (
    !input ||
    !Array.isArray(input.files) ||
    !Array.isArray(input.links) ||
    input.files.length > LIMIT ||
    input.links.length > LIMIT
  )
    invalid();
  const files = new Map<string, Set<string> | undefined>();
  let anchorCount = 0;
  for (const file of input.files) {
    if (!file || typeof file !== 'object' || !filePath(file.path) || files.has(file.path))
      invalid();
    let anchors: Set<string> | undefined;
    if (file.anchors !== undefined) {
      if (!Array.isArray(file.anchors)) invalid();
      anchorCount += file.anchors.length;
      if (anchorCount > LIMIT) invalid();
      anchors = new Set<string>();
      for (const anchor of file.anchors) {
        if (!text(anchor) || anchor.length === 0) invalid();
        anchors.add(anchor);
      }
    }
    files.set(file.path, anchors);
  }
  for (const link of input.links) {
    if (
      !link ||
      typeof link !== 'object' ||
      !filePath(link.sourcePath) ||
      !files.has(link.sourcePath) ||
      !Number.isSafeInteger(link.line) ||
      link.line < 1 ||
      !text(link.destination)
    )
      invalid();
  }
  const diagnostics: { code: DocLinkDiagnosticCode; linkIndex: number }[] = [];
  for (const [linkIndex, link] of input.links.entries()) {
    const destination = link.destination;
    if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination)) continue;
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
      diagnostics.push({ code: 'invalid-destination', linkIndex });
      continue;
    }
    if (!text(path) || !text(fragment) || path.startsWith('/') || path.includes('\\')) {
      diagnostics.push({ code: 'invalid-destination', linkIndex });
      continue;
    }
    const parts = link.sourcePath.split('/');
    if (path) {
      const pathParts = path.split('/');
      const lastPart = pathParts[pathParts.length - 1];
      if (lastPart === '' || lastPart === '.' || lastPart === '..') {
        diagnostics.push({ code: 'invalid-destination', linkIndex });
        continue;
      }
      parts.pop();
      let escaped = false;
      for (const part of pathParts) {
        if (part === '..') {
          if (!parts.length) {
            escaped = true;
            break;
          }
          parts.pop();
        } else if (part !== '' && part !== '.') parts.push(part);
      }
      if (escaped || !parts.length) {
        diagnostics.push({ code: 'invalid-destination', linkIndex });
        continue;
      }
    }
    const target = parts.join('/');
    if (target.length > PATH_LIMIT) {
      diagnostics.push({ code: 'invalid-destination', linkIndex });
      continue;
    }
    if (!files.has(target)) diagnostics.push({ code: 'missing-file', linkIndex });
    else if (fragment) {
      const anchors = files.get(target);
      if (!anchors) diagnostics.push({ code: 'unknown-anchors', linkIndex });
      else if (!anchors.has(fragment)) diagnostics.push({ code: 'missing-anchor', linkIndex });
    }
  }
  return {
    validatorVersion: INTERNAL_DOC_LINKS_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
