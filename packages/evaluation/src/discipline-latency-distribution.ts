import {
  disciplineFirstReview,
  type DisciplineFirstReviewInput,
  type DisciplineFirstReviewReport,
} from './discipline-first-review.js';
import type {
  FirstReviewPrDistributionSummary,
  FirstReviewPrLatencyPercentiles,
} from './first-review-pr-distribution.js';

export type DisciplineLatencyDistributionInput = DisciplineFirstReviewInput;

export type DisciplineLatencyDistributionGroup = DisciplineFirstReviewReport['groups'][number] & {
  readonly pullRequestDistribution: FirstReviewPrDistributionSummary;
};

export interface DisciplineLatencyDistributionReport extends Omit<
  DisciplineFirstReviewReport,
  'groups'
> {
  readonly groups: DisciplineLatencyDistributionGroup[];
}

export type { FirstReviewPrDistributionSummary, FirstReviewPrLatencyPercentiles };

/**
 * Nearest-rank percentile over a non-empty, ascending-sorted array of durations:
 * `sorted[Math.ceil((percentile / 100) * n) - 1]`. Matches `firstReviewPrDistribution`
 * and `@ctr/core` (`cost-per-pr.ts`).
 */
function nearestRank(sorted: readonly number[], percentile: number): number {
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1),
  );
  return sorted[index]!;
}

function summarizePullRequestDistribution(
  group: DisciplineFirstReviewReport['groups'][number],
): FirstReviewPrDistributionSummary {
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
  };
}

/**
 * Private offline helper that summarizes PR-level nearest-rank first-review
 * latency percentiles per versioned `(corpusDigest, agent, agentVersion,
 * preset, presetVersion, model, modelVersion)` group and discipline using the
 * validated PR rows returned by `disciplineFirstReview`.
 *
 * Within each versioned group and discipline, each mapped `(repository,
 * pullRequestNumber)` contributes at most one duration from
 * `earliestVerifiedReview.durationMs` with the same inclusion rules as
 * `firstReviewPrDistribution`. Missing mapping, unresolved mapping, missing
 * admission, pending, late, and failed evidence stays visible alongside the
 * measured denominator. No pass threshold is applied and no production baseline
 * is claimed.
 */
export function disciplineLatencyDistribution(
  input: DisciplineLatencyDistributionInput,
): DisciplineLatencyDistributionReport {
  const baseReport = disciplineFirstReview(input);

  return {
    version: baseReport.version,
    groups: baseReport.groups.map((group) => ({
      ...group,
      pullRequestDistribution: summarizePullRequestDistribution(group),
    })),
  };
}
