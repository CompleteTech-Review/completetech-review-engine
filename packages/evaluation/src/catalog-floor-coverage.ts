import { AGENT_CATALOG } from '@ctr/core';

export interface CatalogFloor {
  readonly agentKey: string;
  readonly floorRevision: string;
  readonly corpusRevision: string;
  readonly specialistRevision: string;
  readonly minimumPrecision: number;
  readonly minimumRecall: number;
}

export interface CatalogMeasurement {
  readonly agentKey: string;
  readonly corpusRevision: string;
  readonly specialistRevision: string;
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
}

export type CatalogFloorCoverageStatus =
  | 'missing_floor'
  | 'missing_measurement'
  | 'incomparable_revision'
  | 'below_target'
  | 'measured_success';

export interface CatalogFloorCoverageEntry {
  readonly agentKey: string;
  readonly floorRevision: string | null;
  readonly corpusRevision: string | null;
  readonly specialistRevision: string | null;
  readonly status: CatalogFloorCoverageStatus;
  readonly precision: number | null;
  readonly recall: number | null;
  readonly minimumPrecision: number | null;
  readonly minimumRecall: number | null;
}

export interface CatalogFloorCoverageReport {
  readonly version: 1;
  readonly entries: readonly CatalogFloorCoverageEntry[];
  readonly summary: Readonly<Record<CatalogFloorCoverageStatus, number>>;
}

const catalogKeys = new Set(AGENT_CATALOG.map(({ key }) => key));
const floorFields = [
  'agentKey',
  'floorRevision',
  'corpusRevision',
  'specialistRevision',
  'minimumPrecision',
  'minimumRecall',
].sort();
const measurementFields = [
  'agentKey',
  'corpusRevision',
  'specialistRevision',
  'truePositives',
  'falsePositives',
  'falseNegatives',
].sort();

function invalid(reason: string): never {
  throw new Error(`Invalid catalog floor coverage: ${reason}`);
}

function snapshotDataRow(
  value: unknown,
  fields: readonly string[],
): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (Object.getPrototypeOf(value) !== Object.prototype) return null;
  const keys = Reflect.ownKeys(value);
  if (
    keys.length !== fields.length ||
    keys.some((key) => typeof key !== 'string') ||
    (keys as string[]).sort().join('\0') !== fields.join('\0')
  )
    return null;

  const row: Record<string, unknown> = {};
  for (const field of fields) {
    const descriptor = Object.getOwnPropertyDescriptor(value, field);
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) return null;
    row[field] = descriptor.value;
  }
  return row;
}

