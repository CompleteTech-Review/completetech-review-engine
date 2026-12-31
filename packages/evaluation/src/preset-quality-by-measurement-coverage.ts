import { evaluationDocumentDigest } from '@ctr/db';
import { isProxy } from 'node:util/types';
import type {
  EvaluationCaseCostObservation,
  EvaluationCasePullRequestMapping,
} from './baseline-cost-evidence.js';
import type {
  SyntheticReviewAdmission,
  VerifiedReviewPublication,
} from './first-review-preset-evidence.js';
import type { GroupedReceiptInput, GroupedReceiptReport } from './grouped-receipt-report.js';
import { presetPrFindingRatesReport } from './preset-pr-finding-rates.js';
import {
  presetPrMeasurementOverlap,
  type PresetPrMeasurementOverlapInput,
} from './preset-pr-measurement-overlap.js';

export type PresetQualityByMeasurementCoverageInput = PresetPrMeasurementOverlapInput;

export type MeasurementCoverageGroup = 'both' | 'costOnly' | 'latencyOnly' | 'neither';

export interface MeasurementGroupQualityCounts {
  readonly pullRequests: number;
  readonly completedCases: number;
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

export interface PresetQualityByMeasurementCoverageReport {
  readonly version: 1;
  readonly groups: readonly {
    readonly corpusDigest: string;
    readonly configuration: GroupedReceiptInput['configuration'];
    readonly configurationDigests: readonly string[];
    readonly completedRuns: number;
    readonly completedCases: number;
    readonly incompleteRuns: GroupedReceiptReport['groups'][number]['incompleteRuns'];
    readonly metrics: GroupedReceiptReport['groups'][number]['metrics'];
    readonly byCoverage: Readonly<Record<MeasurementCoverageGroup, MeasurementGroupQualityCounts>>;
    readonly unmapped: {
      readonly completedCases: number;
      readonly truePositives: number;
      readonly falsePositives: number;
      readonly falseNegatives: number;
      readonly precision: number | null;
      readonly recall: number | null;
    };
    readonly incompleteMappingCount: number;
    readonly incompleteCostCoverage: boolean;
  }[];
}

const INPUT_KEYS = [
  'evaluations',
  'mappings',
  'observations',
  'admissions',
  'publications',
  'asOfMs',
  'deadlineMs',
] as const;

const COVERAGE_GROUPS: readonly MeasurementCoverageGroup[] = [
  'both',
  'costOnly',
  'latencyOnly',
  'neither',
];

const ERROR_MESSAGE = 'Invalid preset quality by measurement coverage input';

const groupKey = (corpusDigest: string, configuration: GroupedReceiptInput['configuration']) =>
  JSON.stringify([
    corpusDigest,
    configuration.agent,
    configuration.agentVersion,
    configuration.preset,
    configuration.presetVersion,
    configuration.model,
    configuration.modelVersion,
  ]);

const prKey = (repository: string, pullRequestNumber: number) =>
  JSON.stringify([repository.trim().toLowerCase(), pullRequestNumber]);

const ratio = (numerator: number, denominator: number): number | null =>
  denominator > 0 ? numerator / denominator : null;

const coverageGroupFor = (
  costMeasured: boolean,
  latencyMeasured: boolean,
): MeasurementCoverageGroup => {
  if (costMeasured && latencyMeasured) return 'both';
  if (costMeasured) return 'costOnly';
  if (latencyMeasured) return 'latencyOnly';
  return 'neither';
};

function snapshotRows<T>(value: unknown): T[] {
  if (
    !Array.isArray(value) ||
    isProxy(value) ||
    value.length > 10000 ||
    Object.getOwnPropertyNames(value).length !== value.length + 1 ||
    Object.keys(value).length !== value.length ||
    Object.keys(value).some((key, index) => key !== String(index)) ||
    Reflect.ownKeys(value).some((key) => typeof key !== 'string')
  )
    throw new Error(ERROR_MESSAGE);
  return value.map((_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor))
      throw new Error(ERROR_MESSAGE);
    evaluationDocumentDigest(descriptor.value);
    return JSON.parse(JSON.stringify(descriptor.value)) as T;
  });
}

function snapshotInput(
  input: PresetQualityByMeasurementCoverageInput,
): PresetQualityByMeasurementCoverageInput {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    isProxy(input) ||
    Object.getPrototypeOf(input) !== Object.prototype ||
    Object.keys(input).length !== INPUT_KEYS.length ||
    Object.keys(input).some((key) => !INPUT_KEYS.includes(key as (typeof INPUT_KEYS)[number])) ||
    Object.getOwnPropertyNames(input).length !== INPUT_KEYS.length ||
    Reflect.ownKeys(input).some((key) => typeof key !== 'string') ||
    INPUT_KEYS.some((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      return !descriptor || !descriptor.enumerable || !('value' in descriptor);
    }) ||
    !Number.isSafeInteger(input.asOfMs) ||
    input.asOfMs < 0 ||
    !Number.isSafeInteger(input.deadlineMs) ||
    input.deadlineMs < 0
  )
    throw new Error(ERROR_MESSAGE);

  return {
    evaluations: snapshotRows<GroupedReceiptInput>(input.evaluations),
    mappings: snapshotRows<EvaluationCasePullRequestMapping>(input.mappings),
    observations: snapshotRows<EvaluationCaseCostObservation>(input.observations),
    admissions: snapshotRows<SyntheticReviewAdmission>(input.admissions),
    publications: snapshotRows<VerifiedReviewPublication>(input.publications),
    asOfMs: input.asOfMs,
    deadlineMs: input.deadlineMs,
  };
}

