import {
  presetPrFindingRatesReport,
  type PresetPrFindingRatesInput,
  type PresetPrFindingRatesReport,
} from './preset-pr-finding-rates.js';

type FindingGroup = PresetPrFindingRatesReport['groups'][number];

export interface PresetPrMacroRate {
  readonly eligiblePullRequests: number;
  readonly excludedZeroDenominatorPullRequests: number;
  readonly arithmeticMean: number | null;
  readonly pooledRate: number | null;
}

export interface PresetPrMacroQualityReport {
  readonly version: 1;
  readonly groups: Array<
    FindingGroup & {
      macroQuality: {
        precision: PresetPrMacroRate;
        recall: PresetPrMacroRate;
      };
    }
  >;
}

function summarizeRate(
  pullRequests: FindingGroup['pullRequests'],
  metric: 'precision' | 'recall',
): PresetPrMacroRate {
  const eligible = pullRequests.filter((row) => row[metric] !== null);
  const truePositives = pullRequests.reduce((sum, row) => sum + row.truePositives, 0);
  const denominator = pullRequests.reduce(
    (sum, row) =>
      sum + row.truePositives + row[metric === 'precision' ? 'falsePositives' : 'falseNegatives'],
    0,
  );

  return {
    eligiblePullRequests: eligible.length,
    excludedZeroDenominatorPullRequests: pullRequests.length - eligible.length,
    arithmeticMean:
      eligible.length === 0
        ? null
        : eligible.reduce((sum, row) => sum + row[metric]!, 0) / eligible.length,
    pooledRate: denominator === 0 ? null : truePositives / denominator,
  };
}

/** Compare the unweighted mean of defined PR rates with mapped-count pooled rates. */
export function presetPrMacroQualityReport(
  input: PresetPrFindingRatesInput,
): PresetPrMacroQualityReport {
  const report = presetPrFindingRatesReport(input);
  return {
    version: report.version,
    groups: report.groups.map((group) => ({
      ...group,
      macroQuality: {
        precision: summarizeRate(group.pullRequests, 'precision'),
        recall: summarizeRate(group.pullRequests, 'recall'),
      },
    })),
  };
}
