import {
  baselineCostEvidenceReport,
  type BaselineCostEvidenceInput,
} from './baseline-cost-evidence.js';
import {
  presetPairedQualityShift,
  type PresetPairedQualityShiftInput,
} from './preset-paired-quality-shift.js';

export interface MatchedReviewCostsInput extends PresetPairedQualityShiftInput {
  readonly observations: BaselineCostEvidenceInput['observations'];
}

export interface MatchedReviewCostsReport {
  readonly version: 1;
  readonly left: PresetPairedQualityShiftInput['left'];
  readonly right: PresetPairedQualityShiftInput['right'];
  readonly pairedPullRequests: readonly {
    readonly repository: string;
    readonly pullRequestNumber: number;
    readonly completedCases: number;
    readonly costCoverage: {
      readonly leftObservedCases: number;
      readonly rightObservedCases: number;
      readonly complete: boolean;
    };
    readonly leftActualMicros: number | null;
    readonly rightActualMicros: number | null;
    readonly differenceActualMicros: number | null;
  }[];
  readonly costMean: {
    readonly denominator: number;
    readonly leftActualMicros: number | null;
    readonly rightActualMicros: number | null;
    readonly differenceActualMicros: number | null;
  };
}

const prKey = (repository: string, number: number) =>
  JSON.stringify([repository.trim().toLowerCase(), number]);
const caseKey = (runId: string, caseId: string) => JSON.stringify([runId, caseId]);
const groupKey = (
  corpusDigest: string,
  c: PresetPairedQualityShiftInput['left']['configuration'],
) =>
  JSON.stringify([
    corpusDigest,
    c.agent,
    c.agentVersion,
    c.preset,
    c.presetVersion,
    c.model,
    c.modelVersion,
  ]);

/** Compare actual observed cost across the exact PR cohort selected by paired quality. */
export function matchedReviewCostsReport(input: MatchedReviewCostsInput): MatchedReviewCostsReport {
  const evaluations = [...input.evaluations];
  const mappings = [...input.mappings];
  const observations = [...input.observations];
  const stable = { ...input, evaluations, mappings, observations };
  const quality = presetPairedQualityShift(stable);
  // Reuse the established validation path before joining observations to the cohort.
  baselineCostEvidenceReport({ evaluations, mappings, observations });

  const runConfigurations = new Map(
    evaluations.map(({ receipt, configuration }) => [
      receipt.runId,
      {
        corpusDigest: receipt.corpusDigest,
        configuration,
      },
    ]),
  );
  const selectedRuns = (selector: PresetPairedQualityShiftInput['left']) =>
    new Set(
      [...runConfigurations]
        .filter(
          ([, group]) =>
            groupKey(group.corpusDigest, group.configuration) ===
            groupKey(selector.corpusDigest, selector.configuration),
        )
        .map(([runId]) => runId),
    );
  const leftRuns = selectedRuns(input.left);
  const rightRuns = selectedRuns(input.right);
  const mappedCases = new Map<string, Set<string>>();
  for (const mapping of mappings) {
    const key = prKey(mapping.repository, mapping.pullRequestNumber);
    const cases = mappedCases.get(key) ?? new Set<string>();
    cases.add(caseKey(mapping.evaluationRunId, mapping.caseId));
    mappedCases.set(key, cases);
  }
  const observed = new Map<string, number>();
  for (const observation of observations)
    observed.set(
      caseKey(observation.evaluationRunId, observation.caseId),
      observation.actualMicros,
    );

  let leftTotal = 0;
  let rightTotal = 0;
  let denominator = 0;
  const pairedPullRequests = quality.pairedPullRequests.map((pr) => {
    const key = prKey(pr.repository, pr.pullRequestNumber);
    const caseIds = mappedCases.get(key) ?? new Set<string>();
    const sideCost = (runs: ReadonlySet<string>) => {
      const selected = [...caseIds].filter((id) => runs.has(JSON.parse(id)[0] as string));
      let total = 0;
      let count = 0;
      for (const id of selected) {
        const value = observed.get(id);
        if (value === undefined) continue;
        total += value;
        if (!Number.isSafeInteger(total)) throw new Error('Unsafe matched review cost sum');
        count++;
      }
      return { total, count, expected: selected.length };
    };
    const left = sideCost(leftRuns);
    const right = sideCost(rightRuns);
    const complete =
      left.expected === pr.completedCases &&
      right.expected === pr.completedCases &&
      left.count === pr.completedCases &&
      right.count === pr.completedCases;
    if (complete) {
      leftTotal += left.total;
      rightTotal += right.total;
      if (!Number.isSafeInteger(leftTotal) || !Number.isSafeInteger(rightTotal))
        throw new Error('Unsafe matched review cost sum');
      denominator++;
    }
    return {
      repository: pr.repository,
      pullRequestNumber: pr.pullRequestNumber,
      completedCases: pr.completedCases,
      costCoverage: {
        leftObservedCases: left.count,
        rightObservedCases: right.count,
        complete,
      },
      leftActualMicros: complete ? left.total : null,
      rightActualMicros: complete ? right.total : null,
      differenceActualMicros: complete ? right.total - left.total : null,
    };
  });
  return {
    version: 1,
    left: input.left,
    right: input.right,
    pairedPullRequests,
    costMean: {
      denominator,
      leftActualMicros: denominator ? leftTotal / denominator : null,
      rightActualMicros: denominator ? rightTotal / denominator : null,
      differenceActualMicros: denominator ? (rightTotal - leftTotal) / denominator : null,
    },
  };
}
