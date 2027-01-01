import type { PresetPairedQualityShiftReport } from './preset-paired-quality-shift.js';

type PullRequestIdentity = Pick<
  PresetPairedQualityShiftReport['pairedPullRequests'][number],
  'repository' | 'pullRequestNumber'
>;
type DirectionBucket = {
  readonly count: number;
  readonly pullRequests: readonly PullRequestIdentity[];
};
type MetricDirections = {
  readonly improved: DirectionBucket;
  readonly tied: DirectionBucket;
  readonly declined: DirectionBucket;
  readonly undefined: DirectionBucket;
};

export interface PairedDetectionDirectionReport {
  readonly version: 1;
  readonly precision: MetricDirections;
  readonly recall: MetricDirections;
  readonly excludedPullRequests: PresetPairedQualityShiftReport['excludedPullRequests'];
  readonly unmapped: PresetPairedQualityShiftReport['unmapped'];
}

type Direction = keyof MetricDirections;
type Ratio = { numerator: number; denominator: number };

const emptyBuckets = (): Record<Direction, PullRequestIdentity[]> => ({
  improved: [],
  tied: [],
  declined: [],
  undefined: [],
});

function ratio(
  row: PresetPairedQualityShiftReport['pairedPullRequests'][number],
  metric: 'precision' | 'recall',
  side: 'left' | 'right',
): Ratio | undefined {
  const counts = row[side];
  const denominator =
    metric === 'precision'
      ? counts.truePositives + counts.falsePositives
      : counts.truePositives + counts.falseNegatives;
  if (denominator === 0) return undefined;
  return { numerator: counts.truePositives, denominator };
}

function compareRatios(left: Ratio, right: Ratio): number {
  const leftProduct = left.numerator * right.denominator;
  const rightProduct = right.numerator * left.denominator;
  return leftProduct < rightProduct ? -1 : leftProduct > rightProduct ? 1 : 0;
}

function summarize(
  rows: PresetPairedQualityShiftReport['pairedPullRequests'],
  metric: 'precision' | 'recall',
): MetricDirections {
  const buckets = emptyBuckets();
  for (const row of rows) {
    const left = ratio(row, metric, 'left');
    const right = ratio(row, metric, 'right');
    let direction: Direction;
    if (!left || !right) direction = 'undefined';
    else {
      const comparison = compareRatios(right, left);
      direction = comparison > 0 ? 'improved' : comparison < 0 ? 'declined' : 'tied';
    }
    buckets[direction].push({
      repository: row.repository,
      pullRequestNumber: row.pullRequestNumber,
    });
  }
  return {
    improved: { count: buckets.improved.length, pullRequests: buckets.improved },
    tied: { count: buckets.tied.length, pullRequests: buckets.tied },
    declined: { count: buckets.declined.length, pullRequests: buckets.declined },
    undefined: { count: buckets.undefined.length, pullRequests: buckets.undefined },
  };
}

/** Count paired PRs whose precision and recall independently improve, tie, decline, or lack a rate. */
export function pairedDetectionDirection(
  report: PresetPairedQualityShiftReport,
): PairedDetectionDirectionReport {
  if (!report || report.version !== 1 || !Array.isArray(report.pairedPullRequests))
    throw new Error('Invalid preset paired quality shift report');
  return {
    version: 1,
    precision: summarize(report.pairedPullRequests, 'precision'),
    recall: summarize(report.pairedPullRequests, 'recall'),
    excludedPullRequests: report.excludedPullRequests,
    unmapped: report.unmapped,
  };
}
