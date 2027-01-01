import {
  baselineCostEvidenceReport,
  type BaselineCostEvidenceInput,
} from './baseline-cost-evidence.js';

export interface CostComponentMeasure {
  /** Sum of values that were supplied; omitted values are excluded. */
  readonly totalMicros: number;
  readonly observedCases: number;
  readonly expectedCases: number;
  readonly complete: boolean;
}

export interface MappedReviewCost {
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly actualMicros: number;
  readonly actualCases: number;
  readonly committed: CostComponentMeasure;
  readonly reserved: CostComponentMeasure;
}

export interface BaselineCostComponentsReport {
  readonly version: 1;
  readonly groups: Array<{
    readonly corpusDigest: string;
    readonly configuration: BaselineCostEvidenceInput['evaluations'][number]['configuration'];
    readonly costPerPr: ReturnType<
      typeof baselineCostEvidenceReport
    >['groups'][number]['costPerPr'];
    readonly reviews: MappedReviewCost[];
    readonly committed: CostComponentMeasure;
    readonly reserved: CostComponentMeasure;
  }>;
}

function addChecked(left: number, right: number): number {
  const total = left + right;
  if (!Number.isSafeInteger(total))
    throw new Error('Cost component total exceeds safe integer range');
  return total;
}

function measure(
  totalMicros: number,
  observedCases: number,
  expectedCases: number,
): CostComponentMeasure {
  return { totalMicros, observedCases, expectedCases, complete: observedCases === expectedCases };
}

/** Report optional committed and reserved amounts without treating omission as zero evidence. */
export function baselineCostComponentsReport(
  input: BaselineCostEvidenceInput,
): BaselineCostComponentsReport {
  const evidence = baselineCostEvidenceReport(input);
  const groups = evidence.groups.map((group) => {
    const groupRuns = new Set(
      input.evaluations
        .filter(
          ({ receipt, configuration }) =>
            receipt.corpusDigest === group.corpusDigest &&
            JSON.stringify(configuration) === JSON.stringify(group.configuration),
        )
        .map(({ receipt }) => receipt.runId),
    );
    const groupMappings = input.mappings.filter((mapping) =>
      groupRuns.has(mapping.evaluationRunId),
    );
    const expected = group.costCoverage.completedCases;
    const reviewBuckets = new Map<
      string,
      {
        repository: string;
        pullRequestNumber: number;
        actualMicros: number;
        actualCases: number;
        committedMicros: number;
        committedCases: number;
        reservedMicros: number;
        reservedCases: number;
      }
    >();
    for (const observation of input.observations) {
      if (!groupRuns.has(observation.evaluationRunId)) continue;
      const mapping = groupMappings.find(
        (candidate) =>
          candidate.evaluationRunId === observation.evaluationRunId &&
          candidate.caseId === observation.caseId,
      );
      if (!mapping) continue;
      const key = `${mapping.repository.toLowerCase()}#${mapping.pullRequestNumber}`;
      let bucket = reviewBuckets.get(key);
      if (!bucket) {
        bucket = {
          repository: mapping.repository,
          pullRequestNumber: mapping.pullRequestNumber,
          actualMicros: 0,
          actualCases: 0,
          committedMicros: 0,
          committedCases: 0,
          reservedMicros: 0,
          reservedCases: 0,
        };
        reviewBuckets.set(key, bucket);
      }
      bucket.actualMicros = addChecked(bucket.actualMicros, observation.actualMicros);
      bucket.actualCases++;
      if (observation.committedMicros !== undefined) {
        bucket.committedMicros = addChecked(bucket.committedMicros, observation.committedMicros);
        bucket.committedCases++;
      }
      if (observation.reservedMicros !== undefined) {
        bucket.reservedMicros = addChecked(bucket.reservedMicros, observation.reservedMicros);
        bucket.reservedCases++;
      }
    }
    const reviews = [...reviewBuckets.values()]
      .sort(
        (a, b) =>
          a.repository.toLowerCase().localeCompare(b.repository.toLowerCase()) ||
          a.pullRequestNumber - b.pullRequestNumber,
      )
      .map((bucket) => ({
        repository: bucket.repository,
        pullRequestNumber: bucket.pullRequestNumber,
        actualMicros: bucket.actualMicros,
        actualCases: bucket.actualCases,
        committed: measure(bucket.committedMicros, bucket.committedCases, bucket.actualCases),
        reserved: measure(bucket.reservedMicros, bucket.reservedCases, bucket.actualCases),
      }));
    let committedMicros = 0;
    let reservedMicros = 0;
    let committedCases = 0;
    let reservedCases = 0;
    for (const review of reviews) {
      committedMicros = addChecked(committedMicros, review.committed.totalMicros);
      reservedMicros = addChecked(reservedMicros, review.reserved.totalMicros);
      committedCases += review.committed.observedCases;
      reservedCases += review.reserved.observedCases;
    }
    const actualTotal = reviews.reduce(
      (total, review) => addChecked(total, review.actualMicros),
      0,
    );
    if (group.costPerPr && actualTotal !== group.costPerPr.totalActualMicros)
      throw new Error('Mapped review actual costs do not reconcile with cost-per-PR calculator');
    return {
      corpusDigest: group.corpusDigest,
      configuration: group.configuration,
      costPerPr: group.costPerPr,
      reviews,
      committed: measure(committedMicros, committedCases, expected),
      reserved: measure(reservedMicros, reservedCases, expected),
    };
  });
  return { version: 1, groups };
}
