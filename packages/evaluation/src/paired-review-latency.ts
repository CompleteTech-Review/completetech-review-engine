import { evaluationDocumentDigest } from '@ctr/db';
import { isProxy } from 'node:util/types';
import type { GroupedReceiptInput } from './grouped-receipt-report.js';
import {
  reviewLatencyByPullRequest,
  type PullRequestEarliestVerifiedReview,
  type PullRequestLatencySummary,
  type ReviewLatencyByPullRequestInput,
  type ReviewLatencyByPullRequestReport,
  type UnresolvedPullRequestMapping,
} from './review-latency-by-pull-request.js';

export interface PairedReviewLatencyGroupSelector {
  readonly corpusDigest: string;
  readonly configuration: GroupedReceiptInput['configuration'];
}

export interface PairedReviewLatencyInput extends ReviewLatencyByPullRequestInput {
  readonly left: PairedReviewLatencyGroupSelector;
  readonly right: PairedReviewLatencyGroupSelector;
}

export type UnobservedPullRequestStatus =
  'measured' | 'pending' | 'failed' | 'pending_and_failed' | 'missing_admission';

export interface PairedPullRequestLatency {
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly headDigest: string;
  readonly leftDurationMs: number;
  readonly rightDurationMs: number;
  /** Signed difference: `rightDurationMs - leftDurationMs` (negative means right is faster). */
  readonly deltaMs: number;
  readonly left: PullRequestEarliestVerifiedReview;
  readonly right: PullRequestEarliestVerifiedReview;
}

export interface MismatchedHeadPullRequestLatency {
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly leftHeadDigest: string;
  readonly rightHeadDigest: string;
  readonly left: PullRequestEarliestVerifiedReview;
  readonly right: PullRequestEarliestVerifiedReview;
}

export interface MissingSidePullRequestLatency {
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly missingSide: 'left' | 'right';
  readonly presentSummary: PullRequestLatencySummary;
}

export interface UnobservedPairedPullRequestLatency {
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly leftStatus: UnobservedPullRequestStatus;
  readonly rightStatus: UnobservedPullRequestStatus;
  readonly left: PullRequestLatencySummary;
  readonly right: PullRequestLatencySummary;
}

export interface PairedReviewLatencySideEvidence {
  readonly totalPullRequests: number;
  readonly measuredPullRequests: number;
  readonly pendingPullRequests: number;
  readonly failedPullRequests: number;
  readonly latePullRequests: number;
  readonly missingAdmissionPullRequests: number;
  readonly unresolvedMappingCount: number;
  readonly unresolvedMappings: readonly UnresolvedPullRequestMapping[];
  readonly missingAdmissionCount: number;
  readonly firstReview: ReviewLatencyByPullRequestReport['groups'][number]['firstReview'];
  readonly timeToFirstReview: ReviewLatencyByPullRequestReport['groups'][number]['timeToFirstReview'];
  readonly timeToFirstReviewStatus: ReviewLatencyByPullRequestReport['groups'][number]['timeToFirstReviewStatus'];
}

export interface PairedReviewLatencySideSummary {
  readonly corpusDigest: string;
  readonly configuration: GroupedReceiptInput['configuration'];
  readonly evidence: PairedReviewLatencySideEvidence;
}

export interface PairedReviewLatencyCounts {
  readonly paired: number;
  readonly mismatchedHeads: number;
  readonly missingLeft: number;
  readonly missingRight: number;
  readonly unobserved: number;
}

export interface PairedReviewLatencyReport {
  readonly version: 1;
  readonly asOfMs: number;
  readonly deadlineMs: number;
  readonly left: PairedReviewLatencySideSummary;
  readonly right: PairedReviewLatencySideSummary;
  readonly counts: PairedReviewLatencyCounts;
  readonly paired: readonly PairedPullRequestLatency[];
  readonly mismatchedHeads: readonly MismatchedHeadPullRequestLatency[];
  readonly missingSides: readonly MissingSidePullRequestLatency[];
  readonly unobservedPullRequests: readonly UnobservedPairedPullRequestLatency[];
}

const groupIdentity = (corpusDigest: string, configuration: GroupedReceiptInput['configuration']) =>
  JSON.stringify([
    corpusDigest,
    configuration.agent,
    configuration.agentVersion,
    configuration.preset,
    configuration.presetVersion,
    configuration.model,
    configuration.modelVersion,
  ]);

