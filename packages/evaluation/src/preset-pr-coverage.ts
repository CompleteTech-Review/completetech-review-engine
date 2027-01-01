import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
import { isProxy } from 'node:util/types';
import {
  baselineCostEvidenceReport,
  type BaselineCostEvidenceReport,
  type EvaluationCaseCostObservation,
  type EvaluationCasePullRequestMapping,
} from './baseline-cost-evidence.js';
import type { GroupedReceiptInput } from './grouped-receipt-report.js';
import {
  reviewLatencyByPullRequest,
  type PullRequestLatencySummary,
  type ReviewLatencyByPullRequestReport,
} from './review-latency-by-pull-request.js';
import type {
  SyntheticReviewAdmission,
  VerifiedReviewPublication,
} from './first-review-preset-evidence.js';

export interface PresetPrCoverageInput {
  readonly evaluations: readonly GroupedReceiptInput[];
  readonly mappings: readonly EvaluationCasePullRequestMapping[];
  readonly observations: readonly EvaluationCaseCostObservation[];
  readonly admissions: readonly SyntheticReviewAdmission[];
  readonly publications: readonly VerifiedReviewPublication[];
  readonly asOfMs: number;
  readonly deadlineMs: number;
}

export type PullRequestCostStatus = 'zero' | 'positive' | 'incomplete' | 'absent';

export interface PresetPullRequestCoverage {
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly caseCount: number;
  readonly observedCostCases: number;
  readonly totalActualMicros: number | null;
  readonly costStatus: PullRequestCostStatus;
  readonly hasActualCost: boolean;
  readonly admittedCases: number;
  readonly verifiedFirstReviewCases: number;
  readonly pending: number;
  readonly failed: number;
  readonly late: number;
  readonly missingAdmissionCount: number;
  readonly hasVerifiedFirstReview: boolean;
  readonly earliestVerifiedReview: PullRequestLatencySummary['earliestVerifiedReview'];
  readonly completePairedCoverage: boolean;
}

export interface MissingCaseMapping {
  readonly runId: string;
  readonly caseId: string;
}

export interface PresetPrCoverageSummary {
  readonly mappedPullRequests: number;
  readonly pullRequestsWithActualCost: number;
  readonly pullRequestsWithZeroCost: number;
  readonly pullRequestsWithAbsentCost: number;
  readonly pullRequestsWithIncompleteCost: number;
  readonly pullRequestsWithVerifiedFirstReview: number;
  readonly pairedPullRequests: number;
  readonly complete: boolean;
  readonly missingMappingCount: number;
  readonly missingMappings: MissingCaseMapping[];
}

export interface PresetPrCoverageGroup extends Pick<
  BaselineCostEvidenceReport['groups'][number],
  | 'corpusDigest'
  | 'configuration'
  | 'configurationDigests'
  | 'completedRuns'
  | 'completedCases'
  | 'incompleteRuns'
  | 'metrics'
  | 'costCoverage'
  | 'costPerPr'
  | 'costPerPrStatus'
> {
  readonly missingAdmissionCount: ReviewLatencyByPullRequestReport['groups'][number]['missingAdmissionCount'];
  readonly firstReview: ReviewLatencyByPullRequestReport['groups'][number]['firstReview'];
  readonly unresolvedMappingCount: ReviewLatencyByPullRequestReport['groups'][number]['unresolvedMappingCount'];
  readonly unresolvedMappings: ReviewLatencyByPullRequestReport['groups'][number]['unresolvedMappings'];
  readonly prCoverage: PresetPrCoverageSummary;
  readonly pullRequests: PresetPullRequestCoverage[];
}

export interface PresetPrCoverageReport {
  readonly version: 1;
  readonly groups: PresetPrCoverageGroup[];
}

const INPUT_KEYS = [
  'evaluations',
  'mappings',
  'observations',
  'admissions',
  'publications',
  'asOfMs',
  'deadlineMs',
] as const;

const safeTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const caseIdentity = (runId: string, caseId: string) => JSON.stringify([runId, caseId]);
const pullRequestIdentity = (repository: string, pullRequestNumber: number) =>
  JSON.stringify([repository, pullRequestNumber]);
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

