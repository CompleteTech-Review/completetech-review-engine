/** Compares complete caller-resolved internal navigation inventories offline. */
export const DOC_NAVIGATION_RETURN_PATHS_VERSION = '1.0.0';
const LIMIT = 1000;
const PATH_LIMIT = 512;
const TEXT_LIMIT = 256;

export interface DocNavigationPage {
  readonly path: string;
  readonly sectionId: string;
}
export interface DocNavigationLink {
  readonly sourcePath: string;
  readonly targetPath: string;
}
export interface DocNavigationSnapshot {
  readonly complete: boolean;
  readonly guideRoots: readonly { readonly path: string }[];
  readonly pages: readonly DocNavigationPage[];
  readonly links: readonly DocNavigationLink[];
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function safeText(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}
function safePath(value: unknown): value is string {
  return (
    safeText(value, PATH_LIMIT) &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

interface Graph {
  readonly roots: readonly string[];
  readonly pages: readonly DocNavigationPage[];
  readonly forward: Map<string, string[]>;
  readonly reverse: Map<string, string[]>;
}

function normalize(snapshot: DocNavigationSnapshot): Graph {
  const invalid = () => {
    throw new Error('invalid normalized input');
  };
  if (
    !record(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.guideRoots) ||
    !Array.isArray(snapshot.pages) ||
    !Array.isArray(snapshot.links) ||
    snapshot.guideRoots.length > LIMIT ||
    snapshot.pages.length > LIMIT ||
    snapshot.links.length > LIMIT
  )
    invalid();

  const pages = new Map<string, DocNavigationPage>();
  for (const page of snapshot.pages) {
    if (
      !record(page) ||
      !safePath(page.path) ||
      !safeText(page.sectionId, TEXT_LIMIT) ||
      pages.has(page.path)
    )
      invalid();
    pages.set(page.path, { path: page.path, sectionId: page.sectionId });
  }
  const roots = new Set<string>();
  for (const root of snapshot.guideRoots) {
    if (!record(root) || !safePath(root.path) || !pages.has(root.path) || roots.has(root.path))
      invalid();
    roots.add(root.path);
  }
  if (roots.size === 0) invalid();

  const forward = new Map<string, string[]>();
  const reverse = new Map<string, string[]>();
  for (const path of pages.keys()) {
    forward.set(path, []);
    reverse.set(path, []);
  }
  const edgeKeys = new Set<string>();
  for (const link of snapshot.links) {
    if (
      !record(link) ||
      !safePath(link.sourcePath) ||
      !safePath(link.targetPath) ||
      !pages.has(link.sourcePath) ||
      !pages.has(link.targetPath)
    )
      invalid();
    const edgeKey = `${link.sourcePath}\0${link.targetPath}`;
    if (edgeKeys.has(edgeKey)) invalid();
    edgeKeys.add(edgeKey);
    // Same-page fragment links do not provide a route to another document.
    if (link.sourcePath === link.targetPath) continue;
    forward.get(link.sourcePath)?.push(link.targetPath);
    reverse.get(link.targetPath)?.push(link.sourcePath);
  }
  for (const edges of forward.values()) edges.sort();
  for (const edges of reverse.values()) edges.sort();
  return { roots: [...roots].sort(), pages: [...pages.values()], forward, reverse };
}

/**
 * Reports section pages that had a route to a declared guide root before,
 * remain reachable from a guide root now, and have lost every return route.
 */
export function compareDocNavigationReturnPaths(input: {
  readonly base: DocNavigationSnapshot;
  readonly head: DocNavigationSnapshot;
}): {
  readonly validatorVersion: typeof DOC_NAVIGATION_RETURN_PATHS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly {
    readonly sectionId: string;
    readonly pages: readonly string[];
    readonly example: { readonly pagePath: string; readonly returnPath: readonly string[] };
  }[];
} {
  if (!record(input)) throw new Error('invalid normalized input');
  const base = normalize(input.base);
  const head = normalize(input.head);
  if (!input.base.complete || !input.head.complete) {
    return {
      validatorVersion: DOC_NAVIGATION_RETURN_PATHS_VERSION,
      evidenceLevel: 'static_tool',
      diagnostics: [],
    };
  }

  // One reverse traversal per revision and bounded guide-root set records a
  // deterministic shortest return path for every page that can reach a root.
  const returnPaths = (graph: Graph): Map<string, string[]> => {
    const paths = new Map<string, string[]>();
    const queue: string[] = [];
    for (const root of graph.roots) {
      paths.set(root, [root]);
      queue.push(root);
    }
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const target = queue[cursor];
      if (target === undefined) continue;
      const targetPath = paths.get(target);
      if (!targetPath) continue;
      for (const source of graph.reverse.get(target) ?? []) {
        if (paths.has(source)) continue;
        paths.set(source, [source, ...targetPath]);
        queue.push(source);
      }
    }
    return paths;
  };
  const reachableFromGuide = (graph: Graph): Set<string> => {
    const reached = new Set(graph.roots);
    const queue = [...graph.roots];
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const source = queue[cursor];
      if (source === undefined) continue;
      for (const target of graph.forward.get(source) ?? []) {
        if (reached.has(target)) continue;
        reached.add(target);
        queue.push(target);
      }
    }
    return reached;
  };

  const priorReturns = returnPaths(base);
  const currentReturns = returnPaths(head);
  const currentForward = reachableFromGuide(head);
  const grouped = new Map<string, string[]>();
  for (const page of head.pages) {
    if (
      !priorReturns.has(page.path) ||
      currentReturns.has(page.path) ||
      !currentForward.has(page.path) ||
      head.roots.includes(page.path)
    )
      continue;
    const pages = grouped.get(page.sectionId) ?? [];
    pages.push(page.path);
    grouped.set(page.sectionId, pages);
  }
  const diagnostics = [...grouped.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([sectionId, pagePaths]) => {
      pagePaths.sort();
      const pagePath = pagePaths[0];
      if (pagePath === undefined) throw new Error('invalid normalized input');
      return {
        sectionId,
        pages: pagePaths,
        example: { pagePath, returnPath: priorReturns.get(pagePath) ?? [pagePath] },
      };
    });
  return {
    validatorVersion: DOC_NAVIGATION_RETURN_PATHS_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
