import { projectRecommendationTaskTrace } from './recommendation-task-trace.js';
import type { RecommendationDraft, RecommendationSelection } from './recommendation-decisions.js';
import { buildTriagedPlan, type TriagedPlanInput, type TriagedPlanResult } from './triaged-plan.js';

export interface RecommendationHierarchyBindingInput {
  readonly draft: RecommendationDraft;
  readonly selection: RecommendationSelection;
  readonly plan: Omit<TriagedPlanInput, 'requirements'>;
}

export interface BoundRecommendationTask {
  readonly taskKey: string;
  readonly issueKey: string;
  /** Ordered from the task through its feature, epic and Program scope. */
  readonly parentChain: readonly string[];
  /** Every decided release attached along the parent chain, nearest first. */
  readonly releases: readonly Readonly<{ key: string; title: string }>[];
}

export interface BoundAcceptedRecommendation {
  readonly recommendationId: string;
  readonly requirementKey: string;
  readonly tasks: readonly BoundRecommendationTask[];
}

export interface RecommendationHierarchyBindingResult {
  readonly version: string;
  readonly digest: string;
  readonly plan: TriagedPlanResult;
  readonly acceptedRecommendations: readonly BoundAcceptedRecommendation[];
  readonly uncoveredDecisions: readonly Readonly<{
    recommendationId?: string;
    requirementKey: string;
  }>[];
}

/** Build an offline triaged proposal from the exact selected draft and hierarchy. */
export function buildRecommendationHierarchyBinding(
  input: RecommendationHierarchyBindingInput,
): RecommendationHierarchyBindingResult {
  const trace = projectRecommendationTaskTrace(
    input.draft,
    input.selection,
    input.plan.coverageTasks,
  );
  const plan = buildTriagedPlan({
    ...input.plan,
    requirements: trace.requirements.flatMap(({ key, status }) =>
      status === 'assumption' ? [] : [{ key, status }],
    ),
  });
  const issueByKey = new Map(plan.hierarchy.issues.map((issue) => [issue.key, issue]));
  const taskKeyToIssue = new Map(
    plan.taskMappings.map(({ taskKey, issueKey }) => [taskKey, issueKey]),
  );

  const acceptedRecommendations = trace.acceptedRecommendationTasks.map((accepted) => ({
    recommendationId: accepted.recommendationId,
    requirementKey: accepted.requirementKey,
    tasks: accepted.taskKeys.map((taskKey) => {
      const mappedIssueKey = taskKeyToIssue.get(taskKey);
      if (!mappedIssueKey) {
        throw new Error(`Missing hierarchy mapping for accepted recommendation task: ${taskKey}`);
      }
      const parentChain: string[] = [];
      const releases: { key: string; title: string }[] = [];
      let current = issueByKey.get(mappedIssueKey);
      if (!current || current.level !== 'task') {
        throw new Error(`Accepted recommendation mapping is not a task: ${mappedIssueKey}`);
      }
      while (current) {
        parentChain.push(current.key);
        if (current.milestone) {
          const release = plan.hierarchy.milestones.find(({ key }) => key === current!.milestone);
          if (release) releases.push(release);
        }
        current = current.parent ? issueByKey.get(current.parent) : undefined;
      }
      if (parentChain.at(-1) !== plan.hierarchy.issues[0]?.key) {
        throw new Error(`Task does not trace to the Program scope: ${mappedIssueKey}`);
      }
      return { taskKey, issueKey: mappedIssueKey, parentChain, releases };
    }),
  }));

  const recommendationByKey = new Map(
    input.draft.recommendations.map(({ id, requirementKey }) => [requirementKey, id]),
  );
  const uncoveredDecisions = plan.coverage.missingRequirements.map((requirementKey) => ({
    requirementKey,
    ...(recommendationByKey.has(requirementKey)
      ? { recommendationId: recommendationByKey.get(requirementKey)! }
      : {}),
  }));

  return {
    version: trace.version,
    digest: trace.digest,
    plan,
    acceptedRecommendations,
    uncoveredDecisions,
  };
}
