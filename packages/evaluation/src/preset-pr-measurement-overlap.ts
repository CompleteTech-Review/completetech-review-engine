import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
import { isProxy } from 'node:util/types';
import {
  baselineCostEvidenceReport,
  type EvaluationCaseCostObservation,
  type EvaluationCasePullRequestMapping,
} from './baseline-cost-evidence.js';
import type {
  SyntheticReviewAdmission,
  VerifiedReviewPublication,
} from './first-review-preset-evidence.js';
import { reviewLatencyByPullRequest } from './review-latency-by-pull-request.js';
import type { GroupedReceiptInput } from './grouped-receipt-report.js';

export interface PresetPrMeasurementOverlapInput {
  readonly evaluations: readonly GroupedReceiptInput[];
  readonly mappings: readonly EvaluationCasePullRequestMapping[];
  readonly observations: readonly EvaluationCaseCostObservation[];
  readonly admissions: readonly SyntheticReviewAdmission[];
  readonly publications: readonly VerifiedReviewPublication[];
  readonly asOfMs: number;
  readonly deadlineMs: number;
}

export interface PresetPrMeasurementOverlapReport {
  readonly version: 1;
  readonly groups: readonly {
    readonly corpusDigest: string;
    readonly configuration: GroupedReceiptInput['configuration'];
    readonly pullRequests: {
      readonly both: number;
      readonly costOnly: number;
      readonly latencyOnly: number;
      readonly neither: number;
    };
    readonly incompleteMappingCount: number;
    readonly incompleteCostCoverage: boolean;
    readonly pullRequestMeasurements: readonly {
      readonly repository: string;
      readonly pullRequestNumber: number;
      readonly costMeasured: boolean;
      readonly latencyMeasured: boolean;
    }[];
  }[];
}

const groupKey = (corpusDigest: string, c: GroupedReceiptInput['configuration']) =>
  JSON.stringify([
    corpusDigest,
    c.agent,
    c.agentVersion,
    c.preset,
    c.presetVersion,
    c.model,
    c.modelVersion,
  ]);
const normalizeRepository = (repository: string) => repository.toLowerCase();
const prKey = (repository: string, number: number) =>
  JSON.stringify([normalizeRepository(repository), number]);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function snapshotRows<T>(value: unknown): T[] {
  if (
    !Array.isArray(value) ||
    isProxy(value) ||
    value.length > 10000 ||
    Object.getOwnPropertyNames(value).length !== value.length + 1 ||
    Object.keys(value).length !== value.length ||
    Object.keys(value).some((key, index) => key !== String(index)) ||
    Reflect.ownKeys(value).some((key) => typeof key !== 'string')
  )
    throw new Error('Invalid preset PR measurement overlap input');
  return value.map((_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor))
      throw new Error('Invalid preset PR measurement overlap input');
    evaluationDocumentDigest(descriptor.value);
    return JSON.parse(JSON.stringify(descriptor.value)) as T;
  });
}