function validRevision(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validTarget(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function validCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

// Interpret a caller-supplied target by its shortest decimal representation, including exponents.
function decimalRatio(value: number): [bigint, bigint] {
  const [mantissa, exponent = '0'] = value.toString().split('e');
  const [whole, fraction = ''] = mantissa!.split('.');
  const digits = BigInt(whole! + fraction);
  const scale = fraction.length - Number(exponent);
  return scale >= 0 ? [digits, 10n ** BigInt(scale)] : [digits * 10n ** BigInt(-scale), 1n];
}

function meetsTarget(numerator: number, denominator: number, target: number): boolean {
  const [targetNumerator, targetDenominator] = decimalRatio(target);
  return BigInt(numerator) * targetDenominator >= targetNumerator * BigInt(denominator);
}

/** Summarize caller-supplied floors and counts against the canonical catalog, without enabling a gate. */
export function reportCatalogFloorCoverage(
  floors: readonly CatalogFloor[],
  measurements: readonly CatalogMeasurement[],
): CatalogFloorCoverageReport {
  if (!Array.isArray(floors) || !Array.isArray(measurements)) invalid('inputs must be arrays');
  const floorByAgent = new Map<string, CatalogFloor>();
  const measurementByAgent = new Map<string, CatalogMeasurement>();

  for (const inputFloor of floors) {
    const floor = snapshotDataRow(inputFloor, floorFields) as unknown as CatalogFloor | null;
    if (
      !floor ||
      typeof floor.agentKey !== 'string' ||
      !catalogKeys.has(floor.agentKey) ||
      floorByAgent.has(floor.agentKey) ||
      !validRevision(floor.floorRevision) ||
      !validRevision(floor.corpusRevision) ||
      !validRevision(floor.specialistRevision) ||
      !validTarget(floor.minimumPrecision) ||
      !validTarget(floor.minimumRecall)
    )
      invalid('floor has an unknown or duplicate agent, invalid revision, target, or shape');
    floorByAgent.set(floor.agentKey, floor);
  }

  for (const inputMeasurement of measurements) {
    const measurement = snapshotDataRow(
      inputMeasurement,
      measurementFields,
    ) as unknown as CatalogMeasurement | null;
    if (
      !measurement ||
      typeof measurement.agentKey !== 'string' ||
      !catalogKeys.has(measurement.agentKey) ||
      measurementByAgent.has(measurement.agentKey) ||
      !validRevision(measurement.corpusRevision) ||
      !validRevision(measurement.specialistRevision) ||
      !validCount(measurement.truePositives) ||
      !validCount(measurement.falsePositives) ||
      !validCount(measurement.falseNegatives)
    )
      invalid('measurement has an unknown or duplicate agent, invalid revision, count, or shape');
    if (
      !Number.isSafeInteger(measurement.truePositives + measurement.falsePositives) ||
      !Number.isSafeInteger(measurement.truePositives + measurement.falseNegatives) ||
      measurement.truePositives + measurement.falsePositives === 0 ||
      measurement.truePositives + measurement.falseNegatives === 0
    )
      invalid('precision and recall denominators must be positive');
    measurementByAgent.set(measurement.agentKey, measurement);
  }

  const entries = AGENT_CATALOG.map(({ key }): CatalogFloorCoverageEntry => {
    const floor = floorByAgent.get(key);
    const measurement = measurementByAgent.get(key);
    if (!floor)
      return {
        agentKey: key,
        floorRevision: null,
        corpusRevision: null,
        specialistRevision: null,
        status: 'missing_floor',
        precision: null,
        recall: null,
        minimumPrecision: null,
        minimumRecall: null,
      };
    if (!measurement)
      return {
        agentKey: key,
        floorRevision: floor.floorRevision,
        corpusRevision: floor.corpusRevision,
        specialistRevision: floor.specialistRevision,
        status: 'missing_measurement',
        precision: null,
        recall: null,
        minimumPrecision: floor.minimumPrecision,
        minimumRecall: floor.minimumRecall,
      };

    const precisionDenominator = measurement.truePositives + measurement.falsePositives;
    const recallDenominator = measurement.truePositives + measurement.falseNegatives;
    const precision = measurement.truePositives / precisionDenominator;
    const recall = measurement.truePositives / recallDenominator;
    if (
      floor.corpusRevision !== measurement.corpusRevision ||
      floor.specialistRevision !== measurement.specialistRevision
    )
      return {
        agentKey: key,
        floorRevision: floor.floorRevision,
        corpusRevision: measurement.corpusRevision,
        specialistRevision: measurement.specialistRevision,
        status: 'incomparable_revision',
        precision,
        recall,
        minimumPrecision: floor.minimumPrecision,
        minimumRecall: floor.minimumRecall,
      };

    const meetsPrecision = meetsTarget(
      measurement.truePositives,
      precisionDenominator,
      floor.minimumPrecision,
    );
    const meetsRecall = meetsTarget(
      measurement.truePositives,
      recallDenominator,
      floor.minimumRecall,
    );
    return {
      agentKey: key,
      floorRevision: floor.floorRevision,
      corpusRevision: measurement.corpusRevision,
      specialistRevision: measurement.specialistRevision,
      status: meetsPrecision && meetsRecall ? 'measured_success' : 'below_target',
      precision,
      recall,
      minimumPrecision: floor.minimumPrecision,
      minimumRecall: floor.minimumRecall,
    };
  });

  const summary: Record<CatalogFloorCoverageStatus, number> = {
    missing_floor: 0,
    missing_measurement: 0,
    incomparable_revision: 0,
    below_target: 0,
    measured_success: 0,
  };
  for (const entry of entries) summary[entry.status]++;
  return { version: 1, entries, summary };
}
