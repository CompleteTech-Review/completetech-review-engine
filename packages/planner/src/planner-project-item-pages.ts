export type PlannedProjectIssue = Readonly<{ repositoryId: string; issueNumber: number }>;

export type PlannerProjectItem = Readonly<{
  id: string;
  issue: PlannedProjectIssue | null;
}>;

export type PlannerProjectItemPage = Readonly<{
  projectId: string;
  repositoryId: string;
  nodes: readonly PlannerProjectItem[];
  hasNextPage: boolean;
  endCursor: string | null;
}>;

export type PlannerProjectItemPageSource = Readonly<{
  readProject(
    projectId: string,
    repositoryId: string,
    signal?: AbortSignal,
  ): Promise<Readonly<{ id: string; repositoryId: string }>>;
  readItems(
    projectId: string,
    repositoryId: string,
    after: string | null,
    signal?: AbortSignal,
  ): Promise<PlannerProjectItemPage>;
}>;

export type PlannerProjectItemPagesOptions = Readonly<{
  maxPages?: number;
  signal?: AbortSignal;
}>;

export type PlannerProjectItemInventory = Readonly<{
  projectId: string;
  repositoryId: string;
  complete: true;
  planned: readonly Readonly<PlannedProjectIssue & { itemId: string }>[];
  missing: readonly PlannedProjectIssue[];
  unrelated: readonly PlannerProjectItem[];
}>;

const DEFAULT_MAX_PAGES = 100;
const MAX_NODES = 500;

function validString(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

function issueKey(issue: PlannedProjectIssue): string {
  return JSON.stringify([issue.repositoryId, issue.issueNumber]);
}

function checkActive(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new Error('Project item read cancelled');
}

/** Read a complete bounded item inventory and resolve only the caller's verified issue roster. */
export async function readPlannerProjectItemPages(
  source: PlannerProjectItemPageSource,
  projectId: string,
  repositoryId: string,
  verifiedIssues: readonly PlannedProjectIssue[],
  options: PlannerProjectItemPagesOptions = {},
): Promise<PlannerProjectItemInventory> {
  if (
    !source ||
    !validString(projectId) ||
    !validString(repositoryId) ||
    !Array.isArray(verifiedIssues)
  )
    throw new Error('invalid Project item inventory request');
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 500)
    throw new Error('invalid Project item page bound');
  if (verifiedIssues.length > MAX_NODES) throw new Error('Project item roster is oversized');

  const planned = new Map<string, PlannedProjectIssue>();
  for (const issue of verifiedIssues) {
    if (
      !issue ||
      !validString(issue.repositoryId) ||
      !Number.isSafeInteger(issue.issueNumber) ||
      issue.issueNumber < 1
    )
      throw new Error('invalid verified Project issue identity');
    if (issue.repositoryId !== repositoryId)
      throw new Error('verified issue belongs to another repository');
    const key = issueKey(issue);
    if (planned.has(key)) throw new Error('duplicate verified Project issue identity');
    planned.set(key, { repositoryId: issue.repositoryId, issueNumber: issue.issueNumber });
  }

  const { signal } = options;
  checkActive(signal);
  const project = await source.readProject(projectId, repositoryId, signal);
  checkActive(signal);
  if (!project || project.id !== projectId || project.repositoryId !== repositoryId)
    throw new Error('Project or repository identity changed during item read');

  const itemsById = new Map<string, PlannerProjectItem>();
  const itemIdByIssue = new Map<string, string>();
  const cursors = new Set<string>();
  let after: string | null = null;
  for (let pageNumber = 0; pageNumber < maxPages; pageNumber += 1) {
    checkActive(signal);
    const page = await source.readItems(projectId, repositoryId, after, signal);
    checkActive(signal);
    if (
      !page ||
      page.projectId !== projectId ||
      page.repositoryId !== repositoryId ||
      !Array.isArray(page.nodes) ||
      typeof page.hasNextPage !== 'boolean' ||
      (page.endCursor !== null && !validString(page.endCursor))
    )
      throw new Error('invalid or mismatched Project item page');
    if (itemsById.size + page.nodes.length > MAX_NODES)
      throw new Error('Project item inventory is oversized');

    const snapshots: PlannerProjectItem[] = [];
    for (const node of page.nodes) {
      if (
        !node ||
        !validString(node.id) ||
        (node.issue !== null &&
          (!node.issue ||
            !validString(node.issue.repositoryId) ||
            !Number.isSafeInteger(node.issue.issueNumber) ||
            node.issue.issueNumber < 1))
      )
        throw new Error('invalid Project item identity');
      const snapshot: PlannerProjectItem =
        node.issue === null
          ? { id: node.id, issue: null }
          : {
              id: node.id,
              issue: { repositoryId: node.issue.repositoryId, issueNumber: node.issue.issueNumber },
            };
      const existingId = itemsById.get(snapshot.id);
      if (existingId) {
        if (JSON.stringify(existingId) !== JSON.stringify(snapshot))
          throw new Error('conflicting Project item ID binding');
        continue;
      }
      if (snapshot.issue) {
        const key = issueKey(snapshot.issue);
        const existingItemId = itemIdByIssue.get(key);
        if (existingItemId && existingItemId !== snapshot.id)
          throw new Error('conflicting Project issue binding');
        itemIdByIssue.set(key, snapshot.id);
      }
      snapshots.push(snapshot);
      itemsById.set(snapshot.id, snapshot);
    }

    if (!page.hasNextPage) {
      const mapped: Array<Readonly<PlannedProjectIssue & { itemId: string }>> = [];
      const missing: PlannedProjectIssue[] = [];
      for (const [key, issue] of planned) {
        const itemId = itemIdByIssue.get(key);
        if (itemId) mapped.push({ ...issue, itemId });
        else missing.push(issue);
      }
      const plannedKeys = new Set(planned.keys());
      return {
        projectId,
        repositoryId,
        complete: true,
        planned: mapped,
        missing,
        unrelated: [...itemsById.values()].filter(
          (item) => !item.issue || !plannedKeys.has(issueKey(item.issue)),
        ),
      };
    }
    if (page.endCursor === null || cursors.has(page.endCursor) || page.endCursor === after)
      throw new Error('repeated or missing Project item cursor');
    cursors.add(page.endCursor);
    after = page.endCursor;
  }
  throw new Error('Project item pagination exceeded its page bound');
}
