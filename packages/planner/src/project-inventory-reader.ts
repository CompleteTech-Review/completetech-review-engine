import type { ProjectInventory } from './project-additions.js';

export type ProjectInventoryPage<T> = Readonly<{
  projectId: string;
  nodes: readonly T[];
  hasNextPage: boolean;
  endCursor: string | null;
}>;

export type ProjectOptionsPage = ProjectInventoryPage<Readonly<{ id: string; name: string }>> &
  Readonly<{ fieldId: string }>;

export type ProjectInventorySource = Readonly<{
  readProject(projectId: string, signal?: AbortSignal): Promise<Readonly<{ id: string }>>;
  readFields(
    projectId: string,
    after: string | null,
    signal?: AbortSignal,
  ): Promise<ProjectInventoryPage<Readonly<{ id: string; name: string; type: string }>>>;
  readOptions(
    projectId: string,
    fieldId: string,
    after: string | null,
    signal?: AbortSignal,
  ): Promise<ProjectOptionsPage>;
  readViews(
    projectId: string,
    after: string | null,
    signal?: AbortSignal,
  ): Promise<ProjectInventoryPage<Readonly<{ id: string; name: string; settings?: unknown }>>>;
}>;

export type ProjectInventoryReadOptions = Readonly<{
  maxPages?: number;
  signal?: AbortSignal;
}>;

const DEFAULT_MAX_PAGES = 100;
const MAX_NODES = 500;
const MAX_SETTINGS_DEPTH = 12;
const MAX_SETTINGS_NODES = 1_000;
const MAX_SETTINGS_BYTES = 16_384;
const MAX_SETTINGS_STRING = 4_096;

function validString(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

function checkActive(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new Error('Project inventory read cancelled');
}

/** Copy only bounded JSON settings; unsupported values remain unverified. */
function snapshotSettings(value: unknown): unknown {
  let nodes = 0;
  const visit = (item: unknown, depth: number): unknown => {
    nodes += 1;
    if (nodes > MAX_SETTINGS_NODES || depth > MAX_SETTINGS_DEPTH) throw new Error('unbounded');
    if (item === null || typeof item === 'boolean') return item;
    if (typeof item === 'string') {
      if (item.length > MAX_SETTINGS_STRING) throw new Error('unbounded');
      return item;
    }
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) throw new Error('unsupported');
      return item;
    }
    if (Array.isArray(item)) return item.map((child) => visit(child, depth + 1));
    if (typeof item === 'object' && Object.getPrototypeOf(item) === Object.prototype) {
      const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      for (const key of Object.keys(item).sort()) {
        if (key.length > MAX_SETTINGS_STRING) throw new Error('unbounded');
        result[key] = visit((item as Record<string, unknown>)[key], depth + 1);
      }
      return result;
    }
    throw new Error('unsupported');
  };
  try {
    const serialized = JSON.stringify(visit(value, 0));
    return serialized.length <= MAX_SETTINGS_BYTES ? JSON.parse(serialized) : undefined;
  } catch {
    return undefined;
  }
}

async function collectPages<T>(
  projectId: string,
  maxPages: number,
  signal: AbortSignal | undefined,
  fetchPage: (
    after: string | null,
  ) => Promise<ProjectInventoryPage<T> & Readonly<{ fieldId?: string }>>,
  expectedFieldId?: string,
  snapshotNode: (node: T) => T = (node) => node,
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
      page.projectId !== projectId ||
      (expectedFieldId !== undefined && page.fieldId !== expectedFieldId) ||
      !Array.isArray(page.nodes) ||
      typeof page.hasNextPage !== 'boolean' ||
      (page.endCursor !== null && !validString(page.endCursor))
    )
      throw new Error(
        expectedFieldId === undefined
          ? 'invalid or mismatched Project inventory page'
          : 'invalid or mismatched Project field options page',
      );
    if (nodes.length + page.nodes.length > MAX_NODES)
      throw new Error('Project inventory is oversized');
    nodes.push(...page.nodes.map(snapshotNode));
    if (!page.hasNextPage) return nodes;
    if (page.endCursor === null || cursors.has(page.endCursor) || page.endCursor === after)
      throw new Error('repeated or missing Project inventory cursor');
    cursors.add(page.endCursor);
    after = page.endCursor;
  }
  throw new Error('Project inventory pagination exceeded its page bound');
}

/** Reads one complete, bounded Project snapshot. It performs no writes. */
export async function readProjectInventory(
  source: ProjectInventorySource,
  projectId: string,
  options: ProjectInventoryReadOptions = {},
): Promise<ProjectInventory> {
  if (!source || !validString(projectId)) throw new Error('invalid Project inventory request');
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 500)
    throw new Error('invalid Project inventory page bound');
  const { signal } = options;
  checkActive(signal);
  const project = await source.readProject(projectId, signal);
  checkActive(signal);
  if (!project || project.id !== projectId)
    throw new Error('Project identity changed during inventory read');

  const fieldNodes = await collectPages(
    projectId,
    maxPages,
    signal,
    (after) => source.readFields(projectId, after, signal),
    undefined,
    (field) => {
      if (!field || !validString(field.id) || !validString(field.name) || !validString(field.type))
        throw new Error('invalid Project field identity');
      return { id: field.id, name: field.name, type: field.type };
    },
  );
  const fields: ProjectInventory['fields'][number][] = [];
  for (const field of fieldNodes) {
    const fieldId = field.id;
    const optionNodes = await collectPages(
      projectId,
      maxPages,
      signal,
      (after) => source.readOptions(projectId, fieldId, after, signal),
      fieldId,
      (option) => {
        if (!option || !validString(option.id) || !validString(option.name))
          throw new Error('invalid Project option identity');
        return { id: option.id, name: option.name };
      },
    );
    fields.push({
      id: fieldId,
      name: field.name,
      type: field.type,
      options: optionNodes,
    });
  }

  const viewNodes = await collectPages(
    projectId,
    maxPages,
    signal,
    (after) => source.readViews(projectId, after, signal),
    undefined,
    (view) => {
      if (!view || !validString(view.id) || !validString(view.name))
        throw new Error('invalid Project view identity');
      return { id: view.id, name: view.name, settings: snapshotSettings(view.settings) };
    },
  );
  return {
    projectId,
    complete: true,
    fields,
    views: viewNodes,
  };
}