function assertPlainDataObject(
  value: unknown,
  expectedKeys: readonly string[],
): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || isProxy(value)) {
    throw new Error('Invalid preset PR coverage input');
  }
  const keys = Object.keys(value);
  if (
    Object.getPrototypeOf(value) !== Object.prototype ||
    keys.length !== expectedKeys.length ||
    keys.some((key) => !expectedKeys.includes(key)) ||
    Object.getOwnPropertyNames(value).length !== keys.length ||
    Reflect.ownKeys(value).some((key) => typeof key !== 'string')
  ) {
    throw new Error('Invalid preset PR coverage input');
  }
  for (const key of expectedKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      throw new Error('Invalid preset PR coverage input');
    }
  }
}

function snapshotRows<T>(rows: unknown): T[] {
  if (
    !Array.isArray(rows) ||
    isProxy(rows) ||
    Object.getOwnPropertyNames(rows).length !== rows.length + 1 ||
    Object.keys(rows).length !== rows.length ||
    Object.keys(rows).some((key, index) => key !== String(index)) ||
    Reflect.ownKeys(rows).some((key) => typeof key !== 'string')
  ) {
    throw new Error('Invalid preset PR coverage input');
  }

  const snapshot: T[] = [];
  for (let index = 0; index < rows.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(rows, String(index));
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      throw new Error('Invalid preset PR coverage input');
    }
    evaluationDocumentDigest(descriptor.value);
    snapshot.push(JSON.parse(JSON.stringify(descriptor.value)) as T);
  }
  return snapshot;
}

interface MutablePrCostBucket {
  repository: string;
  pullRequestNumber: number;
  caseCount: number;
  observedCostCases: number;
  sumActualMicros: number;
}

/**
 * Private offline helper that shows which distinct repository and pull-request
 * pairs have both actual cost evidence and a verified first review within each
 * exact corpus and versioned agent/preset/model group. All inputs are validated
 * and snapshotted once before calling `baselineCostEvidenceReport` and
 * `reviewLatencyByPullRequest`. Performs no I/O, publication, or thresholding.
 */
