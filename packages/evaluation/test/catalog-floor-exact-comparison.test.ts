import { describe, expect, it } from 'vitest';
import { AGENT_CATALOG } from '@ctr/core';
import {
  reportCatalogFloorCoverage,
  type CatalogFloor,
  type CatalogMeasurement,
} from '../src/catalog-floor-coverage.js';

const allFloors = (): CatalogFloor[] =>
  AGENT_CATALOG.map(({ key }) => ({
    agentKey: key,
    floorRevision: 'floor-v1',
    corpusRevision: 'corpus-v1',
    specialistRevision: 'specialist-v1',
    minimumPrecision: 0.8,
    minimumRecall: 0.75,
  }));
const allMeasurements = (): CatalogMeasurement[] =>
  AGENT_CATALOG.map(({ key }) => ({
    agentKey: key,
    corpusRevision: 'corpus-v1',
    specialistRevision: 'specialist-v1',
    truePositives: 8,
    falsePositives: 2,
    falseNegatives: 2,
  }));

function reportFirst(measurement: Partial<CatalogMeasurement>, floor: Partial<CatalogFloor>) {
  const measurements = allMeasurements();
  measurements[0] = { ...measurements[0]!, ...measurement };
  const floors = allFloors();
  floors[0] = { ...floors[0]!, ...floor };
  return reportCatalogFloorCoverage(floors, measurements).entries[0]!;
}

describe('catalog floor exact ratio comparison', () => {
  it('keeps equality, above-target, zero and one inclusive', () => {
    expect(
      reportFirst(
        { truePositives: 4, falsePositives: 1, falseNegatives: 1 },
        { minimumPrecision: 0.8, minimumRecall: 0.8 },
      ).status,
    ).toBe('measured_success');
    expect(
      reportFirst(
        { truePositives: 9, falsePositives: 1, falseNegatives: 1 },
        { minimumPrecision: 0.8, minimumRecall: 0.8 },
      ).status,
    ).toBe('measured_success');
    expect(
      reportFirst(
        { truePositives: 0, falsePositives: 1, falseNegatives: 1 },
        {
          minimumPrecision: 0,
          minimumRecall: 0,
        },
      ).status,
    ).toBe('measured_success');
    expect(
      reportFirst(
        { truePositives: 1, falsePositives: 0, falseNegatives: 0 },
        {
          minimumPrecision: 1,
          minimumRecall: 1,
        },
      ).status,
    ).toBe('measured_success');
  });

  it('fails below-target safe integer counts when the displayed ratio rounds to the target', () => {
    const denominator = Number.MAX_SAFE_INTEGER;
    const target = 0.3;
    const numerator = 2_702_159_776_422_297;
    const entry = reportFirst(
      { truePositives: numerator, falsePositives: denominator - numerator, falseNegatives: 0 },
      { minimumPrecision: target, minimumRecall: 1 },
    );
    expect(entry.precision).toBe(target);
    expect(entry.status).toBe('below_target');
  });

  it('interprets exponent notation and reports independent precision and recall failures', () => {
    expect(
      reportFirst(
        { truePositives: 1, falsePositives: 9, falseNegatives: 0 },
        { minimumPrecision: 1e-1, minimumRecall: 1 },
      ).status,
    ).toBe('measured_success');
    expect(
      reportFirst(
        { truePositives: 4, falsePositives: 1, falseNegatives: 1 },
        { minimumPrecision: 0.8000000000000002, minimumRecall: 0.8 },
      ).status,
    ).toBe('below_target');
    expect(
      reportFirst(
        { truePositives: 4, falsePositives: 1, falseNegatives: 1 },
        { minimumPrecision: 0.8, minimumRecall: 0.8000000000000002 },
      ).status,
    ).toBe('below_target');
  });

  it('summarizes and orders the full catalog while preserving revision mismatch handling', () => {
    const measurements = allMeasurements();
    measurements[0] = { ...measurements[0]!, truePositives: 49, falsePositives: 50 };
    measurements[1] = { ...measurements[1]!, corpusRevision: 'corpus-old' };
    const result = reportCatalogFloorCoverage(allFloors(), measurements);
    expect(result.entries.map(({ agentKey }) => agentKey)).toEqual(
      AGENT_CATALOG.map(({ key }) => key),
    );
    expect(result.entries[0]).toMatchObject({ status: 'below_target', precision: 49 / 99 });
    expect(result.entries[1]!.status).toBe('incomparable_revision');
    expect(result.summary).toEqual({
      missing_floor: 0,
      missing_measurement: 0,
      incomparable_revision: 1,
      below_target: 1,
      measured_success: AGENT_CATALOG.length - 2,
    });
  });
});