const pullRequestIdentity = (repository: string, pullRequestNumber: number) =>
  JSON.stringify([repository.toLowerCase(), pullRequestNumber]);

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function assertPlainDataObject(
  value: unknown,
  expectedKeys: readonly string[],
): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || isProxy(value)) {
    throw new Error('Invalid paired review latency input');
  }
  const keys = Object.keys(value);
  if (
    Object.getPrototypeOf(value) !== Object.prototype ||
    keys.length !== expectedKeys.length ||
    keys.some((key) => !expectedKeys.includes(key)) ||
    Object.getOwnPropertyNames(value).length !== keys.length ||
    Reflect.ownKeys(value).some((key) => typeof key !== 'string')
  ) {
    throw new Error('Invalid paired review latency input');
  }
  for (const key of expectedKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      throw new Error('Invalid paired review latency input');
    }
  }
}

function classifySideStatus(summary: PullRequestLatencySummary): UnobservedPullRequestStatus {
  if (summary.earliestVerifiedReview !== null) return 'measured';
  if (summary.pending > 0 && summary.failed > 0) return 'pending_and_failed';
  if (summary.pending > 0) return 'pending';
  if (summary.failed > 0) return 'failed';
  return 'missing_admission';
}

function buildSideEvidence(
  group: ReviewLatencyByPullRequestReport['groups'][number],
): PairedReviewLatencySideEvidence {
  let measuredPullRequests = 0;
  let pendingPullRequests = 0;
  let failedPullRequests = 0;
  let latePullRequests = 0;
  let missingAdmissionPullRequests = 0;

  for (const pr of group.pullRequestLatency) {
    if (pr.earliestVerifiedReview !== null) measuredPullRequests++;
    if (pr.pending > 0) pendingPullRequests++;
    if (pr.failed > 0) failedPullRequests++;
    if (pr.late > 0) latePullRequests++;
    if (pr.missingAdmissionCount > 0) missingAdmissionPullRequests++;
  }

  return {
    totalPullRequests: group.pullRequestLatency.length,
    measuredPullRequests,
    pendingPullRequests,
    failedPullRequests,
    latePullRequests,
    missingAdmissionPullRequests,
    unresolvedMappingCount: group.unresolvedMappingCount,
    unresolvedMappings: group.unresolvedMappings,
    missingAdmissionCount: group.missingAdmissionCount,
    firstReview: group.firstReview,
    timeToFirstReview: group.timeToFirstReview,
    timeToFirstReviewStatus: group.timeToFirstReviewStatus,
  };
}

function selectGroup(
  report: ReviewLatencyByPullRequestReport,
  selector: PairedReviewLatencyGroupSelector,
): ReviewLatencyByPullRequestReport['groups'][number] {
  const key = groupIdentity(selector.corpusDigest, selector.configuration);
  const matches = report.groups.filter(
    (group) => groupIdentity(group.corpusDigest, group.configuration) === key,
  );
  if (matches.length !== 1) {
    throw new Error('Each paired group must select exactly one report group');
  }
  return matches[0]!;
}

/**
 * Private offline helper that pairs PR-level first-review latency observations
 * between two explicit versioned groups on the same corpus over
 * `reviewLatencyByPullRequest`.
 *
 * Measured observations are paired by normalized repository, pull-request
 * number, and matching reviewed `headDigest`. Each paired entry retains both
 * durations and the signed difference `rightDurationMs - leftDurationMs`.
 * Mismatched heads, missing sides, and pending, failed, or missing-admission
 * evidence are reported separately using the existing report's distinctions,
 * without substituting `asOfMs` for a missing publication. All inputs are
 * caller supplied; no thresholds or storage are added.
 */