/** Compare cost and verified first-review measurements over one cloned offline snapshot. */
export function presetPrMeasurementOverlap(
  input: PresetPrMeasurementOverlapInput,
): PresetPrMeasurementOverlapReport {
  const inputKeys = [
    'evaluations',
    'mappings',
    'observations',
    'admissions',
    'publications',
    'asOfMs',
    'deadlineMs',
  ];
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    isProxy(input) ||
    Object.getPrototypeOf(input) !== Object.prototype ||
    Object.keys(input).length !== inputKeys.length ||
    Object.keys(input).some((key) => !inputKeys.includes(key)) ||
    Object.getOwnPropertyNames(input).length !== inputKeys.length ||
    Reflect.ownKeys(input).some((key) => typeof key !== 'string') ||
    inputKeys.some((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      return !descriptor || !descriptor.enumerable || !('value' in descriptor);
    }) ||
    !Number.isSafeInteger(input.asOfMs) ||
    input.asOfMs < 0 ||
    !Number.isSafeInteger(input.deadlineMs) ||
    input.deadlineMs < 0
  )
    throw new Error('Invalid preset PR measurement overlap input');
  const evaluations = snapshotRows<GroupedReceiptInput>(input.evaluations);
  const mappings = snapshotRows<EvaluationCasePullRequestMapping>(input.mappings);
  const observations = snapshotRows<EvaluationCaseCostObservation>(input.observations);
  const admissions = snapshotRows<SyntheticReviewAdmission>(input.admissions);
  const publications = snapshotRows<VerifiedReviewPublication>(input.publications);
  const cost = baselineCostEvidenceReport({ evaluations, mappings, observations });
  const latency = reviewLatencyByPullRequest({
    receipts: evaluations,
    mappings,
    admissions,
    publications,
    asOfMs: input.asOfMs,
    deadlineMs: input.deadlineMs,
  });
  const latencyGroups = new Map(
    latency.groups.map((group) => [groupKey(group.corpusDigest, group.configuration), group]),
  );
  const runById = new Map<
    string,
    { receipt: EvaluationReceipt; configuration: GroupedReceiptInput['configuration'] }
  >();
  for (const evaluation of evaluations) {
    if (!runById.has(evaluation.receipt.runId)) runById.set(evaluation.receipt.runId, evaluation);
  }

  return {
    version: 1,
    groups: cost.groups.map((group) => {
      const key = groupKey(group.corpusDigest, group.configuration);
      const reviewGroup = latencyGroups.get(key);
      if (!reviewGroup) throw new Error('Inconsistent preset group coverage');
      const universe = new Map<string, { repository: string; pullRequestNumber: number }>();
      for (const mapping of mappings) {
        const run = runById.get(mapping.evaluationRunId);
        if (run && groupKey(run.receipt.corpusDigest, run.configuration) === key) {
          universe.set(prKey(mapping.repository, mapping.pullRequestNumber), {
            repository: normalizeRepository(mapping.repository),
            pullRequestNumber: mapping.pullRequestNumber,
          });
        }
      }
      const expectedCostCases = new Map<string, number>();
      const observedCostCases = new Map<string, number>();
      const observedCaseKeys = new Set(
        observations.map((observation) =>
          JSON.stringify([observation.evaluationRunId, observation.caseId]),
        ),
      );
      for (const mapping of mappings) {
        const run = runById.get(mapping.evaluationRunId);
        if (!run || groupKey(run.receipt.corpusDigest, run.configuration) !== key) continue;
        const identity = prKey(mapping.repository, mapping.pullRequestNumber);
        expectedCostCases.set(identity, (expectedCostCases.get(identity) ?? 0) + 1);
        if (observedCaseKeys.has(JSON.stringify([mapping.evaluationRunId, mapping.caseId]))) {
          observedCostCases.set(identity, (observedCostCases.get(identity) ?? 0) + 1);
        }
      }
      const costPrs = new Set(
        [...expectedCostCases]
          .filter(
            ([identity, expected]) => expected > 0 && observedCostCases.get(identity) === expected,
          )
          .map(([identity]) => identity),
      );
      const latencyPrs = new Set(
        reviewGroup.pullRequestLatency
          .filter((row) => row.observedCases > 0)
          .map((row) => prKey(row.repository, row.pullRequestNumber)),
      );
      const pullRequestMeasurements = [...universe.entries()]
        .sort(([a], [b]) => compare(a, b))
        .map(([identity, pr]) => ({
          ...pr,
          costMeasured: costPrs.has(identity),
          latencyMeasured: latencyPrs.has(identity),
        }));
      return {
        corpusDigest: group.corpusDigest,
        configuration: group.configuration,
        pullRequests: {
          both: pullRequestMeasurements.filter((row) => row.costMeasured && row.latencyMeasured)
            .length,
          costOnly: pullRequestMeasurements.filter(
            (row) => row.costMeasured && !row.latencyMeasured,
          ).length,
          latencyOnly: pullRequestMeasurements.filter(
            (row) => !row.costMeasured && row.latencyMeasured,
          ).length,
          neither: pullRequestMeasurements.filter(
            (row) => !row.costMeasured && !row.latencyMeasured,
          ).length,
        },
        incompleteMappingCount: Math.max(
          0,
          group.costCoverage.completedCases - group.costCoverage.mappedCases,
        ),
        incompleteCostCoverage: !group.costCoverage.complete,
        pullRequestMeasurements,
      };
    }),
  };
}
