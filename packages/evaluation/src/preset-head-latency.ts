import type { EvaluationReceipt } from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from './baseline-cost-evidence.js';
import type {
  SyntheticReviewAdmission,
  VerifiedReviewPublication,
} from './first-review-preset-evidence.js';
import type { GroupedReceiptInput } from './grouped-receipt-report.js';
import {
  reviewLatencyByPullRequest,
  type PullRequestEarliestVerifiedReview,
  type PullRequestLatencySummary,
  type ReviewLatencyByPullRequestInput,
  type ReviewLatencyByPullRequestReport,
} from './review-latency-by-pull-request.js';

export interface PullRequestHeadLatencySummary {
  readonly headDigest: string;
  readonly caseCount: number;
  readonly observedCases: number;
  readonly pending: number;
  readonly failed: number;
  readonly late: number;
  readonly missingAdmissionCount: number;
  readonly earliestVerifiedReview: PullRequestEarliestVerifiedReview | null;
}

export interface PullRequestLatencyWithHeads extends PullRequestLatencySummary {
  readonly headLatency: PullRequestHeadLatencySummary[];
}

export interface PresetHeadLatencyReport extends Omit<ReviewLatencyByPullRequestReport, 'groups'> {
  readonly groups: Array<
    Omit<ReviewLatencyByPullRequestReport['groups'][number], 'pullRequestLatency'> & {
      readonly pullRequestLatency: PullRequestLatencyWithHeads[];
    }
  >;
}

type Binding = Pick<
  SyntheticReviewAdmission,
  'runId' | 'caseId' | 'corpusDigest' | 'configurationDigest' | 'headDigest'
>;

const caseIdentity = (runId: string, caseId: string) => JSON.stringify([runId, caseId]);
const bindingIdentity = (v: Binding) =>
  JSON.stringify([v.runId, v.caseId, v.corpusDigest, v.configurationDigest, v.headDigest]);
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
  JSON.stringify([repository, pullRequestNumber]);

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compareEarliestReview = (
  a: PullRequestEarliestVerifiedReview,
  b: PullRequestEarliestVerifiedReview,
): number =>
  a.publishedAtMs - b.publishedAtMs ||
  a.admittedAtMs - b.admittedAtMs ||
  compareStrings(a.runId, b.runId) ||
  compareStrings(a.caseId, b.caseId) ||
  compareStrings(a.headDigest, b.headDigest) ||
  compareStrings(a.receiptId, b.receiptId);

interface MutableHeadBucket {
  headDigest: string;
  caseCount: number;
  observedCases: number;
  pending: number;
  failed: number;
  late: number;
  missingAdmissionCount: number;
  earliestVerifiedReview: PullRequestEarliestVerifiedReview | null;
}

/**
 * Private offline helper that adds a reviewed-head latency breakdown within
 * each mapped pull request alongside `reviewLatencyByPullRequest`. All input
 * validation and overall case/PR results are delegated to and preserved from
 * `reviewLatencyByPullRequest`. Performs no I/O, never estimates latency from
 * execution `elapsedMs`, and never pairs timestamps across different heads.
 */
