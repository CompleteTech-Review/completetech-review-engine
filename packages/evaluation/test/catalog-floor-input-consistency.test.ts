import { describe, expect, it } from 'vitest';
import { AGENT_CATALOG } from '@ctr/core';
import {
  reportCatalogFloorCoverage,
  type CatalogFloor,
  type CatalogMeasurement,
} from '../src/catalog-floor-coverage.js';

describe('catalog floor input consistency', () => {
  it('summarizes the validated scalar snapshots across the full catalog', () => {
    const keys = AGENT_CATALOG.map(({ key }) => key);
    const floors: CatalogFloor[] = keys.map((agentKey) => ({
      agentKey,
      floorRevision: 'floor-v1',
      corpusRevision: 'corpus-v1',
      specialistRevision: 'specialist-v1',
      minimumPrecision: 0.5,
      minimumRecall: 0.5,
    }));
    const measurements: CatalogMeasurement[] = keys.map((agentKey) => ({
      agentKey,
      corpusRevision: 'corpus-v1',
      specialistRevision: 'specialist-v1',
      truePositives: 8,
      falsePositives: 2,
      falseNegatives: 2,
    }));

    floors[0] = { ...floors[0]!, minimumPrecision: 0.9 };
    measurements[1] = { ...measurements[1]!, specialistRevision: 'specialist-old' };
    const firstFloor = floors[0]! as { minimumPrecision: number };
    const firstMeasurement = measurements[0]! as { truePositives: number };
    floors[1] = new Proxy(floors[1]!, {
      getOwnPropertyDescriptor(target, property) {
        if (property === 'agentKey') firstFloor.minimumPrecision = 0;
        return Reflect.getOwnPropertyDescriptor(target, property);
      },
    });
    measurements[1] = new Proxy(measurements[1]!, {
      getOwnPropertyDescriptor(target, property) {
        if (property === 'agentKey') firstMeasurement.truePositives = 100;
        return Reflect.getOwnPropertyDescriptor(target, property);
      },
    });

    const report = reportCatalogFloorCoverage(floors, measurements);
    expect(report.entries.map(({ agentKey }) => agentKey)).toEqual(keys);
    expect(report.entries[0]).toMatchObject({
      status: 'below_target',
      minimumPrecision: 0.9,
      precision: 0.8,
      recall: 0.8,
    });
    expect(report.entries[1]!.status).toBe('incomparable_revision');
    expect(report.summary).toEqual({
      missing_floor: 0,
      missing_measurement: 0,
      incomparable_revision: 1,
      below_target: 1,
      measured_success: keys.length - 2,
    });
  });

  it('rejects duplicate identities and accessor rows without invoking them', () => {
    const key = AGENT_CATALOG[0]!.key;
    const floor = {
      agentKey: key,
      floorRevision: 'floor-v1',
      corpusRevision: 'corpus-v1',
      specialistRevision: 'specialist-v1',
      minimumPrecision: 0.5,
      minimumRecall: 0.5,
    };
    const measurement = {
      agentKey: key,
      corpusRevision: 'corpus-v1',
      specialistRevision: 'specialist-v1',
      truePositives: 8,
      falsePositives: 2,
      falseNegatives: 2,
    };
    expect(() => reportCatalogFloorCoverage([floor, { ...floor }], [])).toThrow();
    expect(() => reportCatalogFloorCoverage([], [measurement, { ...measurement }])).toThrow();

    let invoked = false;
    const accessorFloor = { ...floor };
    Object.defineProperty(accessorFloor, 'minimumPrecision', {
      enumerable: true,
      get() {
        invoked = true;
        return 0.5;
      },
    });
    expect(() => reportCatalogFloorCoverage([accessorFloor], [])).toThrow();
    expect(invoked).toBe(false);
  });
});
