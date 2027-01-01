import {
  validateInternalDocLinks,
  type DocFile,
  type DocLinkDiagnosticCode,
} from './internal-doc-links.js';

/** Checks internal links that target caller-published Markdown directory routes. */
export const MARKDOWN_DIRECTORY_INDEX_LINKS_VERSION = '1.0.0';
const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;

export interface MarkdownDirectoryRoute {
  /** Repository-relative published directory route, with or without final slash. */
  readonly route: string;
  /** Tracked Markdown file served by this route. */
  readonly indexPath: string;
  /** Renderer anchor inventory for the index; omitted means unavailable. */
  readonly anchors?: readonly string[];
}
export interface MarkdownDirectoryLink {
  readonly occurrenceId: string;
  readonly sourcePath: string;
  readonly line: number;
  readonly destination: string;
}
export interface MarkdownDirectoryIndexSnapshot {
  readonly files: readonly DocFile[];
  readonly routes: readonly MarkdownDirectoryRoute[];
  readonly links: readonly MarkdownDirectoryLink[];
}
export type MarkdownDirectoryIndexDiagnosticCode =
  DocLinkDiagnosticCode | 'missing-directory-route';
export interface MarkdownDirectoryIndexDiagnostic {
  readonly code: MarkdownDirectoryIndexDiagnosticCode;
  readonly occurrenceId: string;
  readonly sourcePath: string;
  readonly line: number;
  readonly targetPath?: string;
}

function text(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= TEXT_LIMIT &&
    ![...value].some((c) => {
      const n = c.charCodeAt(0);
      return n < 32 || n === 127;
    })
  );
}
function path(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

interface Normalized {
  readonly files: DocFile[];
  readonly routes: Map<string, MarkdownDirectoryRoute>;
  readonly links: Map<string, MarkdownDirectoryLink>;
}
function normalize(snapshot: MarkdownDirectoryIndexSnapshot): Normalized {
  const invalid = (): never => {
    throw new Error('invalid normalized input');
  };
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    !Array.isArray(snapshot.files) ||
    !Array.isArray(snapshot.routes) ||
    !Array.isArray(snapshot.links) ||
    snapshot.files.length > LIMIT ||
    snapshot.routes.length > LIMIT ||
    snapshot.links.length > LIMIT
  )
    invalid();
  const files = new Map<string, DocFile>();
  let anchorCount = 0;
  for (const file of snapshot.files) {
    if (!file || typeof file !== 'object' || !path(file.path) || files.has(file.path)) invalid();
    if (file.anchors !== undefined) {
      if (!Array.isArray(file.anchors)) invalid();
      anchorCount += file.anchors.length;
      if (anchorCount > LIMIT || file.anchors.some((a) => !text(a) || a.length === 0)) invalid();
    }
    files.set(file.path, file);
  }
  const routes = new Map<string, MarkdownDirectoryRoute>();
  for (const route of snapshot.routes) {
    if (!route || typeof route !== 'object' || typeof route.route !== 'string') invalid();
    const key = route.route.endsWith('/') ? route.route.slice(0, -1) : route.route;
    if (!path(key) || !path(route.indexPath) || routes.has(key) || !files.has(route.indexPath))
      invalid();
    if (route.anchors !== undefined) {
      if (!Array.isArray(route.anchors)) invalid();
      anchorCount += route.anchors.length;
      if (anchorCount > LIMIT || route.anchors.some((a) => !text(a) || a.length === 0)) invalid();
    }
    routes.set(key, route);
  }
  const links = new Map<string, MarkdownDirectoryLink>();
  for (const link of snapshot.links) {
    if (
      !link ||
      typeof link !== 'object' ||
      !text(link.occurrenceId) ||
      !link.occurrenceId ||
      links.has(link.occurrenceId) ||
      !path(link.sourcePath) ||
      !files.has(link.sourcePath) ||
      !Number.isSafeInteger(link.line) ||
      link.line < 1 ||
      !text(link.destination) ||
      !link.destination
    )
      invalid();
    links.set(link.occurrenceId, link);
  }
  return { files: [...files.values()], routes, links };
}

