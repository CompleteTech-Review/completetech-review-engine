import {
  buildRecommendationHierarchyBinding,
  type RecommendationHierarchyBindingInput,
} from './recommendation-hierarchy-binding.js';

export type RecommendationReleaseAssociation = 'direct' | 'ancestor';
export type RecommendationMilestoneLevel = 'program' | 'epic' | 'feature' | 'task';

export interface RecommendationReleaseEntry {
  readonly recommendationId: string;
  readonly requirementKey: string;
  readonly taskKey: string;
  readonly issueKey: string;
  readonly milestoneIssueKey: string;
  readonly milestoneLevel: RecommendationMilestoneLevel;
  readonly association: RecommendationReleaseAssociation;
}

export interface RecommendationReleaseGroup {
  readonly key: string;
  readonly title: string;
  readonly entries: readonly RecommendationReleaseEntry[];
}

export interface UnreleasedRecommendationTask {
  readonly recommendationId: string;
  readonly requirementKey: string;
  readonly taskKey: string;
  readonly issueKey: string;
  readonly parentChain: readonly string[];
}

export interface UncoveredRecommendationDecision {
  readonly requirementKey: string;
  readonly recommendationId?: string;
}

export interface RecommendationReleaseTrace {
  readonly version: string;
  readonly digest: string;
  readonly programIssueKey: string;
  readonly releases: readonly RecommendationReleaseGroup[];
  readonly unreleasedTasks: readonly UnreleasedRecommendationTask[];
  readonly uncoveredDecisions: readonly UncoveredRecommendationDecision[];
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Build a read-only release index from `buildRecommendationHierarchyBinding`.
 *
 * Groups accepted recommendation tasks by the supplied release keys, preserving every
 * distinct direct and ancestor milestone association along each task's parent chain
 * without inventing inheritance or mutating coverage rules.
 */
export function buildRecommendationReleaseTrace(
  input: RecommendationHierarchyBindingInput,
): RecommendationReleaseTrace {
  const binding = buildRecommendationHierarchyBinding(input);
  const programIssue = binding.plan.hierarchy.issues[0];
  if (!programIssue || programIssue.level !== 'program') {
    throw new Error('Missing Program scope root');
  }

  const issueByKey = new Map(binding.plan.hierarchy.issues.map((issue) => [issue.key, issue]));
  const entriesByRelease = new Map<
    string,
    { entry: RecommendationReleaseEntry; chainIndex: number }[]
  >();
  for (const milestone of binding.plan.hierarchy.milestones) {
    entriesByRelease.set(milestone.key, []);
  }

  const unreleasedTasks: UnreleasedRecommendationTask[] = [];

  for (const accepted of binding.acceptedRecommendations) {
    for (const task of accepted.tasks) {
      if (task.parentChain.at(-1) !== programIssue.key) {
        throw new Error(`Task does not trace to the Program scope: ${task.issueKey}`);
      }
      let hasMilestone = false;
      for (let chainIndex = 0; chainIndex < task.parentChain.length; chainIndex++) {
        const chainIssueKey = task.parentChain[chainIndex]!;
        const issue = issueByKey.get(chainIssueKey);
        if (!issue) {
          throw new Error(`Missing hierarchy issue in parent chain: ${chainIssueKey}`);
        }
        if (!issue.milestone) continue;
        const bucket = entriesByRelease.get(issue.milestone);
        if (!bucket) {
          throw new Error(`Unknown release milestone on issue ${issue.key}: ${issue.milestone}`);
        }
        hasMilestone = true;
        bucket.push({
          chainIndex,
          entry: {
            recommendationId: accepted.recommendationId,
            requirementKey: accepted.requirementKey,
            taskKey: task.taskKey,
            issueKey: task.issueKey,
            milestoneIssueKey: issue.key,
            milestoneLevel: issue.level,
            association: issue.key === task.issueKey ? 'direct' : 'ancestor',
          },
        });
      }
      if (!hasMilestone) {
        unreleasedTasks.push({
          recommendationId: accepted.recommendationId,
          requirementKey: accepted.requirementKey,
          taskKey: task.taskKey,
          issueKey: task.issueKey,
          parentChain: [...task.parentChain],
        });
      }
    }
  }

  const releases: RecommendationReleaseGroup[] = binding.plan.hierarchy.milestones.map(
    (milestone) => ({
      key: milestone.key,
      title: milestone.title,
      entries: (entriesByRelease.get(milestone.key) ?? [])
        .sort(
          (a, b) =>
            compare(a.entry.recommendationId, b.entry.recommendationId) ||
            compare(a.entry.requirementKey, b.entry.requirementKey) ||
            compare(a.entry.taskKey, b.entry.taskKey) ||
            compare(a.entry.issueKey, b.entry.issueKey) ||
            a.chainIndex - b.chainIndex,
        )
        .map(({ entry }) => entry),
    }),
  );

  unreleasedTasks.sort(
    (a, b) =>
      compare(a.recommendationId, b.recommendationId) ||
      compare(a.requirementKey, b.requirementKey) ||
      compare(a.taskKey, b.taskKey) ||
      compare(a.issueKey, b.issueKey),
  );

  return {
    version: binding.version,
    digest: binding.digest,
    programIssueKey: programIssue.key,
    releases,
    unreleasedTasks,
    uncoveredDecisions: binding.uncoveredDecisions.map((decision) => ({
      requirementKey: decision.requirementKey,
      ...(decision.recommendationId === undefined
        ? {}
        : { recommendationId: decision.recommendationId }),
    })),
  };
}
