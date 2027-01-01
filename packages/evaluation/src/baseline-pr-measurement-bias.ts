import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import {
  baselineCostEvidenceReport,
  type BaselineCostEvidenceInput,
  type BaselineCostEvidenceReport,
  type EvaluationCaseCostObservation,
  type EvaluationCasePullRequestMapping,
} from './baseline-cost-evidence.js';
import type { GroupedReceiptInput } from './grouped-receipt-report.js';

export interface BaselineBiasPrecisionCounts {
  readonly completedCases: number;
  readonly observedCases: number;
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly precision: number | null;
  readonly recall: number | null;
  readonly blockingTruePositives: number;
  readonly blockingFalsePositives: number;
  readonly blockingPrecision: number | null;
  readonly cleanCases: number;
  readonly falseBlocks: number;
  readonly falseBlockRate: number | null;
  readonly inlineComments: number;
}

export interface BaselinePrMeasurementBiasPartition extends BaselineBiasPrecisionCounts {
  readonly pullRequests: number;
}

export interface BaselinePrMeasurementBiasGroup {
  readonly corpusDigest: string;
  readonly configuration: BaselineCostEvidenceReport['groups'][number]['configuration'];
  readonly configurationDigests: string[];
  readonly completedRuns: number;
  readonly completedCases: number;
  readonly incompleteRuns: Array<{ runId: string; status: string }>;
  readonly metrics: BaselineCostEvidenceReport['groups'][number]['metrics'];
  readonly costCoverage: BaselineCostEvidenceReport['groups'][number]['costCoverage'];
  readonly costPerPr: BaselineCostEvidenceReport['groups'][number]['costPerPr'];
  readonly costPerPrStatus: 'measured' | 'not_measured';
  readonly partitions: {
    readonly fullyMeasured: BaselinePrMeasurementBiasPartition;
    readonly partiallyMeasured: BaselinePrMeasurementBiasPartition;
    readonly unmeasured: BaselinePrMeasurementBiasPartition;
    readonly unmapped: BaselineBiasPrecisionCounts;
  };
}

export interface BaselinePrMeasurementBiasReport {
  readonly version: 1;
  readonly groups: readonly BaselinePrMeasurementBiasGroup[];
}

const caseIdentity = (runId: string, caseId: string) => JSON.stringify([runId, caseId]);
const prIdentity = (repository: string, pullRequestNumber: number) =>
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

/** Clone and validate dense row arrays before passing them to the baseline report. */
function snapshotRows<T>(rows: readonly T[]): T[] {
  if (!Array.isArray(rows)) throw new Error('Invalid baseline PR measurement bias input');
  const ownKeys = Reflect.ownKeys(rows);
  const keys = Object.keys(rows);
  if (
    ownKeys.length !== rows.length + 1 ||
    keys.length !== rows.length ||
    keys.some((key, index) => key !== String(index))
  )
    throw new Error('Invalid baseline PR measurement bias rows');

  return keys.map((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(rows, key);
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor))
      throw new Error('Invalid baseline PR measurement bias row');
    evaluationDocumentDigest(descriptor.value);
    return JSON.parse(JSON.stringify(descriptor.value)) as T;
  });
}

function poolPrecisionCounts(
  results: readonly EvaluationCaseResult[],
  observedCases: number,
): BaselineBiasPrecisionCounts {
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  let blockingTruePositives = 0;
  let blockingFalsePositives = 0;
  let cleanCases = 0;
  let falseBlocks = 0;
  let inlineComments = 0;

  for (const result of results) {
    truePositives += result.truePositives;
    falsePositives += result.falsePositives;
    falseNegatives += result.falseNegatives;
    blockingTruePositives += result.blockingTruePositives;
    blockingFalsePositives += result.blockingFalsePositives;
    if (result.clean) cleanCases++;
    if (result.falseBlock) falseBlocks++;
    inlineComments += result.inlineComments;
  }

  return {
    completedCases: results.length,
    observedCases,
    truePositives,
    falsePositives,
    falseNegatives,
    precision:
      truePositives + falsePositives > 0 ? truePositives / (truePositives + falsePositives) : null,
    recall:
      truePositives + falseNegatives > 0 ? truePositives / (truePositives + falseNegatives) : null,
    blockingTruePositives,
    blockingFalsePositives,
    blockingPrecision:
      blockingTruePositives + blockingFalsePositives > 0
        ? blockingTruePositives / (blockingTruePositives + blockingFalsePositives)
        : null,
    cleanCases,
    falseBlocks,
    falseBlockRate: cleanCases > 0 ? falseBlocks / cleanCases : null,
    inlineComments,
  };
}

/**
 * Offline companion to baselineCostEvidenceReport that partitions mapped
 * repository and pull-request pairs within each pinned group into fully
 * measured, partially measured, and unmeasured sets based on cost observations,
 * while pooling unmapped completed cases separately.
 */
