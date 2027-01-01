import {
  inlineVolumeDistributionReport,
  type InlineVolumeDistributionReport,
} from './inline-volume-distribution.js';
import type { MappedInlineCommentsInput } from './mapped-inline-comments.js';

interface InlineVolumeQuantile {
  readonly rank: number;
  readonly inlineComments: number;
  readonly frequency: number;
}

interface InlineVolumeQuantiles {
  readonly p50: InlineVolumeQuantile;
  readonly p90: InlineVolumeQuantile;
  readonly p95: InlineVolumeQuantile;
}

type DistributionGroup = InlineVolumeDistributionReport['groups'][number];

export interface PresetInlineVolumeQuantilesReport {
  readonly version: 1;
  readonly groups: Array<
    Omit<DistributionGroup, 'inlineVolumeDistribution' | 'inlineVolumeDistributionStatus'> & {
      readonly inlineVolumeQuantiles: InlineVolumeQuantiles | null;
      readonly inlineVolumeQuantilesStatus: 'measured' | 'not_measured';
    }
  >;
}

function nearestRank(
  frequencies: readonly { inlineComments: number; reviews: number }[],
  reviews: number,
  percentile: number,
): InlineVolumeQuantile {
  const rank = Math.ceil((percentile / 100) * reviews);
  let cumulativeReviews = 0;
  for (const row of frequencies) {
    cumulativeReviews += row.reviews;
    if (cumulativeReviews >= rank) {
      return { rank, inlineComments: row.inlineComments, frequency: row.reviews };
    }
  }
  throw new Error('Inline volume distribution does not cover its review count');
}

/** Derives nearest-rank comment-volume quantiles from the existing per-PR frequency report. */
export function presetInlineVolumeQuantilesReport(
  input: MappedInlineCommentsInput,
): PresetInlineVolumeQuantilesReport {
  const report = inlineVolumeDistributionReport(input);
  return {
    version: report.version,
    groups: report.groups.map((group) => {
      const distribution = group.inlineVolumeDistribution;
      if (!distribution || distribution.reviews === 0) {
        return {
          ...group,
          inlineVolumeQuantiles: null,
          inlineVolumeQuantilesStatus: 'not_measured' as const,
        };
      }

      const { frequencies, reviews } = distribution;
      return {
        ...group,
        inlineVolumeQuantiles: {
          p50: nearestRank(frequencies, reviews, 50),
          p90: nearestRank(frequencies, reviews, 90),
          p95: nearestRank(frequencies, reviews, 95),
        },
        inlineVolumeQuantilesStatus: 'measured' as const,
      };
    }),
  };
}
