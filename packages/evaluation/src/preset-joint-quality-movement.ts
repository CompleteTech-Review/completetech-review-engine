import type { PresetPairedQualityShiftReport } from './preset-paired-quality-shift.js';

type Direction = 'improved' | 'unchanged' | 'declined' | 'unavailable';
type Counts = Pick<
  PresetPairedQualityShiftReport['pairedPullRequests'][number]['left'],
  'completedCases' | 'truePositives' | 'falsePositives' | 'falseNegatives'
>;
type PullRequest = PresetPairedQualityShiftReport['pairedPullRequests'][number];

export interface PresetJointQualityMovementReport {
  readonly version: 1;
  readonly left: PresetPairedQualityShiftReport['left'];
  readonly right: PresetPairedQualityShiftReport['right'];
  readonly cells: readonly {
    readonly precision: Direction;
    readonly recall: Direction;
    readonly count: number;
    readonly pullRequests: readonly {
      readonly repository: string;
      readonly pullRequestNumber: number;
      readonly left: Counts;
      readonly right: Counts;
    }[];
  }[];
  readonly pairedPullRequestCount: number;
  readonly reconciliation: {
    readonly pairedPullRequests: number;
    readonly classifiedPullRequests: number;
    readonly cellPullRequests: number;
  };
  readonly excludedPullRequests: PresetPairedQualityShiftReport['excludedPullRequests'];
  readonly unmapped: PresetPairedQualityShiftReport['unmapped'];
}

function compareRate(
  leftNumerator: number,
  leftDenominator: number,
  rightNumerator: number,
  rightDenominator: number,
): Direction {
  if (leftDenominator === 0 || rightDenominator === 0) return 'unavailable';
  const left = BigInt(leftNumerator) * BigInt(rightDenominator);
  const right = BigInt(rightNumerator) * BigInt(leftDenominator);
  return right > left ? 'improved' : right < left ? 'declined' : 'unchanged';
}

const cellKey = (precision: Direction, recall: Direction) => `${precision}:${recall}`;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const counts = (row: PullRequest['left']): Counts => ({
  completedCases: row.completedCases,
  truePositives: row.truePositives,
  falsePositives: row.falsePositives,
  falseNegatives: row.falseNegatives,
});

/** Classify each already-paired PR by both exact precision and recall movement directions. */
export function presetJointQualityMovementReport(
  report: PresetPairedQualityShiftReport,
): PresetJointQualityMovementReport {
  const buckets = new Map<
    string,
    {
      precision: Direction;
      recall: Direction;
      pullRequests: PresetJointQualityMovementReport['cells'][number]['pullRequests'][number][];
    }
  >();
  for (const row of report.pairedPullRequests) {
    const precision = compareRate(
      row.left.truePositives,
      row.left.truePositives + row.left.falsePositives,
      row.right.truePositives,
      row.right.truePositives + row.right.falsePositives,
    );
    const recall = compareRate(
      row.left.truePositives,
      row.left.truePositives + row.left.falseNegatives,
      row.right.truePositives,
      row.right.truePositives + row.right.falseNegatives,
    );
    const key = cellKey(precision, recall);
    const bucket = buckets.get(key) ?? { precision, recall, pullRequests: [] };
    bucket.pullRequests.push({
      repository: row.repository,
      pullRequestNumber: row.pullRequestNumber,
      left: counts(row.left),
      right: counts(row.right),
    });
    buckets.set(key, bucket);
  }
  const cells = [...buckets.values()]
    .map((bucket) => ({
      ...bucket,
      pullRequests: bucket.pullRequests.sort(
        (a, b) =>
          compare(a.repository.toLowerCase(), b.repository.toLowerCase()) ||
          a.pullRequestNumber - b.pullRequestNumber,
      ),
      count: bucket.pullRequests.length,
    }))
    .sort((a, b) => compare(cellKey(a.precision, a.recall), cellKey(b.precision, b.recall)));
  const classifiedPullRequests = cells.reduce((total, cell) => total + cell.count, 0);
  return {
    version: 1,
    left: report.left,
    right: report.right,
    cells,
    pairedPullRequestCount: report.pairedPullRequests.length,
    reconciliation: {
      pairedPullRequests: report.pairedPullRequests.length,
      classifiedPullRequests,
      cellPullRequests: classifiedPullRequests,
    },
    excludedPullRequests: report.excludedPullRequests,
    unmapped: report.unmapped,
  };
}