export function presetHeadLatency(input: ReviewLatencyByPullRequestInput): PresetHeadLatencyReport {
  const baseReport = reviewLatencyByPullRequest(input);

  const runs = new Map<
    string,
    {
      receipt: EvaluationReceipt;
      configuration: GroupedReceiptInput['configuration'];
      groupKey: string;
      caseHeads: Map<string, string>;
    }
  >();
  for (const item of input.receipts) {
    const { receipt, configuration } = item;
    if (runs.has(receipt.runId)) continue;
    const caseHeads = new Map<string, string>();
    if (receipt.outcome.status === 'completed') {
      for (const result of receipt.results) {
        caseHeads.set(result.caseId, result.headDigest);
      }
    }
    runs.set(receipt.runId, {
      receipt,
      configuration,
      groupKey: groupIdentity(receipt.corpusDigest, configuration),
      caseHeads,
    });
  }

  const mappingsByCase = new Map<string, EvaluationCasePullRequestMapping>();
  for (const mapping of input.mappings) {
    mappingsByCase.set(caseIdentity(mapping.evaluationRunId, mapping.caseId), mapping);
  }

  const earliestPubByBinding = new Map<string, VerifiedReviewPublication>();
  for (const p of input.publications) {
    if (p.publishedAtMs > input.asOfMs) continue;
    const bKey = bindingIdentity(p);
    const prior = earliestPubByBinding.get(bKey);
    if (
      !prior ||
      p.publishedAtMs < prior.publishedAtMs ||
      (p.publishedAtMs === prior.publishedAtMs && compareStrings(p.receiptId, prior.receiptId) < 0)
    ) {
      earliestPubByBinding.set(bKey, p);
    }
  }

  const headsByGroupAndPr = new Map<string, Map<string, Map<string, MutableHeadBucket>>>();
  const ensureHeadBucket = (
    groupKey: string,
    repository: string,
    pullRequestNumber: number,
    headDigest: string,
  ): MutableHeadBucket => {
    let prMap = headsByGroupAndPr.get(groupKey);
    if (!prMap) {
      prMap = new Map();
      headsByGroupAndPr.set(groupKey, prMap);
    }
    const prKey = pullRequestIdentity(repository, pullRequestNumber);
    let headMap = prMap.get(prKey);
    if (!headMap) {
      headMap = new Map();
      prMap.set(prKey, headMap);
    }
    let bucket = headMap.get(headDigest);
    if (!bucket) {
      bucket = {
        headDigest,
        caseCount: 0,
        observedCases: 0,
        pending: 0,
        failed: 0,
        late: 0,
        missingAdmissionCount: 0,
        earliestVerifiedReview: null,
      };
      headMap.set(headDigest, bucket);
    }
    return bucket;
  };

  const admittedCases = new Set<string>();
  for (const admission of input.admissions) {
    const run = runs.get(admission.runId);
    if (!run || run.receipt.outcome.status !== 'completed') continue;
    const cKey = caseIdentity(admission.runId, admission.caseId);
    admittedCases.add(cKey);
    const mapping = mappingsByCase.get(cKey);
    if (!mapping) continue;

    const bucket = ensureHeadBucket(
      run.groupKey,
      mapping.repository,
      mapping.pullRequestNumber,
      admission.headDigest,
    );
    bucket.caseCount++;
    const earliestPub = earliestPubByBinding.get(bindingIdentity(admission));
    if (earliestPub) {
      const durationMs = earliestPub.publishedAtMs - admission.admittedAtMs;
      const late = durationMs > input.deadlineMs;
      bucket.observedCases++;
      if (late) bucket.late++;
      const candidate: PullRequestEarliestVerifiedReview = {
        runId: admission.runId,
        caseId: admission.caseId,
        headDigest: admission.headDigest,
        receiptId: earliestPub.receiptId,
        admittedAtMs: admission.admittedAtMs,
        publishedAtMs: earliestPub.publishedAtMs,
        durationMs,
        late,
      };
      if (
        !bucket.earliestVerifiedReview ||
        compareEarliestReview(candidate, bucket.earliestVerifiedReview) < 0
      ) {
        bucket.earliestVerifiedReview = candidate;
      }
    } else {
      if (admission.failedAtMs !== null && admission.failedAtMs <= input.asOfMs) {
        bucket.failed++;
      } else {
        bucket.pending++;
      }
      if (input.asOfMs - admission.admittedAtMs > input.deadlineMs) {
        bucket.late++;
      }
    }
  }

  for (const [cKey, mapping] of mappingsByCase) {
    if (admittedCases.has(cKey)) continue;
    const run = runs.get(mapping.evaluationRunId);
    if (!run || run.receipt.outcome.status !== 'completed') continue;
    const headDigest = run.caseHeads.get(mapping.caseId);
    if (headDigest === undefined) continue;
    const bucket = ensureHeadBucket(
      run.groupKey,
      mapping.repository,
      mapping.pullRequestNumber,
      headDigest,
    );
    bucket.missingAdmissionCount++;
  }

  return {
    ...baseReport,
    groups: baseReport.groups.map((group) => {
      const gKey = groupIdentity(group.corpusDigest, group.configuration);
      const prMap = headsByGroupAndPr.get(gKey);
      const pullRequestLatency: PullRequestLatencyWithHeads[] = group.pullRequestLatency.map(
        (pr) => {
          const headMap = prMap?.get(pullRequestIdentity(pr.repository, pr.pullRequestNumber));
          const headLatency: PullRequestHeadLatencySummary[] = headMap
            ? [...headMap.values()]
                .sort((a, b) => compareStrings(a.headDigest, b.headDigest))
                .map((b) => ({
                  headDigest: b.headDigest,
                  caseCount: b.caseCount,
                  observedCases: b.observedCases,
                  pending: b.pending,
                  failed: b.failed,
                  late: b.late,
                  missingAdmissionCount: b.missingAdmissionCount,
                  earliestVerifiedReview: b.earliestVerifiedReview,
                }))
            : [];
          return {
            ...pr,
            headLatency,
          };
        },
      );
      return {
        ...group,
        pullRequestLatency,
      };
    }),
  };
}
