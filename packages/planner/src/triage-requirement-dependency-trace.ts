import { buildTriagedPlan, type TriagedPlanInput } from './triaged-plan.js';
import type { CriticalPath } from './plan-triage.js';

export interface RequirementDependencyTrace {
  readonly requirementKey: string;
  readonly coverageTaskKeys: readonly string[];
  readonly issueKeys: readonly string[];
  readonly pathIssueKeys: readonly string[];
  readonly pathIntersection: 'intersects' | 'empty' | 'unavailable';
}

export interface TriageRequirementDependencyTrace {
  readonly criticalPath: CriticalPath;
  readonly requirements: readonly RequirementDependencyTrace[];
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Explains decided requirement coverage against the validated triage critical path. */
export function buildTriageRequirementDependencyTrace(
  input: TriagedPlanInput,
): TriageRequirementDependencyTrace {
  const plan = buildTriagedPlan(input);
  const issueByTask = new Map(
    plan.taskMappings.map(({ taskKey, issueKey }) => [taskKey, issueKey]),
  );
  const tasksByRequirement = new Map<string, string[]>();
  for (const task of input.coverageTasks) {
    for (const requirementKey of task.requirements) {
      const tasks = tasksByRequirement.get(requirementKey) ?? [];
      tasks.push(task.key);
      tasksByRequirement.set(requirementKey, tasks);
    }
  }

  const hasPath = plan.criticalPath.status === 'complete';
  const path = new Set(hasPath ? plan.criticalPath.path : []);
  const requirements = [
    ...new Set(
      input.requirements.filter(({ status }) => status === 'decided').map(({ key }) => key),
    ),
  ]
    .sort(compare)
    .map((requirementKey): RequirementDependencyTrace => {
      const coverageTaskKeys = [...new Set(tasksByRequirement.get(requirementKey) ?? [])].sort(
        compare,
      );
      const issueKeys = coverageTaskKeys
        .map((taskKey) => issueByTask.get(taskKey))
        .filter((issueKey): issueKey is string => issueKey !== undefined)
        .sort(compare);
      const pathIssueKeys = hasPath ? issueKeys.filter((issueKey) => path.has(issueKey)) : [];
      return {
        requirementKey,
        coverageTaskKeys,
        issueKeys,
        pathIssueKeys,
        pathIntersection: hasPath ? (pathIssueKeys.length ? 'intersects' : 'empty') : 'unavailable',
      };
    });

  return { criticalPath: plan.criticalPath, requirements };
}