/** Resolve relative destinations lexically, retaining query and fragment for the core checker. */
function routeTarget(
  sourcePath: string,
  destination: string,
): { path: string; suffix: string } | undefined {
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination)) return undefined;
  const hash = destination.indexOf('#');
  const beforeHash = hash < 0 ? destination : destination.slice(0, hash);
  const query = beforeHash.indexOf('?');
  const rawPath = query < 0 ? beforeHash : beforeHash.slice(0, query);
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return undefined;
  }
  if (!text(decoded) || decoded.startsWith('/') || decoded.includes('\\')) return undefined;
  const parts = sourcePath.split('/');
  if (decoded) {
    parts.pop();
    for (const part of decoded.split('/')) {
      if (part === '..') {
        if (!parts.length) return undefined;
        parts.pop();
      } else if (part && part !== '.') parts.push(part);
    }
  }
  const result = parts.join('/');
  if (!result || result.length > PATH_LIMIT) return undefined;
  const suffix =
    (query < 0 ? '' : beforeHash.slice(query)) + (hash < 0 ? '' : destination.slice(hash));
  return { path: result, suffix };
}

function evaluate(snapshot: Normalized): Map<string, MarkdownDirectoryIndexDiagnostic> {
  const byId = new Map<string, MarkdownDirectoryIndexDiagnostic>();
  const transformed: { sourcePath: string; line: number; destination: string }[] = [];
  const origins: MarkdownDirectoryLink[] = [];
  for (const link of snapshot.links.values()) {
    const target = routeTarget(link.sourcePath, link.destination);
    if (!target) continue;
    const route = snapshot.routes.get(target.path);
    if (!route) {
      const pathPart = link.destination.split(/[?#]/, 1)[0] ?? '';
      if (pathPart.endsWith('/')) {
        byId.set(link.occurrenceId, {
          code: 'missing-directory-route',
          occurrenceId: link.occurrenceId,
          sourcePath: link.sourcePath,
          line: link.line,
        });
      }
      continue;
    }
    transformed.push({
      sourcePath: link.sourcePath,
      line: link.line,
      destination: `${relativeIndex(link.sourcePath, route.indexPath)}${target.suffix}`,
    });
    origins.push(link);
  }
  const files = [...snapshot.files];
  for (const route of snapshot.routes.values()) {
    const index = files.find((file) => file.path === route.indexPath)!;
    if (route.anchors !== undefined) {
      const idx = files.indexOf(index);
      files[idx] = { ...index, anchors: route.anchors };
    }
  }
  const checked = validateInternalDocLinks({ files, links: transformed });
  for (const diagnostic of checked.diagnostics) {
    const origin = origins[diagnostic.linkIndex]!;
    byId.set(origin.occurrenceId, {
      code: diagnostic.code,
      occurrenceId: origin.occurrenceId,
      sourcePath: origin.sourcePath,
      line: origin.line,
    });
  }
  return byId;
}
function relativeIndex(source: string, index: string): string {
  const from = source.split('/');
  from.pop();
  const to = index.split('/');
  while (from.length && to.length && from[0] === to[0]) {
    from.shift();
    to.shift();
  }
  return `${'../'.repeat(from.length)}${to.join('/')}`;
}

/** Checks current directory links and reports retained links newly broken since base. */
export function validateMarkdownDirectoryIndexLinks(input: {
  readonly base: MarkdownDirectoryIndexSnapshot;
  readonly head: MarkdownDirectoryIndexSnapshot;
}): {
  readonly validatorVersion: typeof MARKDOWN_DIRECTORY_INDEX_LINKS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly MarkdownDirectoryIndexDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  const base = normalize(input.base);
  const head = normalize(input.head);
  const previous = evaluate(base);
  const current = evaluate(head);
  for (const [id, link] of head.links) {
    if (!base.links.has(id) || previous.has(id)) continue;
    const oldLink = base.links.get(id)!;
    const oldTarget = routeTarget(oldLink.sourcePath, oldLink.destination);
    const newTarget = routeTarget(link.sourcePath, link.destination);
    if (!oldTarget || !base.routes.has(oldTarget.path)) continue;
    if (!newTarget || !head.routes.has(newTarget.path)) {
      current.set(id, {
        code: 'missing-directory-route',
        occurrenceId: id,
        sourcePath: link.sourcePath,
        line: link.line,
      });
      continue;
    }
    // A diagnostic present only in head is the regression; retain its specific cause.
  }
  return {
    validatorVersion: MARKDOWN_DIRECTORY_INDEX_LINKS_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics: [...current.values()].sort((a, b) => compare(a.occurrenceId, b.occurrenceId)),
  };
}
