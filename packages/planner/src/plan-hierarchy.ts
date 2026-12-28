/** Caller-supplied identities are stable within their issue or release namespace. */
export interface HierarchyInput {
  readonly scopeIssue: Readonly<{ id: string; title: string }>;
  /** Every supplied release is already decided. */
  readonly releases: readonly Readonly<{ id: string; title: string }>[];
  readonly candidates: readonly Readonly<{
    id: string;
    title: string;
    level: 'epic' | 'feature' | 'task';
    parent: string;
    release?: string;
  }>[];
}

type Issue = {
  key: string;
  title: string;
  level: 'program' | 'epic' | 'feature' | 'task';
  parent?: string;
  milestone?: string;
};

const validId = (id: string): boolean =>
  typeof id === 'string' && id.length > 0 && id === id.trim();
const validTitle = (title: string): boolean => typeof title === 'string' && !!title.trim();
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Builds an offline proposal; it neither authorizes nor performs external writes. */
export function buildPlanHierarchy(input: HierarchyInput): {
  milestones: { key: string; title: string }[];
  issues: Issue[];
} {
  const { scopeIssue, releases, candidates } = input;
  if (!validId(scopeIssue.id) || !validTitle(scopeIssue.title))
    throw new Error('Invalid scope issue');
  const releaseIds = new Set<string>();
  for (const release of releases) {
    if (!validId(release.id) || !validTitle(release.title) || releaseIds.has(release.id))
      throw new Error('Invalid or duplicate release');
    releaseIds.add(release.id);
  }
  const byId = new Map<string, (typeof candidates)[number]>();
  for (const candidate of candidates) {
    if (
      !validId(candidate.id) ||
      !validTitle(candidate.title) ||
      candidate.id === scopeIssue.id ||
      byId.has(candidate.id)
    )
      throw new Error('Invalid or duplicate issue');
    if (!['epic', 'feature', 'task'].includes(candidate.level)) throw new Error('Invalid level');
    if (!validId(candidate.parent)) throw new Error('Invalid parent');
    if (candidate.release !== undefined && !releaseIds.has(candidate.release))
      throw new Error('Unknown release');
    byId.set(candidate.id, candidate);
  }
  const children = new Map<string, string[]>();
  for (const candidate of candidates) {
    const parentLevel =
      candidate.parent === scopeIssue.id ? 'program' : byId.get(candidate.parent)?.level;
    const expected = { epic: 'program', feature: 'epic', task: 'feature' } as const;
    if (parentLevel !== expected[candidate.level])
      throw new Error('Unknown or invalid parent level');
    const siblings = children.get(candidate.parent) ?? [];
    siblings.push(candidate.id);
    children.set(candidate.parent, siblings);
  }
  for (const siblings of children.values()) siblings.sort(compare);

  const ordered: string[] = [];
  const stack = [...(children.get(scopeIssue.id) ?? [])].reverse();
  while (stack.length) {
    const id = stack.pop()!;
    ordered.push(id);
    const descendants = children.get(id) ?? [];
    for (let i = descendants.length - 1; i >= 0; i--) stack.push(descendants[i]!);
  }
  if (ordered.length !== candidates.length) throw new Error('Unreachable or cyclic hierarchy');

  return {
    milestones: [...releases]
      .sort((a, b) => compare(a.id, b.id))
      .map(({ id, title }) => ({ key: `milestone:${id}`, title })),
    issues: [
      { key: `issue:${scopeIssue.id}`, title: scopeIssue.title, level: 'program' },
      ...ordered.map((id): Issue => {
        const item = byId.get(id)!;
        return {
          key: `issue:${id}`,
          title: item.title,
          level: item.level,
          parent: `issue:${item.parent}`,
          ...(item.release === undefined ? {} : { milestone: `milestone:${item.release}` }),
        };
      }),
    ],
  };
}
