import {
  reportCatalogFloorCoverage,
  type CatalogFloor,
  type CatalogMeasurement,
} from './catalog-floor-coverage.js';

export interface CatalogConformanceResult {
  readonly agentKey: string;
  /** Revision explicitly identified by the caller as the manifest that was checked. */
  readonly specialistRevision: string;
  readonly status: 'passed' | 'failed';
}

export type CatalogConformanceStatus = 'missing' | 'stale' | 'failed' | 'passed';

export interface CatalogConformanceSummaryEntry {
  readonly agentKey: string;
  readonly qualityStatus:
    | 'missing_floor'
    | 'missing_measurement'
    | 'incomparable_revision'
    | 'below_target'
    | 'measured_success';
  readonly conformanceStatus: CatalogConformanceStatus;
}

export interface CatalogConformanceSummary {
  readonly version: 1;
  readonly allPassed: boolean;
  readonly entries: readonly CatalogConformanceSummaryEntry[];
  readonly summary: Readonly<{
    passed: number;
    missing_floor: number;
    missing_measurement: number;
    incomparable_revision: number;
    below_target: number;
    measured_success: number;
    conformance_missing: number;
    conformance_stale: number;
    conformance_failed: number;
    conformance_passed: number;
  }>;
}

const conformanceFields = ['agentKey', 'specialistRevision', 'status'].sort();

function invalid(reason: string): never {
  throw new Error(`Invalid catalog conformance summary: ${reason}`);
}

function hasExactFields(value: object): boolean {
  return Object.keys(value).sort().join('\0') === conformanceFields.join('\0');
}

function validRevision(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Combines independently supplied manifest outcomes with floor coverage. Inputs are caller-trusted
 * evidence: this helper checks their shape and revision labels, but cannot authenticate a manifest,
 * prove that a specialist ran, or verify that a conformance result was honestly produced.
 */
export function reportCatalogConformanceSummary(
  floors: readonly CatalogFloor[],
  measurements: readonly CatalogMeasurement[],
  conformance: readonly CatalogConformanceResult[],
): CatalogConformanceSummary {
  if (!Array.isArray(conformance)) invalid('conformance outcomes must be an array');
  const quality = reportCatalogFloorCoverage(floors, measurements);
  const measurementByAgent = new Map(
    measurements.map((measurement) => [measurement.agentKey, measurement]),
  );
  const conformanceByAgent = new Map<string, CatalogConformanceResult>();

  for (const result of conformance) {
    if (
      !result ||
      typeof result !== 'object' ||
      !hasExactFields(result) ||
      typeof result.agentKey !== 'string' ||
      !quality.entries.some(({ agentKey }) => agentKey === result.agentKey) ||
      conformanceByAgent.has(result.agentKey) ||
      !validRevision(result.specialistRevision) ||
      (result.status !== 'passed' && result.status !== 'failed')
    )
      invalid('outcome has an unknown or duplicate agent, invalid revision, status, or shape');
    conformanceByAgent.set(result.agentKey, result);
  }

  const entries = quality.entries.map((entry): CatalogConformanceSummaryEntry => {
    const result = conformanceByAgent.get(entry.agentKey);
    const measurement = measurementByAgent.get(entry.agentKey);
    let conformanceStatus: CatalogConformanceStatus;
    if (!result) conformanceStatus = 'missing';
    else if (measurement && result.specialistRevision !== measurement.specialistRevision)
      conformanceStatus = 'stale';
    else conformanceStatus = result.status;
    return { agentKey: entry.agentKey, qualityStatus: entry.status, conformanceStatus };
  });

  const summary = {
    passed: 0,
    missing_floor: quality.summary.missing_floor,
    missing_measurement: quality.summary.missing_measurement,
    incomparable_revision: quality.summary.incomparable_revision,
    below_target: quality.summary.below_target,
    measured_success: quality.summary.measured_success,
    conformance_missing: 0,
    conformance_stale: 0,
    conformance_failed: 0,
    conformance_passed: 0,
  };
  for (const entry of entries) {
    summary[`conformance_${entry.conformanceStatus}`]++;
    if (entry.qualityStatus === 'measured_success' && entry.conformanceStatus === 'passed')
      summary.passed++;
  }
  return { version: 1, allPassed: summary.passed === entries.length, entries, summary };
}
