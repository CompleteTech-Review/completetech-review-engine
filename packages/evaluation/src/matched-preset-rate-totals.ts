import {
  presetPairedQualityShift,
  type PresetPairedQualityShiftInput,
  type PresetPairedQualityShiftReport,
} from './preset-paired-quality-shift.js';

type Configuration = PresetPairedQualityShiftInput['left']['configuration'];
type Counts = {
  completedCases: number;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
};
type Rates = Counts & { precision: number | null; recall: number | null };

export type MatchedPresetRateTotalsInput = PresetPairedQualityShiftInput;

export interface MatchedPresetRateTotalsReport {
  readonly version: 1;
  readonly left: { readonly corpusDigest: string; readonly configuration: Configuration };
  readonly right: { readonly corpusDigest: string; readonly configuration: Configuration };
  readonly pairedPullRequestCount: number;
  readonly pairedCaseCount: number;
  readonly leftTotals: Rates;
  readonly rightTotals: Rates;
  readonly excludedPullRequests: PresetPairedQualityShiftReport['excludedPullRequests'];
  readonly unmapped: PresetPairedQualityShiftReport['unmapped'];
}

const emptyCounts = (): Counts => ({
  completedCases: 0,
  truePositives: 0,
  falsePositives: 0,
  falseNegatives: 0,
});

function withRates(counts: Counts): Rates {
  const precisionDenominator = counts.truePositives + counts.falsePositives;
  const recallDenominator = counts.truePositives + counts.falseNegatives;
  return {
    ...counts,
    precision: precisionDenominator ? counts.truePositives / precisionDenominator : null,
    recall: recallDenominator ? counts.truePositives / recallDenominator : null,
  };
}

/** Pool finding counts across PRs matched by the paired quality shift report. */
export function matchedPresetRateTotals(
  input: MatchedPresetRateTotalsInput,
): MatchedPresetRateTotalsReport {
  const paired = presetPairedQualityShift(input);
  const left = emptyCounts();
  const right = emptyCounts();
  for (const row of paired.pairedPullRequests) {
    left.completedCases += row.left.completedCases;
    left.truePositives += row.left.truePositives;
    left.falsePositives += row.left.falsePositives;
    left.falseNegatives += row.left.falseNegatives;
    right.completedCases += row.right.completedCases;
    right.truePositives += row.right.truePositives;
    right.falsePositives += row.right.falsePositives;
    right.falseNegatives += row.right.falseNegatives;
  }
  return {
    version: 1,
    left: paired.left,
    right: paired.right,
    pairedPullRequestCount: paired.pairedPullRequests.length,
    pairedCaseCount: left.completedCases,
    leftTotals: withRates(left),
    rightTotals: withRates(right),
    excludedPullRequests: paired.excludedPullRequests,
    unmapped: paired.unmapped,
  };
}
