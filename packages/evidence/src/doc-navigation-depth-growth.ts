/** Compares complete caller-normalized documentation navigation graphs offline. */
export const DOC_NAVIGATION_DEPTH_GROWTH_VERSION = '1.0.0';
const PAGE_LIMIT = 1000;
const LINK_LIMIT = 10_000;
const ENTRY_LIMIT = 1000;
const WITNESS_NODE_LIMIT = 20_000;
const ID_LIMIT = 256;
const PATH_LIMIT = 512;

export interface DocNavigationPage {
  /** Stable identity across revisions; paths may change while this ID remains stable. */
  readonly id: string;
  readonly path: string;
}

export interface DocNavigationLink {
  readonly source: string;
  readonly target: string;
}

export interface DocNavigationSnapshot {
  /** Complete inventory of pages in this revision, including disconnected pages. */
  readonly pages: readonly DocNavigationPage[];
  /** Explicit designated entry page IDs for this revision. */
  readonly entries: readonly string[];
  /** Complete normalized internal link graph, with endpoints by stable page ID. */
  readonly links: readonly DocNavigationLink[];
}

export interface DocNavigationDepthGrowthDiagnostic {
  readonly entryId: string;
  readonly pageId: string;
  readonly beforeDepth: number;
  readonly afterDepth: number;
  readonly beforePath: readonly string[];
  readonly afterPath: readonly string[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= ID_LIMIT &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function validPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    }) &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

interface NormalizedGraph {
  readonly entries: string[];
  readonly adjacency: Map<string, string[]>;
}

function normalize(snapshot: DocNavigationSnapshot): NormalizedGraph {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    !Array.isArray(snapshot.pages) ||
    !Array.isArray(snapshot.entries) ||
    !Array.isArray(snapshot.links) ||
    snapshot.pages.length > PAGE_LIMIT ||
    snapshot.entries.length > ENTRY_LIMIT ||
    snapshot.links.length > LINK_LIMIT
  )
    return invalid();

  const pages = new Map<string, DocNavigationPage>();
  const paths = new Set<string>();
  for (const page of snapshot.pages) {
    if (
      !page ||
      typeof page !== 'object' ||
      Array.isArray(page) ||
      !validId(page.id) ||
      !validPath(page.path) ||
      pages.has(page.id) ||
      paths.has(page.path)
    )
      return invalid();
    pages.set(page.id, page);
    paths.add(page.path);
  }

  const entries = new Set<string>();
  for (const entry of snapshot.entries) {
    if (!validId(entry) || !pages.has(entry) || entries.has(entry)) return invalid();
    entries.add(entry);
  }
  if (entries.size === 0) return invalid();

  const adjacency = new Map([...pages.keys()].map((id) => [id, [] as string[]]));
  const edges = new Set<string>();
  for (const link of snapshot.links) {
    if (
      !link ||
      typeof link !== 'object' ||
      Array.isArray(link) ||
      !validId(link.source) ||
      !validId(link.target) ||
      !pages.has(link.source) ||
      !pages.has(link.target)
    )
      return invalid();
    const key = `${link.source}\0${link.target}`;
    if (edges.has(key)) return invalid();
    edges.add(key);
    adjacency.get(link.source)!.push(link.target);
  }

  for (const targets of adjacency.values()) targets.sort(compareText);
  return {
    entries: [...entries].sort(compareText),
    adjacency: new Map([...adjacency].sort(([left], [right]) => compareText(left, right))),
  };
}

interface SearchResult {
  readonly distances: Map<string, number>;
  readonly parents: Map<string, string>;
}

function search(graph: NormalizedGraph, entry: string): SearchResult {
  const distances = new Map<string, number>([[entry, 0]]);
  const parents = new Map<string, string>();
  const queue = [entry];
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index]!;
    for (const next of graph.adjacency.get(current)!) {
      if (distances.has(next)) continue;
      distances.set(next, distances.get(current)! + 1);
      parents.set(next, current);
      queue.push(next);
    }
  }
  return { distances, parents };
}

function witnessPath(parents: Map<string, string>, entry: string, page: string): string[] {
  const path = [page];
  let current = page;
  while (current !== entry) {
    const parent = parents.get(current);
    if (parent === undefined) return invalid();
    path.push(parent);
    current = parent;
  }
  path.reverse();
  return path;
}

/** Reports deterministic shortest-path increases for pages reachable in both revisions. */
export function compareDocNavigationDepthGrowth(input: {
  readonly base: DocNavigationSnapshot;
  readonly head: DocNavigationSnapshot;
}): {
  readonly validatorVersion: typeof DOC_NAVIGATION_DEPTH_GROWTH_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly DocNavigationDepthGrowthDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const base = normalize(input.base);
  const head = normalize(input.head);
  const diagnostics: DocNavigationDepthGrowthDiagnostic[] = [];
  let witnessNodes = 0;

  for (const entryId of head.entries) {
    if (!base.entries.includes(entryId)) continue;
    const before = search(base, entryId);
    const after = search(head, entryId);
    for (const [pageId, afterDepth] of after.distances) {
      const beforeDepth = before.distances.get(pageId);
      if (beforeDepth === undefined || beforeDepth >= afterDepth) continue;
      const witnessNodesForPage = beforeDepth + afterDepth + 2;
      witnessNodes += witnessNodesForPage;
      if (witnessNodes > WITNESS_NODE_LIMIT) return invalid();
      const beforePath = witnessPath(before.parents, entryId, pageId);
      const afterPath = witnessPath(after.parents, entryId, pageId);
      diagnostics.push({
        entryId,
        pageId,
        beforeDepth,
        afterDepth,
        beforePath,
        afterPath,
      });
    }
  }

  diagnostics.sort(
    (left, right) =>
      compareText(left.entryId, right.entryId) || compareText(left.pageId, right.pageId),
  );
  return {
    validatorVersion: DOC_NAVIGATION_DEPTH_GROWTH_VERSION,
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
