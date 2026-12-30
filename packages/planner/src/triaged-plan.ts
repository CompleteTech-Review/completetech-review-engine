import { checkPlanCoverage, type CoverageRequirement, type CoverageTask } from './plan-coverage.js';
import { buildPlanHierarchy, type HierarchyInput } from './plan-hierarchy.js';
import {
  calculatePlanTriage,
  type CriticalPath,
  type PlanTriage,
  type ProposedItem,
} from './plan-triage.js';

export interface TaskCoverageMapping {
  readonly issueKey: string;
  readonly taskKey: string;
}

export interface TriagedPlanInput {
  readonly hierarchy: HierarchyInput;
  readonly triage: readonly ProposedItem[];
  readonly requirements: readonly CoverageRequirement[];
  readonly taskMappings: readonly TaskCoverageMapping[];
  readonly coverageTasks: readonly CoverageTask[];
}

export interface TriagedPlanResult {
  readonly hierarchy: ReturnType<typeof buildPlanHierarchy>;
  readonly triage: PlanTriage['items'];
  readonly criticalPath: CriticalPath;
  readonly taskMappings: readonly TaskCoverageMapping[];
  readonly coverage: ReturnType<typeof checkPlanCoverage>;
}

const coverageTaskKeyPattern = /^TASK-(?:0[1-9]|[1-9][0-9]|[1-9][0-9]{2})$/u;
const validKey = (key: string): boolean =>
  typeof key === 'string' && key.length > 0 && key === key.trim();
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Composes hierarchy, triage, and coverage into a single offline proposal check.
 * Does not approve, persist, schedule dates, or perform GitHub operations.
 */
export function buildTriagedPlan(input: TriagedPlanInput): TriagedPlanResult {
  const hierarchy = buildPlanHierarchy(input.hierarchy);
  const issueByKey = new Map(hierarchy.issues.map((issue) => [issue.key, issue]));
  const taskIssueKeys = new Set(
    hierarchy.issues.filter((issue) => issue.level === 'task').map((issue) => issue.key),
  );

  // Require exactly one triage entry per proposed issue.
  const triageKeys = new Set<string>();
  for (const item of input.triage) {
    if (!validKey(item.key)) throw new Error('Triage item keys must be nonblank and trimmed');
    if (triageKeys.has(item.key)) throw new Error(`Duplicate triage entry: ${item.key}`);
    if (!issueByKey.has(item.key)) throw new Error(`Unknown triage issue key: ${item.key}`);
    triageKeys.add(item.key);
  }
  for (const issueKey of issueByKey.keys()) {
    if (!triageKeys.has(issueKey)) throw new Error(`Missing triage entry for issue: ${issueKey}`);
  }
  const triageResult = calculatePlanTriage(input.triage);

  // Explicitly translate hierarchy issue-prefixed task identities into coverage keys.
  const mappedIssueKeys = new Set<string>();
  const mappedTaskKeys = new Set<string>();
  const sortedMappings: TaskCoverageMapping[] = [];
  for (const mapping of input.taskMappings) {
    if (!validKey(mapping.issueKey) || !validKey(mapping.taskKey)) {
      throw new Error('Task mapping keys must be nonblank and trimmed');
    }
    const issue = issueByKey.get(mapping.issueKey);
    if (!issue) throw new Error(`Task mapping references unknown issue: ${mapping.issueKey}`);
    if (issue.level !== 'task') {
      throw new Error(
        `Task mapping references non-task issue: ${mapping.issueKey} (${issue.level})`,
      );
    }
    if (!coverageTaskKeyPattern.test(mapping.taskKey)) {
      throw new Error(`Invalid coverage task key: ${mapping.taskKey}`);
    }
    if (mappedIssueKeys.has(mapping.issueKey)) {
      throw new Error(`Duplicate task mapping for issue: ${mapping.issueKey}`);
    }
    if (mappedTaskKeys.has(mapping.taskKey)) {
      throw new Error(`Ambiguous task mapping for coverage key: ${mapping.taskKey}`);
    }
    mappedIssueKeys.add(mapping.issueKey);
    mappedTaskKeys.add(mapping.taskKey);
    sortedMappings.push({ issueKey: mapping.issueKey, taskKey: mapping.taskKey });
  }
  for (const taskIssueKey of taskIssueKeys) {
    if (!mappedIssueKeys.has(taskIssueKey)) {
      throw new Error(`Missing coverage mapping for task: ${taskIssueKey}`);
    }
  }
  sortedMappings.sort((a, b) => compare(a.issueKey, b.issueKey));

  // Require exactly one coverage entry per mapped task.
  const seenCoverageKeys = new Set<string>();
  for (const coverageTask of input.coverageTasks) {
    if (!validKey(coverageTask.key)) {
      throw new Error('Coverage task keys must be nonblank and trimmed');
    }
    if (seenCoverageKeys.has(coverageTask.key)) {
      throw new Error(`Duplicate coverage entry for task: ${coverageTask.key}`);
    }
    if (!mappedTaskKeys.has(coverageTask.key)) {
      throw new Error(`Coverage entry references absent task: ${coverageTask.key}`);
    }
    seenCoverageKeys.add(coverageTask.key);
  }
  for (const taskKey of mappedTaskKeys) {
    if (!seenCoverageKeys.has(taskKey)) {
      throw new Error(`Missing coverage entry for task: ${taskKey}`);
    }
  }

  const coverage = checkPlanCoverage(input.requirements, input.coverageTasks);

  return {
    hierarchy,
    triage: triageResult.items.map((item) => ({
      ...item,
      blockedBy: [...item.blockedBy].sort(compare),
    })),
    criticalPath: triageResult.criticalPath,
    taskMappings: sortedMappings,
    coverage,
  };
}
