import {
  presetPrFindingRatesReport,
  type PresetPrFindingRatesInput,
  type PresetPrFindingRatesReport,
} from './preset-pr-finding-rates.js';

type Group = PresetPrFindingRatesReport['groups'][number];
type Counts = Pick<
  Group['unmapped'],
  'completedCases' | 'truePositives' | 'falsePositives' | 'falseNegatives'
>;
type Rates = Counts & { precision: number | null; recall: number | null };

export interface PresetQualityLeaveOnePrOutReport {
  readonly version: 1;
  readonly groups: Array<
    Group & {
      totals: Rates;
      leaveOnePullRequestOut: Array<{
        repository: string;
        pullRequestNumber: number;
        excluded: Counts;
        remaining: Rates;
        precisionShift: number | null;
        recallShift: number | null;
      }>;
    }
  >;
}

function withRates(counts: Counts): Rates {
  const precisionDenominator = counts.truePositives + counts.falsePositives;
  const recallDenominator = counts.truePositives + counts.falseNegatives;
  return {
    ...counts,
    precision: precisionDenominator ? counts.truePositives / precisionDenominator : null,
    recall: recallDenominator ? counts.truePositives / recallDenominator : null,
  };
}

/** Pool each exact preset group and measure the change after removing each repository/PR. */
export function presetQualityLeaveOnePrOut(
  input: PresetPrFindingRatesInput,
): PresetQualityLeaveOnePrOutReport {
  const report = presetPrFindingRatesReport(input);
  return {
    version: 1,
    groups: report.groups.map((group) => {
      const totals = withRates({
        completedCases: group.completedCases,
        truePositives: group.metrics?.truePositives ?? 0,
        falsePositives: group.metrics?.falsePositives ?? 0,
        falseNegatives: group.metrics?.falseNegatives ?? 0,
      });
      const prs = new Map<
        string,
        { repository: string; pullRequestNumber: number; counts: Counts }
      >();
      for (const pr of group.pullRequests) {
        const identity = JSON.stringify([pr.repository, pr.pullRequestNumber]);
        let aggregate = prs.get(identity);
        if (!aggregate) {
          aggregate = {
            repository: pr.repository,
            pullRequestNumber: pr.pullRequestNumber,
            counts: { completedCases: 0, truePositives: 0, falsePositives: 0, falseNegatives: 0 },
          };
          prs.set(identity, aggregate);
        }
        aggregate.counts.completedCases += pr.completedCases;
        aggregate.counts.truePositives += pr.truePositives;
        aggregate.counts.falsePositives += pr.falsePositives;
        aggregate.counts.falseNegatives += pr.falseNegatives;
      }
      const leaveOnePullRequestOut = [...prs.values()]
        .sort(
          (a, b) =>
            a.repository.localeCompare(b.repository) || a.pullRequestNumber - b.pullRequestNumber,
        )
        .map(({ repository, pullRequestNumber, counts: excluded }) => {
          const remaining = withRates({
            completedCases: totals.completedCases - excluded.completedCases,
            truePositives: totals.truePositives - excluded.truePositives,
            falsePositives: totals.falsePositives - excluded.falsePositives,
            falseNegatives: totals.falseNegatives - excluded.falseNegatives,
          });
          return {
            repository,
            pullRequestNumber,
            excluded,
            remaining,
            precisionShift:
              totals.precision === null || remaining.precision === null
                ? null
                : remaining.precision - totals.precision,
            recallShift:
              totals.recall === null || remaining.recall === null
                ? null
                : remaining.recall - totals.recall,
          };
        });
      return { ...group, totals, leaveOnePullRequestOut };
    }),
  };
}
