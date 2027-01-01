import type { EvaluationReceipt } from '@ctr/db';
import {
  captureMappedInlineCommentsInput,
  mappedInlineCommentsReportFromSnapshot,
  type MappedInlineCommentsInput,
  type MappedInlineCommentsReport,
} from './mapped-inline-comments.js';

export interface PresetRepeatInlineVolumePullRequest {
  repository: string;
  pullRequestNumber: number;
  distinctReviews: number;
  repeated: boolean;
  totalInlineComments: number;
  minInlineCommentsPerReview: number;
  maxInlineCommentsPerReview: number;
}

export interface PresetRepeatInlineVolumeSummary {
  distinctPullRequests: number;
  singleReviewPullRequests: number;
  repeatedPullRequests: number;
  totalReviews: number;
  totalInlineComments: number;
  reconcilesWithMappedReport: boolean;
  pullRequests: PresetRepeatInlineVolumePullRequest[];
}

export interface PresetRepeatInlineVolumeReport {
  readonly version: 1;
  readonly groups: Array<
    MappedInlineCommentsReport['groups'][number] & {
      repeatInlineVolume: PresetRepeatInlineVolumeSummary | null;
      repeatInlineVolumeStatus: 'measured' | 'not_measured';
    }
  >;
}

const caseIdentity = (runId: string, caseId: string) => JSON.stringify([runId, caseId]);
const groupIdentity = (
  corpusDigest: string,
  configuration: MappedInlineCommentsInput['evaluations'][number]['configuration'],
) =>
  JSON.stringify([
    corpusDigest,
    configuration.agent,
    configuration.agentVersion,
    configuration.preset,
    configuration.presetVersion,
    configuration.model,
    configuration.modelVersion,
  ]);

const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Measures inline review volume across distinct completed evaluation runs for
 * each pull request using the validated mapped inline snapshot and the exact
 * grouping conventions of `inline-volume-distribution`.
 *
 * Within each corpus and versioned configuration, cases are summed per
 * `(evaluationRunId, repository, pullRequestNumber)` first. Those per-review
 * totals are then aggregated per `(repository, pullRequestNumber)` across runs
 * without inferring any chronology from run order.
 */
