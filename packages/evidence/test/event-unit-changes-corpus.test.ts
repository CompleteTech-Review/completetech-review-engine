import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ANALYTICS_PROPERTY_UNIT_DRIFT_VERSION,
  compareAnalyticsPropertyUnits,
  type AnalyticsPropertyUnitDriftDiagnostic,
  type AnalyticsPropertyUnitDriftInput,
} from '../src/analytics-property-unit-drift.js';

type Case = {
  id: string;
  kind: 'defect' | 'clean';
  input: AnalyticsPropertyUnitDriftInput;
  expectedStatus: 'complete' | 'inconclusive';
  expected: AnalyticsPropertyUnitDriftDiagnostic[];
};

type PrDiagnostics = {
  id: string;
  expected: readonly AnalyticsPropertyUnitDriftDiagnostic[];
  actual: readonly AnalyticsPropertyUnitDriftDiagnostic[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/event-unit-changes-v1/corpus.json', import.meta.url),
);

const diagnosticKey = (diagnostic: AnalyticsPropertyUnitDriftDiagnostic) => {
  switch (diagnostic.code) {
    case 'changed-property-unit':
      return JSON.stringify([
        diagnostic.code,
        diagnostic.event,
        diagnostic.property,
        diagnostic.type,
        diagnostic.beforeUnit,
        diagnostic.afterUnit,
        diagnostic.beforeSource,
        diagnostic.afterSource,
        diagnostic.evidenceLevel,
      ]);
    case 'removed-event':
      return JSON.stringify([diagnostic.code, diagnostic.event, diagnostic.evidenceLevel]);
    case 'removed-property':
      return JSON.stringify([
        diagnostic.code,
        diagnostic.event,
        diagnostic.property,
        diagnostic.beforeSource,
        diagnostic.evidenceLevel,
      ]);
    case 'unknown-unit':
      return JSON.stringify([
        diagnostic.code,
        diagnostic.event,
        diagnostic.property,
        diagnostic.type,
        diagnostic.beforeUnit ?? null,
        diagnostic.afterUnit ?? null,
        diagnostic.beforeSource,
        diagnostic.afterSource,
        diagnostic.evidenceLevel,
      ]);
    case 'inconclusive':
      return JSON.stringify([diagnostic.code, diagnostic.reason, diagnostic.evidenceLevel]);
  }
};

function scoreByPr(cases: readonly PrDiagnostics[]) {
  let truePositives = 0;
  let falsePositives = 0;
  let misses = 0;

  for (const item of cases) {
    const remaining = item.expected.map(diagnosticKey);
    const actualKeys = item.actual.map(diagnosticKey);
    let prMatches = 0;

    for (const key of actualKeys) {
      const index = remaining.indexOf(key);
      if (index < 0) continue;
      prMatches += 1;
      remaining.splice(index, 1);
    }

    truePositives += prMatches;
    falsePositives += actualKeys.length - prMatches;
    misses += remaining.length;
  }

  const totalActual = truePositives + falsePositives;
  const totalExpected = truePositives + misses;

  return {
    truePositives,
    falsePositives,
    misses,
    precision: totalActual ? truePositives / totalActual : null,
    recall: totalExpected ? truePositives / totalExpected : null,
  };
}

describe('event unit changes evaluation corpus v1', () => {
  it('matches every independent label and scores exact matches within each PR', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };

    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual(
      [
        'moved-source-unchanged-unit',
        'ms-to-s-unit-drift',
        'newly-introduced-field',
        'percent-to-ratio-unit-drift',
        'sibling-event-only-change',
      ].sort(),
    );

    const evaluated: PrDiagnostics[] = [];
    for (const item of corpus.cases) {
      const result = compareAnalyticsPropertyUnits(item.input);
      expect(result.validatorVersion, item.id).toBe(ANALYTICS_PROPERTY_UNIT_DRIFT_VERSION);
      expect(result.status, item.id).toBe(item.expectedStatus);
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      expect(result.diagnostics, item.id).toEqual(item.expected);
      evaluated.push({
        id: item.id,
        expected: item.expected,
        actual: result.diagnostics,
      });
    }

    const baseline = scoreByPr(evaluated);
    console.info('event-unit-changes exact scores', baseline);
    expect(baseline).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    expect(
      corpus.cases.find((item) => item.id === 'moved-source-unchanged-unit')?.expected,
    ).toEqual([]);
    expect(corpus.cases.find((item) => item.id === 'newly-introduced-field')?.expected).toEqual([]);
    expect(corpus.cases.find((item) => item.id === 'sibling-event-only-change')?.expected).toEqual([
      {
        code: 'changed-property-unit',
        event: 'upload_completed',
        property: 'duration',
        type: 'number',
        beforeUnit: 'ms',
        afterUnit: 's',
        beforeSource: { path: 'schemas/upload/completed.json', line: 8 },
        afterSource: { path: 'schemas/upload/transfer.json', line: 19 },
        evidenceLevel: 'model_inferred',
      },
    ]);

    const withDuplicate = evaluated.map((item) =>
      item.id === 'ms-to-s-unit-drift'
        ? { ...item, actual: [...item.actual, item.actual[0]!] }
        : item,
    );
    expect(scoreByPr(withDuplicate)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 0,
      precision: 0.75,
      recall: 1,
    });

    const withDrop = evaluated.map((item) =>
      item.id === 'percent-to-ratio-unit-drift' ? { ...item, actual: [] } : item,
    );
    expect(scoreByPr(withDrop)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 2 / 3,
    });
  });
});
