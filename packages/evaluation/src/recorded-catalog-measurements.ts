import { AGENT_CATALOG } from '@ctr/core';
import { groupedReceiptReport, type GroupedReceiptInput } from './grouped-receipt-report.js';
import {
  reportCatalogFloorCoverage,
  type CatalogFloor,
  type CatalogMeasurement,
  type CatalogFloorCoverageReport,
} from './catalog-floor-coverage.js';

export interface RecordedCatalogCohort {
  readonly agent: string;
  readonly agentVersion: string;
  readonly preset: string;
  readonly presetVersion: string;
  readonly model: string;
  readonly modelVersion: string;
}

export interface RecordedCatalogMeasurementsInput {
  readonly evaluations: readonly GroupedReceiptInput[];
  readonly floor: CatalogFloor;
  readonly cohort: RecordedCatalogCohort;
  /** Independently supplied digest for the selected corpus. */
  readonly corpusDigest: string;
  readonly corpusRevision: string;
  readonly specialistRevision: string;
}

export type RecordedCatalogEvidenceStatus =
  'measured' | 'missing' | 'incomplete' | 'mismatched' | 'ambiguous' | 'unusable_denominator';

export interface RecordedCatalogMeasurementsReport {
  readonly version: 1;
  readonly coverage: CatalogFloorCoverageReport;
  readonly measurements: readonly CatalogMeasurement[];
  readonly evidence: {
    readonly status: RecordedCatalogEvidenceStatus;
    readonly selectedGroups: number;
    readonly mismatchedGroups: number;
    readonly incompleteRuns: readonly { runId: string; status: string }[];
  };
}

const cohortFields = [
  'agent',
  'agentVersion',
  'preset',
  'presetVersion',
  'model',
  'modelVersion',
].sort();
const revision = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

/** Bind one explicit floor to one caller-selected, independently pinned receipt cohort. */
export function recordedCatalogMeasurements(
  input: RecordedCatalogMeasurementsInput,
): RecordedCatalogMeasurementsReport {
  if (
    !input ||
    !Array.isArray(input.evaluations) ||
    !input.cohort ||
    typeof input.cohort !== 'object'
  )
    throw new Error('Invalid recorded catalog measurements input');
  if (
    Object.keys(input.cohort).sort().join('\0') !== cohortFields.join('\0') ||
    Object.values(input.cohort).some((value) => !revision(value)) ||
    !/^[0-9a-f]{64}$/.test(input.corpusDigest) ||
    !revision(input.corpusRevision) ||
    !revision(input.specialistRevision)
  )
    throw new Error('Invalid independently supplied cohort pins');

  const catalogAgent = AGENT_CATALOG.find(({ key }) => key === input.floor.agentKey);
  if (!catalogAgent || catalogAgent.name !== input.cohort.agent)
    throw new Error('Selected agent does not match the catalog floor');
  if (
    input.floor.corpusRevision !== input.corpusRevision ||
    input.floor.specialistRevision !== input.specialistRevision
  )
    throw new Error('Selected revisions do not match the supplied floor');

  const grouped = groupedReceiptReport(input.evaluations);
  const selected = grouped.groups.filter(
    (group) =>
      group.corpusDigest === input.corpusDigest &&
      group.configuration.agent === input.cohort.agent &&
      group.configuration.agentVersion === input.cohort.agentVersion &&
      group.configuration.preset === input.cohort.preset &&
      group.configuration.presetVersion === input.cohort.presetVersion &&
      group.configuration.model === input.cohort.model &&
      group.configuration.modelVersion === input.cohort.modelVersion,
  );
  const mismatchedGroups = grouped.groups.length - selected.length;
  const incompleteRuns = selected.flatMap(({ incompleteRuns: runs }) => runs);
  let measurements: CatalogMeasurement[] = [];
  let status: RecordedCatalogEvidenceStatus;
  if (selected.length > 1) status = 'ambiguous';
  else if (selected.length === 0) status = grouped.groups.length ? 'mismatched' : 'missing';
  else if (selected[0]!.completedRuns === 0) status = 'incomplete';
  else {
    const metrics = selected[0]!.metrics;
    if (
      !metrics ||
      metrics.truePositives + metrics.falsePositives === 0 ||
      metrics.truePositives + metrics.falseNegatives === 0
    ) {
      status = 'unusable_denominator';
    } else {
      measurements = [
        {
          agentKey: input.floor.agentKey,
          corpusRevision: input.corpusRevision,
          specialistRevision: input.specialistRevision,
          truePositives: metrics.truePositives,
          falsePositives: metrics.falsePositives,
          falseNegatives: metrics.falseNegatives,
        },
      ];
      status = 'measured';
    }
  }
  const coverage = reportCatalogFloorCoverage([input.floor], measurements);
  return {
    version: 1,
    coverage,
    measurements,
    evidence: { status, selectedGroups: selected.length, mismatchedGroups, incompleteRuns },
  };
}