export function pairedReviewLatency(input: PairedReviewLatencyInput): PairedReviewLatencyReport {
  assertPlainDataObject(input, [
    'receipts',
    'admissions',
    'publications',
    'asOfMs',
    'deadlineMs',
    'mappings',
    'left',
    'right',
  ]);
  assertPlainDataObject(input.left, ['corpusDigest', 'configuration']);
  assertPlainDataObject(input.right, ['corpusDigest', 'configuration']);
  evaluationDocumentDigest(input.left);
  evaluationDocumentDigest(input.right);

  if (
    typeof input.left.corpusDigest !== 'string' ||
    input.left.corpusDigest.length === 0 ||
    input.left.corpusDigest !== input.right.corpusDigest
  ) {
    throw new Error('Paired groups must share the same corpusDigest');
  }

  const baseReport = reviewLatencyByPullRequest({
    receipts: input.receipts,
    admissions: input.admissions,
    publications: input.publications,
    asOfMs: input.asOfMs,
    deadlineMs: input.deadlineMs,
    mappings: input.mappings,
  });

  const leftGroup = selectGroup(baseReport, input.left);
  const rightGroup = selectGroup(baseReport, input.right);

  if (
    groupIdentity(leftGroup.corpusDigest, leftGroup.configuration) ===
    groupIdentity(rightGroup.corpusDigest, rightGroup.configuration)
  ) {
    throw new Error('Paired groups must be distinct versioned groups');
  }

  const leftByPr = new Map<string, PullRequestLatencySummary>();
  for (const pr of leftGroup.pullRequestLatency) {
    leftByPr.set(pullRequestIdentity(pr.repository, pr.pullRequestNumber), pr);
  }
  const rightByPr = new Map<string, PullRequestLatencySummary>();
  for (const pr of rightGroup.pullRequestLatency) {
    rightByPr.set(pullRequestIdentity(pr.repository, pr.pullRequestNumber), pr);
  }

  const allPrs = [...new Set([...leftByPr.keys(), ...rightByPr.keys()])]
    .map((key) => {
      const leftPr = leftByPr.get(key) ?? null;
      const rightPr = rightByPr.get(key) ?? null;
      const representative = (leftPr ?? rightPr)!;
      return {
        repository: representative.repository.toLowerCase(),
        pullRequestNumber: representative.pullRequestNumber,
        leftPr,
        rightPr,
      };
    })
    .sort(
      (a, b) =>
        compareStrings(a.repository, b.repository) || a.pullRequestNumber - b.pullRequestNumber,
    );

  const paired: PairedPullRequestLatency[] = [];
  const mismatchedHeads: MismatchedHeadPullRequestLatency[] = [];
  const missingSides: MissingSidePullRequestLatency[] = [];
  const unobservedPullRequests: UnobservedPairedPullRequestLatency[] = [];
  let missingLeft = 0;
  let missingRight = 0;

  for (const { repository, pullRequestNumber, leftPr, rightPr } of allPrs) {
    if (leftPr === null && rightPr !== null) {
      missingLeft++;
      missingSides.push({
        repository,
        pullRequestNumber,
        missingSide: 'left',
        presentSummary: rightPr,
      });
      continue;
    }
    if (rightPr === null && leftPr !== null) {
      missingRight++;
      missingSides.push({
        repository,
        pullRequestNumber,
        missingSide: 'right',
        presentSummary: leftPr,
      });
      continue;
    }
    if (leftPr === null || rightPr === null) continue;

    const leftEarliest = leftPr.earliestVerifiedReview;
    const rightEarliest = rightPr.earliestVerifiedReview;
    if (leftEarliest !== null && rightEarliest !== null) {
      if (leftEarliest.headDigest === rightEarliest.headDigest) {
        paired.push({
          repository,
          pullRequestNumber,
          headDigest: leftEarliest.headDigest,
          leftDurationMs: leftEarliest.durationMs,
          rightDurationMs: rightEarliest.durationMs,
          deltaMs: rightEarliest.durationMs - leftEarliest.durationMs,
          left: leftEarliest,
          right: rightEarliest,
        });
      } else {
        mismatchedHeads.push({
          repository,
          pullRequestNumber,
          leftHeadDigest: leftEarliest.headDigest,
          rightHeadDigest: rightEarliest.headDigest,
          left: leftEarliest,
          right: rightEarliest,
        });
      }
      continue;
    }

    unobservedPullRequests.push({
      repository,
      pullRequestNumber,
      leftStatus: classifySideStatus(leftPr),
      rightStatus: classifySideStatus(rightPr),
      left: leftPr,
      right: rightPr,
    });
  }

  return {
    version: 1,
    asOfMs: input.asOfMs,
    deadlineMs: input.deadlineMs,
    left: {
      corpusDigest: leftGroup.corpusDigest,
      configuration: leftGroup.configuration,
      evidence: buildSideEvidence(leftGroup),
    },
    right: {
      corpusDigest: rightGroup.corpusDigest,
      configuration: rightGroup.configuration,
      evidence: buildSideEvidence(rightGroup),
    },
    counts: {
      paired: paired.length,
      mismatchedHeads: mismatchedHeads.length,
      missingLeft,
      missingRight,
      unobserved: unobservedPullRequests.length,
    },
    paired,
    mismatchedHeads,
    missingSides,
    unobservedPullRequests,
  };
}