/**
 * Offline diagnostic joining finding rates and measurement overlap on one validated snapshot.
 * Reports pooled finding counts, precision, and recall for each measurement coverage bucket
 * (both, costOnly, latencyOnly, neither) within each versioned preset configuration and corpus.
 */
export function presetQualityByMeasurementCoverage(
  input: PresetQualityByMeasurementCoverageInput,
): PresetQualityByMeasurementCoverageReport {
  const snapshot = snapshotInput(input);
  const findingRates = presetPrFindingRatesReport({
    evaluations: snapshot.evaluations,
    mappings: snapshot.mappings,
  });
  const overlap = presetPrMeasurementOverlap(snapshot);

  const overlapByGroup = new Map(
    overlap.groups.map((group) => [groupKey(group.corpusDigest, group.configuration), group]),
  );

  return {
    version: 1,
    groups: findingRates.groups.map((group) => {
      const key = groupKey(group.corpusDigest, group.configuration);
      const overlapGroup = overlapByGroup.get(key);
      if (!overlapGroup) throw new Error('Inconsistent preset group coverage');

      const measurementByPr = new Map<string, MeasurementCoverageGroup>();
      const prCounts: Record<MeasurementCoverageGroup, number> = {
        both: 0,
        costOnly: 0,
        latencyOnly: 0,
        neither: 0,
      };
      for (const measurement of overlapGroup.pullRequestMeasurements) {
        const identity = prKey(measurement.repository, measurement.pullRequestNumber);
        if (measurementByPr.has(identity))
          throw new Error('Conflicting pull-request measurement mapping');
        const bucket = coverageGroupFor(measurement.costMeasured, measurement.latencyMeasured);
        measurementByPr.set(identity, bucket);
        prCounts[bucket]++;
      }

      const totals: Record<
        MeasurementCoverageGroup,
        {
          completedCases: number;
          truePositives: number;
          falsePositives: number;
          falseNegatives: number;
        }
      > = {
        both: { completedCases: 0, truePositives: 0, falsePositives: 0, falseNegatives: 0 },
        costOnly: { completedCases: 0, truePositives: 0, falsePositives: 0, falseNegatives: 0 },
        latencyOnly: { completedCases: 0, truePositives: 0, falsePositives: 0, falseNegatives: 0 },
        neither: { completedCases: 0, truePositives: 0, falsePositives: 0, falseNegatives: 0 },
      };

      for (const row of group.pullRequests) {
        const bucket = measurementByPr.get(prKey(row.repository, row.pullRequestNumber));
        if (!bucket) throw new Error('Inconsistent pull-request measurement coverage');
        const target = totals[bucket];
        target.completedCases += row.completedCases;
        target.truePositives += row.truePositives;
        target.falsePositives += row.falsePositives;
        target.falseNegatives += row.falseNegatives;
      }

      const byCoverage = {} as Record<MeasurementCoverageGroup, MeasurementGroupQualityCounts>;
      for (const bucket of COVERAGE_GROUPS) {
        const counts = totals[bucket];
        byCoverage[bucket] = {
          pullRequests: prCounts[bucket],
          completedCases: counts.completedCases,
          truePositives: counts.truePositives,
          falsePositives: counts.falsePositives,
          falseNegatives: counts.falseNegatives,
          precision: ratio(counts.truePositives, counts.truePositives + counts.falsePositives),
          recall: ratio(counts.truePositives, counts.truePositives + counts.falseNegatives),
        };
      }

      return {
        corpusDigest: group.corpusDigest,
        configuration: group.configuration,
        configurationDigests: group.configurationDigests,
        completedRuns: group.completedRuns,
        completedCases: group.completedCases,
        incompleteRuns: group.incompleteRuns,
        metrics: group.metrics,
        byCoverage,
        unmapped: {
          completedCases: group.unmapped.completedCases,
          truePositives: group.unmapped.truePositives,
          falsePositives: group.unmapped.falsePositives,
          falseNegatives: group.unmapped.falseNegatives,
          precision: ratio(
            group.unmapped.truePositives,
            group.unmapped.truePositives + group.unmapped.falsePositives,
          ),
          recall: ratio(
            group.unmapped.truePositives,
            group.unmapped.truePositives + group.unmapped.falseNegatives,
          ),
        },
        incompleteMappingCount: overlapGroup.incompleteMappingCount,
        incompleteCostCoverage: overlapGroup.incompleteCostCoverage,
      };
    }),
  };
}
