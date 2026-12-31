import {
  reviewLatencyByPullRequest,
  type ReviewLatencyByPullRequestInput,
  type ReviewLatencyByPullRequestReport,
} from './review-latency-by-pull-request.js';

export interface FirstReviewPrLatencyPercentiles {
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly minMs: number;
  readonly maxMs: number;
}

export interface FirstReviewPrDistributionSummary {
  readonly rankConvention: 'nearest-rank';
  readonly totalPullRequests: number;
  readonly measuredPullRequests: number;
  readonly unobservedPullRequests: number;
  readonly pendingPullRequests: number;
  readonly failedPullRequests: number;
  readonly latePullRequests: number;
  readonly missingAdmissionPullRequests: number;
  readonly unresolvedMappingCount: number;
  readonly durationsMs: number[];
  readonly percentilesMs: FirstReviewPrLatencyPercentiles | null;
}

export interface FirstReviewPrDistributionReport extends Omit<
  ReviewLatencyByPullRequestReport,
  'groups'
> {
  readonly groups: Array<
    ReviewLatencyByPullRequestReport['groups'][number] & {
      readonly pullRequestDistribution: FirstReviewPrDistributionSummary;
    }
  >;
}

/**
 * Nearest-rank percentile over a non-empty, ascending-sorted array of durations:
 * `sorted[Math.ceil((percentile / 100) * n) - 1]`. Matches the nearest-rank
 * convention used for p95 in `@ctr/core` (`cost-per-pr.ts`).
 */
function nearestRank(sorted: readonly number[], percentile: number): number {
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1),
  );
  return sorted[index]!;
}

/**
 * Private offline helper that summarizes PR-level first-review latency
 * percentiles per versioned `(corpusDigest, agent, agentVersion, preset,
 * presetVersion, model, modelVersion)` group using `reviewLatencyByPullRequest`.
 *
 * Each mapped `(repository, pullRequestNumber)` contributes at most one
 * duration: the earliest eligible verified publication selected by
 * `reviewLatencyByPullRequest` (keeping its existing tie break). Unobserved,
 * pending, failed, late, missing-admission, and unresolved-mapping evidence is
 * returned alongside the distribution so missing observations cannot appear
 * as fast reviews. No pass threshold is applied.
 */
export function firstReviewPrDistribution(
  input: ReviewLatencyByPullRequestInput,
): FirstReviewPrDistributionReport {
  const baseReport = reviewLatencyByPullRequest(input);

  return {
    ...baseReport,
    groups: baseReport.groups.map((group) => {
      const durationsMs: number[] = [];
      let pendingPullRequests = 0;
      let failedPullRequests = 0;
      let latePullRequests = 0;
      let missingAdmissionPullRequests = 0;

      for (const pr of group.pullRequestLatency) {
        if (pr.earliestVerifiedReview !== null) {
          durationsMs.push(pr.earliestVerifiedReview.durationMs);
        }
        if (pr.pending > 0) pendingPullRequests++;
        if (pr.failed > 0) failedPullRequests++;
        if (pr.late > 0) latePullRequests++;
        if (pr.missingAdmissionCount > 0) missingAdmissionPullRequests++;
      }

      durationsMs.sort((a, b) => a - b);
      const totalPullRequests = group.pullRequestLatency.length;
      const measuredPullRequests = durationsMs.length;
      const unobservedPullRequests = totalPullRequests - measuredPullRequests;
      const percentilesMs: FirstReviewPrLatencyPercentiles | null =
        measuredPullRequests === 0
          ? null
          : {
              p50Ms: nearestRank(durationsMs, 50),
              p95Ms: nearestRank(durationsMs, 95),
              p99Ms: nearestRank(durationsMs, 99),
              minMs: durationsMs[0]!,
              maxMs: durationsMs[measuredPullRequests - 1]!,
            };

      return {
        ...group,
        pullRequestDistribution: {
          rankConvention: 'nearest-rank',
          totalPullRequests,
          measuredPullRequests,
          unobservedPullRequests,
          pendingPullRequests,
          failedPullRequests,
          latePullRequests,
          missingAdmissionPullRequests,
          unresolvedMappingCount: group.unresolvedMappingCount,
          durationsMs,
          percentilesMs,
        },
      };
    }),
  };
}
