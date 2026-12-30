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

function validIdentity(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

function checkActive(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new Error('Repository inventory read cancelled');
}

async function collectPages<T>(
  repository: string,
  maxPages: number,
  signal: AbortSignal | undefined,
  fetchPage: (after: string | null) => Promise<RepositoryInventoryPage<T>>,
): Promise<T[]> {
  const nodes: T[] = [];
  const cursors = new Set<string>();
  let after: string | null = null;
  for (let pageNumber = 0; pageNumber < maxPages; pageNumber += 1) {
    checkActive(signal);
    const page = await fetchPage(after);
    checkActive(signal);
    if (
      !page ||
      page.repository !== repository ||
      !Array.isArray(page.nodes) ||
      typeof page.hasNextPage !== 'boolean' ||
      (page.endCursor !== null && !validIdentity(page.endCursor))
    ) {
      throw new Error('invalid or mismatched repository inventory page');
    }
    if (nodes.length + page.nodes.length > MAX_NODES_PER_STREAM)
      throw new Error('repository inventory is oversized');
    nodes.push(...page.nodes);
    if (!page.hasNextPage) return nodes;
    if (page.endCursor === null || cursors.has(page.endCursor) || page.endCursor === after)
      throw new Error('repeated or missing repository inventory cursor');
    cursors.add(page.endCursor);
    after = page.endCursor;
  }
  throw new Error('repository inventory pagination exceeded its page bound');
}

function validObject(object: unknown): object is InventoryObject {
  if (!object || typeof object !== 'object') return false;
  const candidate = object as Partial<InventoryObject>;
  return (
    typeof candidate.key === 'string' &&
    /^(?:label|issue|milestone):\s*\S/.test(candidate.key) &&
    typeof candidate.digest === 'string' &&
    candidate.digest.length > 0 &&
    validIdentity(candidate.id)
  );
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

  const [labels, issues, milestones, issueTypes] = await Promise.all([
    collectPages(repository, maxPages, signal, (after) =>
      source.readLabels(repository, after, signal),
    ),
    collectPages(repository, maxPages, signal, (after) =>
      source.readIssues(repository, after, signal),
    ),
    collectPages(repository, maxPages, signal, (after) =>
      source.readMilestones(repository, after, signal),
    ),
    collectPages(repository, maxPages, signal, (after) =>
      source.readIssueTypes(repository, after, signal),
    ),
  ]);

  const objects = [...labels, ...issues, ...milestones];
  const keys = new Set<string>();
  const ids = new Set<string>();
  for (const object of objects) {
    if (!validObject(object)) throw new Error('invalid repository inventory object');
    if (keys.has(object.key)) throw new Error('duplicate inventory key');
    if (ids.has(object.id)) throw new Error('duplicate inventory identity');
    keys.add(object.key);
    ids.add(object.id);
  }

  const typeIds = new Set<string>();
  for (const type of issueTypes) {
    if (!type || !validIdentity(type.id) || !validIdentity(type.name))
      throw new Error('invalid issue type reference');
    if (typeIds.has(type.id)) throw new Error('ambiguous issue type identity');
    typeIds.add(type.id);
  }

  return { repository, complete: true, objects, issueTypes };
}
