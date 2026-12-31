import { buildPlanHierarchy, type HierarchyInput } from './plan-hierarchy.js';
import type { RepositoryInventorySnapshot } from './repository-inventory-reader.js';

type CandidateLevel = 'epic' | 'feature' | 'task';
type IssueTypeResolution =
  | Readonly<{ status: 'resolved'; id: string; name: string }>
  | Readonly<{
      status: 'unresolved';
      reason: 'missing-name' | 'ambiguous-name' | 'duplicate-mapping';
      name: string;
    }>;

export type BoundPlanIssue = Readonly<{
  key: string;
  title: string;
  level: 'program' | CandidateLevel;
  parent?: string;
  milestone?: string;
  issueType?: IssueTypeResolution;
}>;

export type PreparePlanHierarchyInput = Readonly<{
  repository: string;
  inventory: RepositoryInventorySnapshot;
  hierarchy: HierarchyInput;
  /** Exact repository issue type names approved for each generated level. */
  levelTypeNames: Readonly<Record<CandidateLevel, string>>;
}>;

/** Builds a local hierarchy proposal and binds generated levels to observed type IDs. */
export function preparePlanHierarchy(input: PreparePlanHierarchyInput): {
  milestones: { key: string; title: string }[];
  issues: BoundPlanIssue[];
} {
  const { repository, inventory, hierarchy, levelTypeNames } = input;
  if (!repository || repository.trim() !== repository || inventory.repository !== repository) {
    throw new Error('Issue type inventory repository does not match intended repository');
  }
  if (inventory.complete !== true) throw new Error('Issue type inventory is incomplete');

  const levels: readonly CandidateLevel[] = ['epic', 'feature', 'task'];
  for (const level of levels) {
    const name = levelTypeNames[level];
    if (typeof name !== 'string' || name.length === 0 || name.trim() !== name) {
      throw new Error(`Invalid issue type mapping for ${level}`);
    }
  }

  const mappedLevels = new Map<string, CandidateLevel[]>();
  for (const level of levels) {
    const name = levelTypeNames[level];
    const names = mappedLevels.get(name) ?? [];
    names.push(level);
    mappedLevels.set(name, names);
  }

  const byName = new Map<string, string[]>();
  for (const issueType of inventory.issueTypes) {
    const ids = byName.get(issueType.name) ?? [];
    ids.push(issueType.id);
    byName.set(issueType.name, ids);
  }

  const hierarchyPlan = buildPlanHierarchy(hierarchy);
  const issues = hierarchyPlan.issues.map((issue): BoundPlanIssue => {
    if (issue.level === 'program') return issue;
    const name = levelTypeNames[issue.level];
    if ((mappedLevels.get(name)?.length ?? 0) > 1) {
      return { ...issue, issueType: { status: 'unresolved', reason: 'duplicate-mapping', name } };
    }
    const ids = byName.get(name) ?? [];
    if (ids.length === 0) {
      return { ...issue, issueType: { status: 'unresolved', reason: 'missing-name', name } };
    }
    if (ids.length > 1) {
      return { ...issue, issueType: { status: 'unresolved', reason: 'ambiguous-name', name } };
    }
    return { ...issue, issueType: { status: 'resolved', id: ids[0]!, name } };
  });

  return { milestones: hierarchyPlan.milestones, issues };
}
