import { describe, expect, it } from 'vitest';
import { AGENT_CATALOG } from '@ctr/core';
import {
  reportCatalogConformanceSummary,
  type CatalogConformanceResult,
} from '../src/catalog-conformance-summary.js';
import { type CatalogFloor, type CatalogMeasurement } from '../src/catalog-floor-coverage.js';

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

const conformance = (): CatalogConformanceResult[] =>
  AGENT_CATALOG.map(({ key }) => ({
    agentKey: key,
    specialistRevision: 'specialist-v1',
    status: 'passed',
  }));

describe('catalog conformance summary', () => {
  it('passes only when all thirty catalog agents have current conformance and meet their floors', () => {
    const result = reportCatalogConformanceSummary(floors(), measurements(), conformance());
    expect(result.entries).toHaveLength(30);
    expect(result.entries.map(({ agentKey }) => agentKey)).toEqual(
      AGENT_CATALOG.map(({ key }) => key),
    );
    expect(result.allPassed).toBe(true);
    expect(result.summary).toMatchObject({
      passed: 30,
      missing_measurement: 0,
      below_target: 0,
      conformance_missing: 0,
      conformance_stale: 0,
      conformance_failed: 0,
    });
  });

  it('marks conformance stale when its explicit specialist revision differs from the measurement', () => {
    const outcomes = conformance();
    outcomes[0] = { ...outcomes[0]!, specialistRevision: 'specialist-old' };
    const result = reportCatalogConformanceSummary(floors(), measurements(), outcomes);
    expect(result.entries[0]).toMatchObject({
      qualityStatus: 'measured_success',
      conformanceStatus: 'stale',
    });
    expect(result.allPassed).toBe(false);
    expect(result.summary.conformance_stale).toBe(1);
  });

  it('keeps failed conformance separate from good quality scores', () => {
    const outcomes = conformance();
    outcomes[0] = { ...outcomes[0]!, status: 'failed' };
    const result = reportCatalogConformanceSummary(floors(), measurements(), outcomes);
    expect(result.entries[0]).toMatchObject({
      qualityStatus: 'measured_success',
      conformanceStatus: 'failed',
    });
    expect(result.summary.conformance_failed).toBe(1);
    expect(result.allPassed).toBe(false);
  });

  it('keeps a passing manifest without a floor distinct from a pass', () => {
    const inputFloors = floors().slice(1);
    const result = reportCatalogConformanceSummary(inputFloors, measurements(), conformance());
    expect(result.entries[0]).toMatchObject({
      qualityStatus: 'missing_floor',
      conformanceStatus: 'passed',
    });
    expect(result.allPassed).toBe(false);
  });

  it('reports missing measurement separately from missing conformance', () => {
    const result = reportCatalogConformanceSummary(
      floors(),
      measurements().slice(1),
      conformance().slice(1),
    );
    expect(result.entries[0]).toMatchObject({
      qualityStatus: 'missing_measurement',
      conformanceStatus: 'missing',
    });
    expect(result.summary.missing_measurement).toBe(1);
    expect(result.summary.conformance_missing).toBe(1);
  });

  it('rejects duplicate and unknown conformance keys', () => {
    expect(() =>
      reportCatalogConformanceSummary(floors(), measurements(), [
        ...conformance(),
        conformance()[0]!,
      ]),
    ).toThrow();
    expect(() =>
      reportCatalogConformanceSummary(floors(), measurements(), [
        { ...conformance()[0]!, agentKey: 'unknown' },
      ]),
    ).toThrow();
  });
});
