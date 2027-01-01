import {
  presetPrFindingRatesReport,
  type PresetPrFindingRatesInput,
  type PresetPrFindingRatesReport,
} from './preset-pr-finding-rates.js';

type FindingGroup = PresetPrFindingRatesReport['groups'][number];
type ErrorBucketName = 'falsePositivesOnly' | 'falseNegativesOnly' | 'both' | 'neither';

interface ErrorBucket {
  pullRequests: number;
  completedCases: number;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
}

export interface PresetPrErrorConcentrationReport {
  readonly version: 1;
  readonly groups: Array<FindingGroup & { buckets: Record<ErrorBucketName, ErrorBucket> }>;
}

function emptyBucket(): ErrorBucket {
  return {
    pullRequests: 0,
    completedCases: 0,
    truePositives: 0,
    falsePositives: 0,
    falseNegatives: 0,
  };
}

function bucketName(pr: FindingGroup['pullRequests'][number]): ErrorBucketName {
  if (pr.falsePositives > 0) return pr.falseNegatives > 0 ? 'both' : 'falsePositivesOnly';
  return pr.falseNegatives > 0 ? 'falseNegativesOnly' : 'neither';
}

/** Partition mapped PRs by false-positive and false-negative presence, keeping unmapped counts separate. */
export function presetPrErrorConcentrationReport(
  input: PresetPrFindingRatesInput,
): PresetPrErrorConcentrationReport {
  const report = presetPrFindingRatesReport(input);
  return {
    version: report.version,
    groups: report.groups.map((group) => {
      const buckets: Record<ErrorBucketName, ErrorBucket> = {
        falsePositivesOnly: emptyBucket(),
        falseNegativesOnly: emptyBucket(),
        both: emptyBucket(),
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
      return { ...group, buckets };
    }),
  };
}