export function baselinePrMeasurementBias(
  input: BaselineCostEvidenceInput,
): BaselinePrMeasurementBiasReport {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.evaluations) ||
    !Array.isArray(input.mappings) ||
    !Array.isArray(input.observations)
  )
    throw new Error('Invalid baseline PR measurement bias input');

  const evaluations = snapshotRows<GroupedReceiptInput>(input.evaluations);
  const mappings = snapshotRows<EvaluationCasePullRequestMapping>(input.mappings);
  const observations = snapshotRows<EvaluationCaseCostObservation>(input.observations);

  // Delegate receipt, mapping, preset, and observation-identity validation.
  const baseline = baselineCostEvidenceReport({ evaluations, mappings, observations });

  // Deduplicate repeated identical receipts by runId (conflicts already threw).
  const runsById = new Map<
    string,
    { receipt: EvaluationReceipt; configuration: GroupedReceiptInput['configuration'] }
  >();
  for (const evaluation of evaluations) {
    if (!runsById.has(evaluation.receipt.runId)) {
      runsById.set(evaluation.receipt.runId, evaluation);
    }
  }

  const mappingsByCase = new Map<string, EvaluationCasePullRequestMapping>();
  for (const mapping of mappings) {
    mappingsByCase.set(caseIdentity(mapping.evaluationRunId, mapping.caseId), mapping);
  }

  const observedCaseKeys = new Set<string>();
  for (const observation of observations) {
    observedCaseKeys.add(caseIdentity(observation.evaluationRunId, observation.caseId));
  }

  const completedRunsByGroup = new Map<string, EvaluationReceipt[]>();
  for (const group of baseline.groups) {
    completedRunsByGroup.set(groupIdentity(group.corpusDigest, group.configuration), []);
  }
  for (const { receipt, configuration } of runsById.values()) {
    if (receipt.outcome.status !== 'completed') continue;
    const key = groupIdentity(receipt.corpusDigest, configuration);
    completedRunsByGroup.get(key)?.push(receipt);
  }

  return {
    version: 1,
    groups: baseline.groups.map((group) => {
      const key = groupIdentity(group.corpusDigest, group.configuration);
      const receipts = completedRunsByGroup.get(key) ?? [];

      const byPr = new Map<string, { results: EvaluationCaseResult[]; observedCases: number }>();
      const unmappedResults: EvaluationCaseResult[] = [];

      for (const receipt of receipts) {
        for (const result of receipt.results) {
          const cid = caseIdentity(receipt.runId, result.caseId);
          const mapping = mappingsByCase.get(cid);
          if (!mapping) {
            unmappedResults.push(result);
            continue;
          }
          const pid = prIdentity(mapping.repository, mapping.pullRequestNumber);
          let bucket = byPr.get(pid);
          if (!bucket) {
            bucket = { results: [], observedCases: 0 };
            byPr.set(pid, bucket);
          }
          bucket.results.push(result);
          if (observedCaseKeys.has(cid)) bucket.observedCases++;
        }
      }

      let fullPrs = 0;
      const fullResults: EvaluationCaseResult[] = [];
      let fullObserved = 0;

      let partialPrs = 0;
      const partialResults: EvaluationCaseResult[] = [];
      let partialObserved = 0;

      let unmeasuredPrs = 0;
      const unmeasuredResults: EvaluationCaseResult[] = [];

      for (const bucket of byPr.values()) {
        if (bucket.observedCases === bucket.results.length) {
          fullPrs++;
          fullResults.push(...bucket.results);
          fullObserved += bucket.observedCases;
        } else if (bucket.observedCases === 0) {
          unmeasuredPrs++;
          unmeasuredResults.push(...bucket.results);
        } else {
          partialPrs++;
          partialResults.push(...bucket.results);
          partialObserved += bucket.observedCases;
        }
      }

      return {
        corpusDigest: group.corpusDigest,
        configuration: group.configuration,
        configurationDigests: group.configurationDigests,
        completedRuns: group.completedRuns,
        completedCases: group.completedCases,
        incompleteRuns: group.incompleteRuns,
        metrics: group.metrics,
        costCoverage: group.costCoverage,
        costPerPr: group.costPerPr,
        costPerPrStatus: group.costPerPrStatus,
        partitions: {
          fullyMeasured: {
            pullRequests: fullPrs,
            ...poolPrecisionCounts(fullResults, fullObserved),
          },
          partiallyMeasured: {
            pullRequests: partialPrs,
            ...poolPrecisionCounts(partialResults, partialObserved),
          },
          unmeasured: {
            pullRequests: unmeasuredPrs,
            ...poolPrecisionCounts(unmeasuredResults, 0),
          },
          unmapped: poolPrecisionCounts(unmappedResults, 0),
        },
      };
    }),
  };
}