export function presetRepeatInlineVolumeReport(
  input: MappedInlineCommentsInput,
): PresetRepeatInlineVolumeReport {
  const snapshot = captureMappedInlineCommentsInput(input);
  const base = mappedInlineCommentsReportFromSnapshot(snapshot);

  const seenRuns = new Set<string>();
  const runData = new Map<
    string,
    {
      receipt: EvaluationReceipt;
      configuration: MappedInlineCommentsInput['evaluations'][number]['configuration'];
    }
  >();
  for (const { receipt, configuration } of snapshot.evaluations) {
    if (seenRuns.has(receipt.runId)) continue;
    seenRuns.add(receipt.runId);
    runData.set(receipt.runId, { receipt, configuration });
  }

  // Step 1: sum inline comments across mapped cases within each (run, normalized repo, PR).
  const reviews = new Map<
    string,
    {
      groupKey: string;
      repository: string;
      pullRequestNumber: number;
      inlineComments: number;
    }
  >();
  const mappedCases = new Set<string>();
  for (const mapping of snapshot.mappings) {
    const run = runData.get(mapping.evaluationRunId);
    if (!run || run.receipt.outcome.status !== 'completed') continue;
    const normalizedRepository = mapping.repository.trim().toLowerCase();
    const reviewKey = JSON.stringify([
      mapping.evaluationRunId,
      normalizedRepository,
      mapping.pullRequestNumber,
    ]);
    const review = reviews.get(reviewKey) ?? {
      groupKey: groupIdentity(run.receipt.corpusDigest, run.configuration),
      repository: normalizedRepository,
      pullRequestNumber: mapping.pullRequestNumber,
      inlineComments: 0,
    };
    reviews.set(reviewKey, review);
    const key = caseIdentity(mapping.evaluationRunId, mapping.caseId);
    const result = run.receipt.results.find((item) => item.caseId === mapping.caseId);
    if (!result || mappedCases.has(key)) continue;
    mappedCases.add(key);
    review.inlineComments += result.inlineComments;
  }

  // Step 2: aggregate per-review totals by (group, normalized repo, PR) across runs.
  const pullRequestsByGroup = new Map<
    string,
    Map<
      string,
      {
        repository: string;
        pullRequestNumber: number;
        distinctReviews: number;
        totalInlineComments: number;
        minInlineCommentsPerReview: number;
        maxInlineCommentsPerReview: number;
      }
    >
  >();
  for (const review of reviews.values()) {
    const groupPullRequests = pullRequestsByGroup.get(review.groupKey) ?? new Map();
    const prKey = JSON.stringify([review.repository, review.pullRequestNumber]);
    const existing = groupPullRequests.get(prKey);
    if (!existing) {
      groupPullRequests.set(prKey, {
        repository: review.repository,
        pullRequestNumber: review.pullRequestNumber,
        distinctReviews: 1,
        totalInlineComments: review.inlineComments,
        minInlineCommentsPerReview: review.inlineComments,
        maxInlineCommentsPerReview: review.inlineComments,
      });
    } else {
      existing.distinctReviews += 1;
      existing.totalInlineComments += review.inlineComments;
      if (review.inlineComments < existing.minInlineCommentsPerReview) {
        existing.minInlineCommentsPerReview = review.inlineComments;
      }
      if (review.inlineComments > existing.maxInlineCommentsPerReview) {
        existing.maxInlineCommentsPerReview = review.inlineComments;
      }
    }
    pullRequestsByGroup.set(review.groupKey, groupPullRequests);
  }

  return {
    version: 1,
    groups: base.groups.map((group) => {
      if (!group.inlineCommentCoverage.complete) {
        return {
          ...group,
          repeatInlineVolume: null,
          repeatInlineVolumeStatus: 'not_measured' as const,
        };
      }

      const key = groupIdentity(group.corpusDigest, group.configuration);
      const groupPullRequests = pullRequestsByGroup.get(key);
      const pullRequests: PresetRepeatInlineVolumePullRequest[] = [
        ...(groupPullRequests?.values() ?? []),
      ]
        .map((pr) => ({
          repository: pr.repository,
          pullRequestNumber: pr.pullRequestNumber,
          distinctReviews: pr.distinctReviews,
          repeated: pr.distinctReviews > 1,
          totalInlineComments: pr.totalInlineComments,
          minInlineCommentsPerReview: pr.minInlineCommentsPerReview,
          maxInlineCommentsPerReview: pr.maxInlineCommentsPerReview,
        }))
        .sort(
          (a, b) =>
            compareStrings(a.repository, b.repository) || a.pullRequestNumber - b.pullRequestNumber,
        );

      let singleReviewPullRequests = 0;
      let repeatedPullRequests = 0;
      let totalReviews = 0;
      let totalInlineComments = 0;
      for (const pr of pullRequests) {
        if (pr.repeated) {
          repeatedPullRequests += 1;
        } else {
          singleReviewPullRequests += 1;
        }
        totalReviews += pr.distinctReviews;
        totalInlineComments += pr.totalInlineComments;
      }

      const reconcilesWithMappedReport =
        totalReviews === group.inlineCommentCoverage.distinctPullRequests &&
        totalInlineComments === group.totalInlineComments;

      return {
        ...group,
        repeatInlineVolume: {
          distinctPullRequests: pullRequests.length,
          singleReviewPullRequests,
          repeatedPullRequests,
          totalReviews,
          totalInlineComments,
          reconcilesWithMappedReport,
          pullRequests,
        },
        repeatInlineVolumeStatus: 'measured' as const,
      };
    }),
  };
}