export function presetPrCoverageReport(input: PresetPrCoverageInput): PresetPrCoverageReport {
  assertPlainDataObject(input, INPUT_KEYS);
  const raw = input as unknown as Record<string, unknown>;
  const asOfMs = raw.asOfMs;
  const deadlineMs = raw.deadlineMs;
  if (!safeTime(asOfMs) || !safeTime(deadlineMs)) {
    throw new Error('Invalid preset PR coverage input');
  }
  evaluationDocumentDigest({ asOfMs, deadlineMs });

  const evaluations = snapshotRows<GroupedReceiptInput>(raw.evaluations);
  const mappings = snapshotRows<EvaluationCasePullRequestMapping>(raw.mappings);
  const observations = snapshotRows<EvaluationCaseCostObservation>(raw.observations);
  const admissions = snapshotRows<SyntheticReviewAdmission>(raw.admissions);
  const publications = snapshotRows<VerifiedReviewPublication>(raw.publications);

  const costReport = baselineCostEvidenceReport({
    evaluations,
    mappings,
    observations,
  });
  const latencyReport = reviewLatencyByPullRequest({
    receipts: evaluations,
    admissions,
    publications,
    asOfMs,
    deadlineMs,
    mappings,
  });

  const costGroups = new Map(
    costReport.groups.map((group) => [
      groupIdentity(group.corpusDigest, group.configuration),
      group,
    ]),
  );
  const latencyGroups = new Map(
    latencyReport.groups.map((group) => [
      groupIdentity(group.corpusDigest, group.configuration),
      group,
    ]),
  );
  if (
    costGroups.size !== latencyGroups.size ||
    [...costGroups.keys()].some((key) => !latencyGroups.has(key))
  ) {
    throw new Error('Inconsistent preset group coverage');
  }

  const runs = new Map<string, { receipt: EvaluationReceipt; groupKey: string }>();
  const completedCaseKeys = new Set<string>();
  const completedCasesByGroup = new Map<string, MissingCaseMapping[]>();

  for (const { receipt, configuration } of evaluations) {
    if (runs.has(receipt.runId)) continue;
    const gKey = groupIdentity(receipt.corpusDigest, configuration);
    runs.set(receipt.runId, { receipt, groupKey: gKey });
    if (receipt.outcome.status === 'completed') {
      const list = completedCasesByGroup.get(gKey) ?? [];
      for (const result of receipt.results) {
        completedCaseKeys.add(caseIdentity(receipt.runId, result.caseId));
        list.push({ runId: receipt.runId, caseId: result.caseId });
      }
      completedCasesByGroup.set(gKey, list);
    }
  }

  const mappingsByCase = new Map<string, EvaluationCasePullRequestMapping>();
  const costBucketsByGroup = new Map<string, Map<string, MutablePrCostBucket>>();

  const ensureCostBucket = (
    groupKey: string,
    repository: string,
    pullRequestNumber: number,
  ): MutablePrCostBucket => {
    let groupBuckets = costBucketsByGroup.get(groupKey);
    if (!groupBuckets) {
      groupBuckets = new Map();
      costBucketsByGroup.set(groupKey, groupBuckets);
    }
    const prKey = pullRequestIdentity(repository, pullRequestNumber);
    let bucket = groupBuckets.get(prKey);
    if (!bucket) {
      bucket = {
        repository,
        pullRequestNumber,
        caseCount: 0,
        observedCostCases: 0,
        sumActualMicros: 0,
      };
      groupBuckets.set(prKey, bucket);
    }
    return bucket;
  };

  for (const mapping of mappings) {
    const cKey = caseIdentity(mapping.evaluationRunId, mapping.caseId);
    const run = runs.get(mapping.evaluationRunId);
    if (!run || !completedCaseKeys.has(cKey)) {
      throw new Error('Invalid evaluation case pull-request mapping');
    }
    mappingsByCase.set(cKey, mapping);
    const bucket = ensureCostBucket(run.groupKey, mapping.repository, mapping.pullRequestNumber);
    bucket.caseCount++;
  }

  for (const observation of observations) {
    const cKey = caseIdentity(observation.evaluationRunId, observation.caseId);
    const mapping = mappingsByCase.get(cKey);
    const run = runs.get(observation.evaluationRunId);
    if (!mapping || !run) {
      throw new Error('Invalid or duplicate cost observation identity');
    }
    const bucket = ensureCostBucket(run.groupKey, mapping.repository, mapping.pullRequestNumber);
    bucket.observedCostCases++;
    bucket.sumActualMicros += observation.actualMicros;
  }

  const groups: PresetPrCoverageGroup[] = [...costGroups.entries()].map(([gKey, costGroup]) => {
    const latencyGroup = latencyGroups.get(gKey);
    if (
      !latencyGroup ||
      JSON.stringify(costGroup.configurationDigests) !==
        JSON.stringify(latencyGroup.configurationDigests)
    ) {
      throw new Error('Inconsistent configuration digest coverage');
    }

    const costBuckets = costBucketsByGroup.get(gKey) ?? new Map<string, MutablePrCostBucket>();
    const latencyByPr = new Map(
      latencyGroup.pullRequestLatency.map((entry) => [
        pullRequestIdentity(entry.repository, entry.pullRequestNumber),
        entry,
      ]),
    );

    const allPrKeys = [...new Set([...costBuckets.keys(), ...latencyByPr.keys()])];
    const pullRequests: PresetPullRequestCoverage[] = allPrKeys
      .map((prKey) => {
        const costBucket = costBuckets.get(prKey);
        const latency = latencyByPr.get(prKey);
        const repository = costBucket?.repository ?? latency!.repository;
        const pullRequestNumber = costBucket?.pullRequestNumber ?? latency!.pullRequestNumber;
        const caseCount = costBucket?.caseCount ?? 0;
        const observedCostCases = costBucket?.observedCostCases ?? 0;

        let costStatus: PullRequestCostStatus;
        let totalActualMicros: number | null;
        let hasActualCost: boolean;
        if (observedCostCases === 0) {
          costStatus = 'absent';
          totalActualMicros = null;
          hasActualCost = false;
        } else if (observedCostCases < caseCount) {
          costStatus = 'incomplete';
          totalActualMicros = null;
          hasActualCost = false;
        } else if (costBucket!.sumActualMicros === 0) {
          costStatus = 'zero';
          totalActualMicros = 0;
          hasActualCost = true;
        } else {
          costStatus = 'positive';
          totalActualMicros = costBucket!.sumActualMicros;
          hasActualCost = true;
        }

        const earliestVerifiedReview = latency?.earliestVerifiedReview ?? null;
        const hasVerifiedFirstReview = earliestVerifiedReview !== null;

        return {
          repository,
          pullRequestNumber,
          caseCount,
          observedCostCases,
          totalActualMicros,
          costStatus,
          hasActualCost,
          admittedCases: latency?.caseCount ?? 0,
          verifiedFirstReviewCases: latency?.observedCases ?? 0,
          pending: latency?.pending ?? 0,
          failed: latency?.failed ?? 0,
          late: latency?.late ?? 0,
          missingAdmissionCount: latency?.missingAdmissionCount ?? 0,
          hasVerifiedFirstReview,
          earliestVerifiedReview,
          completePairedCoverage: hasActualCost && hasVerifiedFirstReview,
        };
      })
      .sort(
        (a, b) =>
          compareStrings(a.repository, b.repository) || a.pullRequestNumber - b.pullRequestNumber,
      );

    const missingMappings = (completedCasesByGroup.get(gKey) ?? [])
      .filter((entry) => !mappingsByCase.has(caseIdentity(entry.runId, entry.caseId)))
      .sort((a, b) => compareStrings(a.runId, b.runId) || compareStrings(a.caseId, b.caseId));

    const mappedPullRequests = pullRequests.length;
    const pullRequestsWithActualCost = pullRequests.filter((pr) => pr.hasActualCost).length;
    const pullRequestsWithZeroCost = pullRequests.filter((pr) => pr.costStatus === 'zero').length;
    const pullRequestsWithAbsentCost = pullRequests.filter(
      (pr) => pr.costStatus === 'absent',
    ).length;
    const pullRequestsWithIncompleteCost = pullRequests.filter(
      (pr) => pr.costStatus === 'incomplete',
    ).length;
    const pullRequestsWithVerifiedFirstReview = pullRequests.filter(
      (pr) => pr.hasVerifiedFirstReview,
    ).length;
    const pairedPullRequests = pullRequests.filter((pr) => pr.completePairedCoverage).length;

    return {
      corpusDigest: costGroup.corpusDigest,
      configuration: costGroup.configuration,
      configurationDigests: costGroup.configurationDigests,
      completedRuns: costGroup.completedRuns,
      completedCases: costGroup.completedCases,
      incompleteRuns: costGroup.incompleteRuns,
      metrics: costGroup.metrics,
      costCoverage: costGroup.costCoverage,
      costPerPr: costGroup.costPerPr,
      costPerPrStatus: costGroup.costPerPrStatus,
      missingAdmissionCount: latencyGroup.missingAdmissionCount,
      firstReview: latencyGroup.firstReview,
      unresolvedMappingCount: latencyGroup.unresolvedMappingCount,
      unresolvedMappings: latencyGroup.unresolvedMappings,
      prCoverage: {
        mappedPullRequests,
        pullRequestsWithActualCost,
        pullRequestsWithZeroCost,
        pullRequestsWithAbsentCost,
        pullRequestsWithIncompleteCost,
        pullRequestsWithVerifiedFirstReview,
        pairedPullRequests,
        complete:
          mappedPullRequests > 0 &&
          missingMappings.length === 0 &&
          pairedPullRequests === mappedPullRequests,
        missingMappingCount: missingMappings.length,
        missingMappings,
      },
      pullRequests,
    };
  });

  return {
    version: 1,
    groups,
  };
}
