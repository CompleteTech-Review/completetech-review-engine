import {
  reviewLatencyByPullRequest,
  type ReviewLatencyByPullRequestInput,
  type ReviewLatencyByPullRequestReport,
  type UnresolvedPullRequestMapping,
} from './review-latency-by-pull-request.js';

export interface FirstReviewDeadlineCoverageRatio {
  readonly numerator: number;
  readonly denominator: number;
  readonly denominatorLabel: 'mappedPullRequests';
  readonly value: number | null;
}

export interface FirstReviewOverlappingCaseCounts {
  readonly pending: number;
  readonly failed: number;
  readonly missingAdmission: number;
  readonly late: number;
}

export interface FirstReviewDeadlineCoverageSummary {
  readonly asOfMs: number;
  readonly deadlineMs: number;
  readonly mappedPullRequests: number;
  readonly withinDeadlinePullRequests: number;
  readonly lateFirstReviewPullRequests: number;
  readonly noVerifiedPublicationPullRequests: number;
  readonly overlappingCaseCounts: FirstReviewOverlappingCaseCounts;
  readonly unresolvedMappingCount: number;
  readonly unresolvedMappings: UnresolvedPullRequestMapping[];
  readonly withinDeadlineRatio: FirstReviewDeadlineCoverageRatio;
  readonly lateFirstReviewRatio: FirstReviewDeadlineCoverageRatio;
  readonly noVerifiedPublicationRatio: FirstReviewDeadlineCoverageRatio;
}

export interface FirstReviewDeadlineCoverageReport extends Omit<
  ReviewLatencyByPullRequestReport,
  'groups'
> {
  readonly groups: Array<
    ReviewLatencyByPullRequestReport['groups'][number] & {
      readonly deadlineCoverage: FirstReviewDeadlineCoverageSummary;
    }
  >;
}

function ratioOverMappedPullRequests(
  numerator: number,
  denominator: number,
): FirstReviewDeadlineCoverageRatio {
  return {
    numerator,
    denominator,
    denominatorLabel: 'mappedPullRequests',
    value: denominator === 0 ? null : numerator / denominator,
  };
}

/**
 * Private offline helper that summarizes how many mapped PRs have a verified
 * first review within the caller-supplied deadline, per versioned
 * `(corpusDigest, agent, agentVersion, preset, presetVersion, model,
 * modelVersion)` group produced by `reviewLatencyByPullRequest`.
 *
 * Uses each PR's canonical `earliestVerifiedReview` and its `late` flag
 * without recomputing durations, changing tie breaks, reading live timestamps,
 * or setting a service target. Mapped PRs are partitioned mutually exclusively
 * into `withinDeadlinePullRequests`, `lateFirstReviewPullRequests`, and
 * `noVerifiedPublicationPullRequests`. Case-level `pending`, `failed`,
 * `missingAdmission`, and `late` counts are preserved separately in
 * `overlappingCaseCounts` because they may overlap on the same PR and are not
 * distinct PR counts. Unresolved mappings are reported separately and excluded
 * from all ratio denominators.
 */
export function firstReviewDeadlineCoverage(
  input: ReviewLatencyByPullRequestInput,
): FirstReviewDeadlineCoverageReport {
  const baseReport = reviewLatencyByPullRequest(input);

  return {
    ...baseReport,
    groups: baseReport.groups.map((group) => {
      let withinDeadlinePullRequests = 0;
      let lateFirstReviewPullRequests = 0;
      let noVerifiedPublicationPullRequests = 0;
      let pending = 0;
      let failed = 0;
      let missingAdmission = 0;
      let late = 0;

      for (const pr of group.pullRequestLatency) {
        if (pr.earliestVerifiedReview === null) {
          noVerifiedPublicationPullRequests++;
        } else if (pr.earliestVerifiedReview.late) {
          lateFirstReviewPullRequests++;
        } else {
          withinDeadlinePullRequests++;
        }

        pending += pr.pending;
        failed += pr.failed;
        missingAdmission += pr.missingAdmissionCount;
        late += pr.late;
      }

      const mappedPullRequests = group.pullRequestLatency.length;

      return {
        ...group,
        deadlineCoverage: {
          asOfMs: input.asOfMs,
          deadlineMs: input.deadlineMs,
          mappedPullRequests,
          withinDeadlinePullRequests,
          lateFirstReviewPullRequests,
          noVerifiedPublicationPullRequests,
          overlappingCaseCounts: {
            pending,
            failed,
            missingAdmission,
            late,
          },
          unresolvedMappingCount: group.unresolvedMappingCount,
          unresolvedMappings: group.unresolvedMappings,
          withinDeadlineRatio: ratioOverMappedPullRequests(
            withinDeadlinePullRequests,
            mappedPullRequests,
          ),
          lateFirstReviewRatio: ratioOverMappedPullRequests(
            lateFirstReviewPullRequests,
            mappedPullRequests,
          ),
          noVerifiedPublicationRatio: ratioOverMappedPullRequests(
            noVerifiedPublicationPullRequests,
            mappedPullRequests,
          ),
        },
      };
    }),
  };
}
