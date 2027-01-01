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

export interface PresetRepositoryWeightingReport {
  readonly version: 1;
  readonly groups: Array<
    Omit<Group, 'pullRequests'> & {
      readonly repositories: Array<
        Counts & {
          readonly repository: string;
          readonly precision: number | null;
          readonly recall: number | null;
        }
      >;
      readonly repositoryMetrics: {
        readonly pooled: { readonly precision: number | null; readonly recall: number | null };
        readonly equalRepositoryMean: {
          readonly precision: number | null;
          readonly recall: number | null;
        };
        readonly eligibleRepositories: { readonly precision: number; readonly recall: number };
      };
    }
  >;
}

const rate = (tp: number, denominator: number) => (denominator ? tp / denominator : null);

/** Adds repository-pooled rates and equal-weight repository means to the mapped PR report. */
export function presetRepositoryWeightingReport(
  input: PresetPrFindingRatesInput,
): PresetRepositoryWeightingReport {
  const report = presetPrFindingRatesReport(input);
  return {
    version: 1,
    groups: report.groups.map(({ pullRequests, ...group }) => {
      const repositories = new Map<string, Counts>();
      for (const pr of pullRequests) {
        const repository = pr.repository.trim().toLowerCase();
        const counts = repositories.get(repository) ?? {
          completedCases: 0,
          truePositives: 0,
          falsePositives: 0,
          falseNegatives: 0,
        };
        counts.completedCases += pr.completedCases;
        counts.truePositives += pr.truePositives;
        counts.falsePositives += pr.falsePositives;
        counts.falseNegatives += pr.falseNegatives;
        repositories.set(repository, counts);
      }
      const rows = [...repositories]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([repository, counts]) => ({
          repository,
          ...counts,
          precision: rate(counts.truePositives, counts.truePositives + counts.falsePositives),
          recall: rate(counts.truePositives, counts.truePositives + counts.falseNegatives),
        }));
      const mean = (key: 'precision' | 'recall') => {
        const eligible = rows.flatMap((row) => (row[key] === null ? [] : [row[key]!]));
        return {
          value: eligible.length
            ? eligible.reduce((sum, value) => sum + value, 0) / eligible.length
            : null,
          count: eligible.length,
        };
      };
      const precision = mean('precision');
      const recall = mean('recall');
      const tp = rows.reduce((sum, row) => sum + row.truePositives, 0);
      const fp = rows.reduce((sum, row) => sum + row.falsePositives, 0);
      const fn = rows.reduce((sum, row) => sum + row.falseNegatives, 0);
      return {
        ...group,
        repositories: rows,
        repositoryMetrics: {
          pooled: { precision: rate(tp, tp + fp), recall: rate(tp, tp + fn) },
          equalRepositoryMean: { precision: precision.value, recall: recall.value },
          eligibleRepositories: { precision: precision.count, recall: recall.count },
        },
      };
    }),
  };
}
