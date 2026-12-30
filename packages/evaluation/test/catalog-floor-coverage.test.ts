import { describe, expect, it } from 'vitest';
import { AGENT_CATALOG } from '@ctr/core';
import {
  reportCatalogFloorCoverage,
  type CatalogFloor,
  type CatalogMeasurement,
} from '../src/catalog-floor-coverage.js';

const floors = (): CatalogFloor[] =>
  AGENT_CATALOG.map(({ key }) => ({
    agentKey: key,
    floorRevision: 'floor-v1',
    corpusRevision: 'corpus-v1',
    specialistRevision: 'specialist-v1',
    minimumPrecision: 0.8,
    minimumRecall: 0.75,
  }));
const measurements = (): CatalogMeasurement[] =>
  AGENT_CATALOG.map(({ key }) => ({
    agentKey: key,
    corpusRevision: 'corpus-v1',
    specialistRevision: 'specialist-v1',
    truePositives: 8,
    falsePositives: 2,
    falseNegatives: 2,
  }));

describe('catalog floor coverage', () => {
  it('reports all thirty catalog members in canonical order with derived metrics', () => {
    const result = reportCatalogFloorCoverage(floors(), measurements());
    expect(result.entries).toHaveLength(30);
    expect(result.entries.map(({ agentKey }) => agentKey)).toEqual(
      AGENT_CATALOG.map(({ key }) => key),
    );
    expect(result.entries.every(({ status }) => status === 'measured_success')).toBe(true);
    expect(result.entries[0]).toMatchObject({ precision: 0.8, recall: 0.8 });
    expect(result.summary).toEqual({
      measured_success: 30,
      below_target: 0,
      missing_floor: 0,
      missing_measurement: 0,
      incomparable_revision: 0,
    });
  });

  it('lists an omitted catalog member as missing measurement', () => {
    const result = reportCatalogFloorCoverage(floors(), measurements().slice(1));
    expect(result.entries[0]).toMatchObject({
      agentKey: AGENT_CATALOG[0]!.key,
      status: 'missing_measurement',
    });
  });

  it('distinguishes missing floors and incomparable revisions', () => {
    const allFloors = floors();
    allFloors.shift();
    const allMeasurements = measurements();
    allMeasurements[1] = { ...allMeasurements[1]!, specialistRevision: 'specialist-old' };
    const result = reportCatalogFloorCoverage(allFloors, allMeasurements);
    expect(result.entries[0]!.status).toBe('missing_floor');
    expect(result.entries[1]!.status).toBe('incomparable_revision');
  });

  it('rejects a zero precision or recall denominator', () => {
    const input = measurements();
    input[0] = { ...input[0]!, truePositives: 0, falsePositives: 0 };
    expect(() => reportCatalogFloorCoverage(floors(), input)).toThrow(/denominator/);
  });

  it('counts exact boundary scores as meeting both targets', () => {
    const input = measurements();
    input[0] = { ...input[0]!, truePositives: 4, falsePositives: 1, falseNegatives: 1 };
    const inputFloors = floors();
    inputFloors[0] = { ...inputFloors[0]!, minimumPrecision: 0.8, minimumRecall: 0.8 };
    expect(reportCatalogFloorCoverage(inputFloors, input).entries[0]!.status).toBe(
      'measured_success',
    );
  });

  it('counts decimal precision and recall boundaries as meeting their targets', () => {
    const input = measurements();
    input[0] = { ...input[0]!, truePositives: 7, falsePositives: 18, falseNegatives: 28 };
    const inputFloors = floors();
    inputFloors[0] = { ...inputFloors[0]!, minimumPrecision: 0.28, minimumRecall: 0.2 };
    expect(reportCatalogFloorCoverage(inputFloors, input).entries[0]!.status).toBe(
      'measured_success',
    );

    input[0] = { ...input[0]!, truePositives: 14, falsePositives: 11, falseNegatives: 11 };
    inputFloors[0] = { ...inputFloors[0]!, minimumPrecision: 0.56, minimumRecall: 0.56 };
    expect(reportCatalogFloorCoverage(inputFloors, input).entries[0]!.status).toBe(
      'measured_success',
    );
  });

  it('marks a comparable measurement below either target', () => {
    const input = measurements();
    input[0] = { ...input[0]!, truePositives: 7, falsePositives: 3 };
    expect(reportCatalogFloorCoverage(floors(), input).entries[0]!.status).toBe('below_target');
  });

  it('rejects unknown agents, duplicate records, invalid revisions and invalid counts', () => {
    expect(() =>
      reportCatalogFloorCoverage([{ ...floors()[0]!, agentKey: 'unknown' }], []),
    ).toThrow();
    expect(() => reportCatalogFloorCoverage([...floors(), floors()[0]!], measurements())).toThrow();
    expect(() =>
      reportCatalogFloorCoverage(floors(), [...measurements(), measurements()[0]!]),
    ).toThrow();
    const invalid = measurements();
    invalid[0] = { ...invalid[0]!, truePositives: -1 };
    expect(() => reportCatalogFloorCoverage(floors(), invalid)).toThrow();
    const badFloor = floors();
    badFloor[0] = { ...badFloor[0]!, minimumRecall: 1.1 };
    expect(() => reportCatalogFloorCoverage(badFloor, measurements())).toThrow();
  });
});
