import { validateInternalDocLinks, type DocFile, type DocLink } from './internal-doc-links.js';

export const DOC_NAVIGATION_ORPHANS_VERSION = '1.0.0';
const FILE_LIMIT = 1000;
const LINK_LIMIT = 1000;
const SCOPE_LIMIT = 128;
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export interface DocNavigationSnapshot {
  readonly complete: boolean;
  /** Stable caller-defined identity for the selected navigation root set. */
  readonly rootScope: string;
  readonly roots: readonly string[];
  readonly files: readonly DocFile[];
  readonly links: readonly DocLink[];
}
export type DocNavigationDiagnostic =
  | { readonly code: 'new-orphan'; readonly path: string; readonly formerPath: readonly string[] }
  | {
      readonly code: 'missing-file' | 'missing-anchor' | 'unknown-anchors' | 'invalid-destination';
      readonly sourcePath: string;
      readonly line: number;
    };
export interface DocNavigationOrphansInput {
  readonly before: DocNavigationSnapshot;
  readonly after: DocNavigationSnapshot;
}

function resolve(sourcePath: string, destination: string): string | undefined {
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination)) return undefined;
  const hash = destination.indexOf('#');
  const beforeHash = hash < 0 ? destination : destination.slice(0, hash);
  const query = beforeHash.indexOf('?');
  let path: string;
  try {
    path = decodeURIComponent(query < 0 ? beforeHash : beforeHash.slice(0, query));
  } catch {
    return undefined;
  }
  if (!path || path.startsWith('/') || path.includes('\\'))
    return path === '' ? sourcePath : undefined;
  const parts = sourcePath.split('/');
  parts.pop();
  for (const part of path.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

function validateSnapshot(snapshot: DocNavigationSnapshot) {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    typeof snapshot.complete !== 'boolean' ||
    typeof snapshot.rootScope !== 'string' ||
    snapshot.rootScope.length < 1 ||
    snapshot.rootScope.length > SCOPE_LIMIT ||
    [...snapshot.rootScope].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    }) ||
    !Array.isArray(snapshot.roots) ||
    snapshot.roots.length > FILE_LIMIT ||
    !Array.isArray(snapshot.files) ||
    !Array.isArray(snapshot.links) ||
    snapshot.links.length > LINK_LIMIT
  )
    throw new Error('invalid normalized navigation input');
  // Reuse the established file, link and destination checks, including aggregate limits.
  validateInternalDocLinks({ files: snapshot.files, links: snapshot.links });
  const files = new Set(snapshot.files.map(({ path }) => path));
  const roots = new Set<string>();
  for (const root of snapshot.roots) {
    if (typeof root !== 'string' || root.length === 0 || root.length > 512 || roots.has(root))
      throw new Error('invalid navigation root');
    roots.add(root);
  }
  return { files, roots, rootsPresent: [...roots].every((root) => files.has(root)) };
}

function reachability(snapshot: DocNavigationSnapshot) {
  const filePaths = new Set(snapshot.files.map(({ path }) => path));
  const adjacency = new Map<string, Set<string>>();
  const validation = validateInternalDocLinks({ files: snapshot.files, links: snapshot.links });
  const invalidLinks = new Set(
    validation.diagnostics
      .filter(({ code }) => code !== 'unknown-anchors')
      .map(({ linkIndex }) => linkIndex),
  );
  for (const [linkIndex, link] of snapshot.links.entries()) {
    const target = resolve(link.sourcePath, link.destination);
    if (target && filePaths.has(target) && !invalidLinks.has(linkIndex)) {
      const children = adjacency.get(link.sourcePath) ?? new Set<string>();
      children.add(target);
      adjacency.set(link.sourcePath, children);
    }
  }
  const paths = new Map<string, readonly string[]>();
  const queue: string[] = [];
  for (const root of [...snapshot.roots].sort(compareText)) {
    if (!paths.has(root)) {
      paths.set(root, [root]);
      queue.push(root);
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i]!;
    for (const child of [...(adjacency.get(current) ?? [])].sort(compareText)) {
      if (!paths.has(child)) {
        paths.set(child, [...paths.get(current)!, child]);
        queue.push(child);
      }
    }
  }
  return paths;
}

/** Compares bounded caller-normalized navigation graphs; it does not read files or crawl sites. */
export function compareDocNavigationOrphans(input: DocNavigationOrphansInput): {
  readonly validatorVersion: typeof DOC_NAVIGATION_ORPHANS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly DocNavigationDiagnostic[];
} {
  if (!input || typeof input !== 'object') throw new Error('invalid normalized navigation input');
  const beforeCheck = validateSnapshot(input.before);
  const afterCheck = validateSnapshot(input.after);
  const inconclusive = () => ({
    validatorVersion: DOC_NAVIGATION_ORPHANS_VERSION as typeof DOC_NAVIGATION_ORPHANS_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'static_tool' as const,
    diagnostics: [] as readonly DocNavigationDiagnostic[],
  });
  if (
    !input.before.complete ||
    !input.after.complete ||
    input.before.rootScope !== input.after.rootScope ||
    input.before.roots.length === 0 ||
    input.after.roots.length === 0 ||
    !beforeCheck.rootsPresent ||
    !afterCheck.rootsPresent ||
    [...beforeCheck.roots].some((root) => !afterCheck.roots.has(root)) ||
    [...afterCheck.roots].some((root) => !beforeCheck.roots.has(root))
  )
    return inconclusive();

  const beforePaths = reachability(input.before);
  const afterPaths = reachability(input.after);
  const afterFiles = new Set(input.after.files.map(({ path }) => path));
  const diagnostics: DocNavigationDiagnostic[] = [];
  for (const path of [...afterFiles].sort(compareText)) {
    const formerPath = beforePaths.get(path);
    if (formerPath && !afterPaths.has(path)) {
      diagnostics.push({ code: 'new-orphan', path, formerPath });
    }
  }
  const validation = validateInternalDocLinks({
    files: input.after.files,
    links: input.after.links,
  });
  for (const { code, linkIndex } of validation.diagnostics) {
    const link = input.after.links[linkIndex]!;
    diagnostics.push({ code, sourcePath: link.sourcePath, line: link.line });
  }
  return {
    validatorVersion: DOC_NAVIGATION_ORPHANS_VERSION,
    status: 'complete',
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
