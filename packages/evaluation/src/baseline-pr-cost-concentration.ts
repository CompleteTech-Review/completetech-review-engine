import {
  baselineCostEvidenceReport,
  type BaselineCostEvidenceInput,
} from './baseline-cost-evidence.js';

export interface BaselinePrCostConcentrationBucket {
  readonly pullRequests: number;
  readonly reviews: number;
  readonly actualMicros: number;
}

export interface BaselinePrCostConcentration {
  readonly singleReviewPrs: BaselinePrCostConcentrationBucket;
  readonly repeatReviewPrs: BaselinePrCostConcentrationBucket;
  readonly totalActualMicros: number;
}

export interface BaselinePrCostConcentrationReport {
  readonly version: 1;
  readonly groups: readonly {
    readonly corpusDigest: string;
    readonly configuration: BaselineCostEvidenceInput['evaluations'][number]['configuration'];
    readonly costCoverage: ReturnType<
      typeof baselineCostEvidenceReport
    >['groups'][number]['costCoverage'];
    readonly costPerPr: ReturnType<
      typeof baselineCostEvidenceReport
    >['groups'][number]['costPerPr'];
    readonly costConcentration: BaselinePrCostConcentration | null;
  }[];
}

const identity = (runId: string, caseId: string) => JSON.stringify([runId, caseId]);
const groupIdentity = (
  corpusDigest: string,
  configuration: BaselineCostEvidenceInput['evaluations'][number]['configuration'],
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

/** Project validated baseline cost evidence into one-run and repeat-run PR totals. */
export function baselinePrCostConcentration(
  input: BaselineCostEvidenceInput,
): BaselinePrCostConcentrationReport {
  const baseline = baselineCostEvidenceReport(input);
  const mappings = new Map(
    input.mappings.map((mapping) => [identity(mapping.evaluationRunId, mapping.caseId), mapping]),
  );
  const evaluations = new Map<string, BaselineCostEvidenceInput['evaluations'][number]>();
  for (const evaluation of input.evaluations) {
    if (!evaluations.has(evaluation.receipt.runId))
      evaluations.set(evaluation.receipt.runId, evaluation);
  }

  const buckets = new Map<string, Map<string, { reviewIds: Set<string>; actualMicros: number }>>();
  for (const observation of input.observations) {
    const evaluation = evaluations.get(observation.evaluationRunId);
    if (!evaluation) continue;
    const mapping = mappings.get(identity(observation.evaluationRunId, observation.caseId));
    if (!mapping) continue;
    const key = groupIdentity(evaluation.receipt.corpusDigest, evaluation.configuration);
    let prs = buckets.get(key);
    if (!prs) buckets.set(key, (prs = new Map()));
    const prKey = `${mapping.repository.toLowerCase()}#${mapping.pullRequestNumber}`;
    let pr = prs.get(prKey);
    if (!pr) prs.set(prKey, (pr = { reviewIds: new Set(), actualMicros: 0 }));
    if (pr.reviewIds.has(observation.reviewRunId.trim())) continue;
    pr.reviewIds.add(observation.reviewRunId.trim());
    pr.actualMicros += observation.actualMicros;
    if (!Number.isSafeInteger(pr.actualMicros)) throw new Error('Cost concentration overflow');
  }

  return {
    version: 1,
    groups: baseline.groups.map((group) => {
      if (!group.costCoverage.complete || !group.costPerPr) {
        return {
          corpusDigest: group.corpusDigest,
          configuration: group.configuration,
          costCoverage: group.costCoverage,
          costPerPr: group.costPerPr,
          costConcentration: null,
        };
      }
      const prs = buckets.get(groupIdentity(group.corpusDigest, group.configuration)) ?? new Map();
      const single = { pullRequests: 0, reviews: 0, actualMicros: 0 };
      const repeat = { pullRequests: 0, reviews: 0, actualMicros: 0 };
      for (const pr of prs.values()) {
        const bucket = pr.reviewIds.size === 1 ? single : repeat;
        bucket.pullRequests++;
        bucket.reviews += pr.reviewIds.size;
        bucket.actualMicros += pr.actualMicros;
        if (!Number.isSafeInteger(bucket.actualMicros))
          throw new Error('Cost concentration overflow');
      }
      const totalActualMicros = single.actualMicros + repeat.actualMicros;
      if (
        !Number.isSafeInteger(totalActualMicros) ||
        totalActualMicros !== group.costPerPr.totalActualMicros ||
        single.pullRequests + repeat.pullRequests !== group.costPerPr.pullRequests ||
        single.reviews + repeat.reviews !== group.costPerPr.runs
      )
        throw new Error('Cost concentration does not reconcile to baseline total');
      return {
        corpusDigest: group.corpusDigest,
        configuration: group.configuration,
        costCoverage: group.costCoverage,
        costPerPr: group.costPerPr,
        costConcentration: {
          singleReviewPrs: single,
          repeatReviewPrs: repeat,
          totalActualMicros,
        },
      };
    }),
  };
}
