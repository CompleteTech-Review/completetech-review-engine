import type { InventorySnapshot, InventoryObject } from './plan-object-diff.js';

export type RepositoryInventoryPage<T> = Readonly<{
  repository: string;
  nodes: readonly T[];
  hasNextPage: boolean;
  endCursor: string | null;
}>;

export type RepositoryInventorySource = Readonly<{
  readLabels(
    repository: string,
    after: string | null,
    signal?: AbortSignal,
  ): Promise<RepositoryInventoryPage<InventoryObject>>;
  readIssues(
    repository: string,
    after: string | null,
    signal?: AbortSignal,
  ): Promise<RepositoryInventoryPage<InventoryObject>>;
  readMilestones(
    repository: string,
    after: string | null,
    signal?: AbortSignal,
  ): Promise<RepositoryInventoryPage<InventoryObject>>;
  readIssueTypes(
    repository: string,
    after: string | null,
    signal?: AbortSignal,
  ): Promise<RepositoryInventoryPage<Readonly<{ id: string; name: string }>>>;
}>;

export type RepositoryInventoryReadOptions = Readonly<{
  maxPages?: number;
  signal?: AbortSignal;
}>;

export type RepositoryInventorySnapshot = InventorySnapshot &
  Readonly<{ issueTypes: readonly Readonly<{ id: string; name: string }>[] }>;

const DEFAULT_MAX_PAGES = 100;
const MAX_NODES_PER_STREAM = 500;

const STREAM_KEY_PATTERNS = {
  label: /^label:\s*\S/,
  issue: /^issue:\s*\S/,
  milestone: /^milestone:\s*\S/,
} as const;

type DiffableStream = keyof typeof STREAM_KEY_PATTERNS;

function validIdentity(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

function checkActive(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new Error('Repository inventory read cancelled');
}

function parseObject(object: unknown, stream: DiffableStream): InventoryObject {
  if (!object || typeof object !== 'object') {
    throw new Error('invalid repository inventory object');
  }
  const { key, digest, id } = object as Partial<Record<keyof InventoryObject, unknown>>;
  if (
    typeof key !== 'string' ||
    typeof digest !== 'string' ||
    digest.length === 0 ||
    !validIdentity(id)
  ) {
    throw new Error('invalid repository inventory object');
  }
  if (!STREAM_KEY_PATTERNS[stream].test(key)) {
    throw new Error(`invalid repository inventory object for ${stream} stream`);
  }
  return { key: key as InventoryObject['key'], digest, id };
}

function parseIssueType(type: unknown): Readonly<{ id: string; name: string }> {
  if (!type || typeof type !== 'object') {
    throw new Error('invalid issue type reference');
  }
  const { id, name } = type as Partial<Record<'id' | 'name', unknown>>;
  if (!validIdentity(id) || !validIdentity(name)) {
    throw new Error('invalid issue type reference');
  }
  return { id, name };
}

async function collectPages<T>(
  repository: string,
  maxPages: number,
  signal: AbortSignal | undefined,
  fetchPage: (after: string | null) => Promise<RepositoryInventoryPage<T>>,
  parseNode: (node: unknown) => T,
): Promise<T[]> {
  const nodes: T[] = [];
  const cursors = new Set<string>();
  let after: string | null = null;
  for (let pageNumber = 0; pageNumber < maxPages; pageNumber += 1) {
    checkActive(signal);
    const page = await fetchPage(after);
    checkActive(signal);
    if (!page || typeof page !== 'object') {
      throw new Error('invalid or mismatched repository inventory page');
    }
    const { repository: pageRepository, nodes: pageNodes, hasNextPage, endCursor } = page;
    if (
      pageRepository !== repository ||
      !Array.isArray(pageNodes) ||
      typeof hasNextPage !== 'boolean' ||
      (endCursor !== null && !validIdentity(endCursor))
    ) {
      throw new Error('invalid or mismatched repository inventory page');
    }
    if (nodes.length + pageNodes.length > MAX_NODES_PER_STREAM)
      throw new Error('repository inventory is oversized');
    for (let index = 0; index < pageNodes.length; index += 1) {
      nodes.push(parseNode(pageNodes[index]));
    }
    if (!hasNextPage) return nodes;
    if (endCursor === null || cursors.has(endCursor) || endCursor === after)
      throw new Error('repeated or missing repository inventory cursor');
    cursors.add(endCursor);
    after = endCursor;
  }
  throw new Error('repository inventory pagination exceeded its page bound');
}

/** Reads complete bounded repository reference and diffable-object streams without writes. */
export async function readRepositoryInventory(
  source: RepositoryInventorySource,
  repository: string,
  options: RepositoryInventoryReadOptions = {},
): Promise<RepositoryInventorySnapshot> {
  if (!source || !validIdentity(repository))
    throw new Error('invalid repository inventory request');
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 500)
    throw new Error('invalid repository inventory page bound');
  const { signal } = options;

  // Resolve the complete reader set once per inventory read. A source may be
  // refreshed while pages are in flight, but that must not mix reader versions.
  const readLabels = source.readLabels.bind(source);
  const readIssues = source.readIssues.bind(source);
  const readMilestones = source.readMilestones.bind(source);
  const readIssueTypes = source.readIssueTypes.bind(source);

  const [labels, issues, milestones, issueTypes] = await Promise.all([
    collectPages(
      repository,
      maxPages,
      signal,
      (after) => readLabels(repository, after, signal),
      (node) => parseObject(node, 'label'),
    ),
    collectPages(
      repository,
      maxPages,
      signal,
      (after) => readIssues(repository, after, signal),
      (node) => parseObject(node, 'issue'),
    ),
    collectPages(
      repository,
      maxPages,
      signal,
      (after) => readMilestones(repository, after, signal),
      (node) => parseObject(node, 'milestone'),
    ),
    collectPages(
      repository,
      maxPages,
      signal,
      (after) => readIssueTypes(repository, after, signal),
      parseIssueType,
    ),
  ]);

  const objects = [...labels, ...issues, ...milestones];
  const keys = new Set<string>();
  const ids = new Set<string>();
  for (const object of objects) {
    if (keys.has(object.key)) throw new Error('duplicate inventory key');
    if (ids.has(object.id)) throw new Error('duplicate inventory identity');
    keys.add(object.key);
    ids.add(object.id);
  }

  const typeIds = new Set<string>();
  for (const type of issueTypes) {
    if (typeIds.has(type.id)) throw new Error('ambiguous issue type identity');
    typeIds.add(type.id);
  }

  return { repository, complete: true, objects, issueTypes };
}
