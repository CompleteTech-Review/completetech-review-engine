import { checkPlanCoverage, type CoverageTask } from './plan-coverage.js';
import {
  applyRecommendationDecisions,
  type RecommendationDraft,
  type RecommendationSelection,
} from './recommendation-decisions.js';

const taskKeyPattern = /^TASK-(?:0[1-9]|[1-9][0-9]|[1-9][0-9]{2})$/u;

/** Project a selected recommendation set onto a caller's candidate task list. */
export function projectRecommendationTaskTrace(
  draft: RecommendationDraft,
  selection: RecommendationSelection,
  tasks: readonly CoverageTask[],
) {
  const projection = applyRecommendationDecisions(draft, selection);
  const requirements = projection.requirements.filter(
    (requirement) => requirement.status !== 'assumption',
  );
  const coverageRequirements = projection.requirements.flatMap(({ key, status }) =>
    status === 'assumption' ? [] : [{ key, status }],
  );
  const coverage = checkPlanCoverage(coverageRequirements, tasks);
  const duplicateTaskKeys = new Set(coverage.duplicateTasks);
  const acceptedRecommendationTasks = projection.requirements.flatMap((requirement) => {
    if (requirement.status !== 'decided' || !('recommendationId' in requirement)) return [];
    return [
      {
        recommendationId: requirement.recommendationId,
        requirementKey: requirement.key,
        taskKeys: tasks
          .filter(
            (task) =>
              taskKeyPattern.test(task.key) &&
              !duplicateTaskKeys.has(task.key) &&
              task.requirements.includes(requirement.key),
          )
          .map((task) => task.key)
          .sort(),
      },
    ];
  });

  return {
    version: selection.version,
    digest: selection.digest,
    requirements,
    assumptions: projection.requirements.filter(
      (requirement) => requirement.status === 'assumption',
    ),
    coverage,
    acceptedRecommendationTasks,
  };
}
