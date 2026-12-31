import {
  presetPrFindingRatesReport,
  type PresetPrFindingRatesInput,
  type PresetPrFindingRatesReport,
} from './preset-pr-finding-rates.js';

type FindingGroup = PresetPrFindingRatesReport['groups'][number];
type BucketName = 'both' | 'predictedOnly' | 'expectedOnly' | 'neither';

interface RateBucket {
  pullRequests: number;
  completedCases: number;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precisionDenominator: number;
  recallDenominator: number;
  precision: number | null;
  recall: number | null;
}

export interface PresetPrRateDenominatorsReport {
  readonly version: 1;
  readonly groups: Array<FindingGroup & { buckets: Record<BucketName, RateBucket> }>;
}

function emptyBucket(): RateBucket {
  return {
    pullRequests: 0,
    completedCases: 0,
    truePositives: 0,
    falsePositives: 0,
    falseNegatives: 0,
    precisionDenominator: 0,
    recallDenominator: 0,
    precision: null,
    recall: null,
  };
}

function bucketName(pr: FindingGroup['pullRequests'][number]): BucketName {
  // A measured zero still has a denominator, even when no finding matched.
  if (pr.precision !== null) return pr.recall !== null ? 'both' : 'predictedOnly';
  return pr.recall !== null ? 'expectedOnly' : 'neither';
}

/** Partition mapped PRs after case aggregation, retaining the group's unmapped counts. */
export function presetPrRateDenominatorsReport(
  input: PresetPrFindingRatesInput,
): PresetPrRateDenominatorsReport {
  const report = presetPrFindingRatesReport(input);
  return {
    version: report.version,
    groups: report.groups.map((group) => {
      const buckets = {
        both: emptyBucket(),
        predictedOnly: emptyBucket(),
        expectedOnly: emptyBucket(),
        neither: emptyBucket(),
      };
      for (const pr of group.pullRequests) {
        const bucket = buckets[bucketName(pr)];
        bucket.pullRequests++;
        bucket.completedCases += pr.completedCases;
        bucket.truePositives += pr.truePositives;
        bucket.falsePositives += pr.falsePositives;
        bucket.falseNegatives += pr.falseNegatives;
      }
      for (const bucket of Object.values(buckets)) {
        const { truePositives, falsePositives, falseNegatives } = bucket;
        bucket.precisionDenominator = truePositives + falsePositives;
        bucket.recallDenominator = truePositives + falseNegatives;
        if (bucket.precisionDenominator > 0)
          bucket.precision = truePositives / bucket.precisionDenominator;
        if (bucket.recallDenominator > 0) bucket.recall = truePositives / bucket.recallDenominator;
      }
      return { ...group, buckets };
    }),
  };
}
