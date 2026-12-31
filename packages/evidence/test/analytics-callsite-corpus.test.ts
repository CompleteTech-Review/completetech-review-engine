import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareAnalyticsEmissionRegressions,
  type AnalyticsEmissionRegression,
} from '../src/analytics-emission-regressions.js';
import type { AnalyticsEventInventory } from '../src/analytics-event-delta.js';
import type {
  AnalyticsEventEmission,
  AnalyticsEventEmissionDiagnostic,
} from '../src/analytics-event-emissions.js';

type CaseCategory = 'regression' | 'persistent' | 'clean' | 'unknown';

type ExpectedDiagnostic = {
  path: string;
  line: number;
  event: string;
  property: string;
  code: AnalyticsEventEmissionDiagnostic['code'];
  reason?: 'incomplete-schema' | 'dynamic-properties';
};

type CorpusCase = {
  id: string;
  category: CaseCategory;
  description: string;
  before: AnalyticsEventInventory;
  after: AnalyticsEventInventory;
  emissions: AnalyticsEventEmission[];
  expectedStatus: 'complete' | 'inconclusive';
  expectedNewFailures: ExpectedDiagnostic[];
  expectedPersistentFailures: ExpectedDiagnostic[];
};

type ScopedObservation = ExpectedDiagnostic & { caseId: string };

type Ratio = {
  numerator: number;
  denominator: number;
  value: number | null;
};

type Score = {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: Ratio;
  recall: Ratio;
};

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/analytics-callsite-corpus-v1/corpus.json', import.meta.url),
);

const requiredIds = [
  'newly-required-property',
  'incompatible-property-type',
  'persistent-failure-only',
  'corrected-revision-clean',
  'dynamic-values-unknown',
  'incomplete-schema-unknown',
];

function loadCorpus(): { version: number; cases: CorpusCase[] } {
  return JSON.parse(readFileSync(corpusPath, 'utf8')) as {
    version: number;
    cases: CorpusCase[];
  };
}

function toObservation(
  caseId: string,
  diagnostic: AnalyticsEventEmissionDiagnostic,
): ScopedObservation {
  const property =
    diagnostic.code === 'incompatible-property-type' ||
    diagnostic.code === 'missing-required-property' ||
    diagnostic.code === 'inconclusive'
      ? (diagnostic.property ?? '')
      : '';
  const base: ScopedObservation = {
    caseId,
    path: diagnostic.path ?? '',
    line: diagnostic.line ?? 0,
    event: diagnostic.event ?? '',
    property,
    code: diagnostic.code,
  };
  return diagnostic.code === 'inconclusive' ? { ...base, reason: diagnostic.reason } : base;
}

function failureIdentity(item: ScopedObservation): string {
  return JSON.stringify([
    item.caseId,
    item.path,
    item.line,
    item.event,
    item.property,
    item.code,
    item.reason ?? '',
  ]);
}

function ratio(numerator: number, denominator: number): Ratio {
  return {
    numerator,
    denominator,
    value: denominator > 0 ? numerator / denominator : null,
  };
}

function scoreOneToOne(
  actual: readonly ScopedObservation[],
  expected: readonly ScopedObservation[],
): Score {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const key = failureIdentity(observation);
    const index = remaining.findIndex((label) => failureIdentity(label) === key);
    if (index < 0) continue;
    truePositives += 1;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: ratio(truePositives, actual.length),
    recall: ratio(truePositives, expected.length),
  };
}

function observe(caseId: string, entries: readonly AnalyticsEmissionRegression[]) {
  return entries.map(({ diagnostic }) => toObservation(caseId, diagnostic));
}

describe('JourneyWise analytics call-site corpus v1', () => {
  it('replays normalized call sites against independent labels and separates persistent and unknown cases', () => {
    const corpus = loadCorpus();
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const actualNewComplete: ScopedObservation[] = [];
    const expectedNewComplete: ScopedObservation[] = [];
    const actualPersistentComplete: ScopedObservation[] = [];
    const expectedPersistentComplete: ScopedObservation[] = [];
    const cleanCaseIds: string[] = [];
    const unknownCaseIds: string[] = [];
    const persistentOnlyCaseIds: string[] = [];

    for (const item of corpus.cases) {
      const result = compareAnalyticsEmissionRegressions({
        before: item.before,
        after: item.after,
        emissions: item.emissions,
      });

      expect(result.evidenceLevel, `${item.id}: evidenceLevel`).toBe('model_inferred');
      expect(result.status, `${item.id}: status`).toBe(item.expectedStatus);

      const observedNew = observe(item.id, result.newFailures);
      const observedPersistent = observe(item.id, result.persistentFailures);
      const expectedNew = item.expectedNewFailures.map((label) => ({ caseId: item.id, ...label }));
      const expectedPersistent = item.expectedPersistentFailures.map((label) => ({
        caseId: item.id,
        ...label,
      }));

      // Verify persistent failures never appear in newFailures.
      const newKeys = new Set(observedNew.map(failureIdentity));
      for (const persistent of observedPersistent) {
        expect(newKeys.has(failureIdentity(persistent)), `${item.id}: persistent leak`).toBe(false);
      }

      const newScore = scoreOneToOne(observedNew, expectedNew);
      expect(newScore.falsePositives, `${item.id}: unexpected new failure`).toBe(0);
      expect(newScore.misses, `${item.id}: missing new failure`).toBe(0);

      const persistentScore = scoreOneToOne(observedPersistent, expectedPersistent);
      expect(persistentScore.falsePositives, `${item.id}: unexpected persistent failure`).toBe(0);
      expect(persistentScore.misses, `${item.id}: missing persistent failure`).toBe(0);

      if (result.status === 'inconclusive') {
        unknownCaseIds.push(item.id);
        continue;
      }

      actualNewComplete.push(...observedNew);
      expectedNewComplete.push(...expectedNew);
      actualPersistentComplete.push(...observedPersistent);
      expectedPersistentComplete.push(...expectedPersistent);

      if (observedNew.length === 0 && observedPersistent.length === 0) {
        cleanCaseIds.push(item.id);
      } else if (observedNew.length === 0 && observedPersistent.length > 0) {
        persistentOnlyCaseIds.push(item.id);
      }
    }

    // Complete new-failure regression score with explicit denominators.
    expect(scoreOneToOne(actualNewComplete, expectedNewComplete)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: { numerator: 4, denominator: 4, value: 1 },
      recall: { numerator: 4, denominator: 4, value: 1 },
    });

    // Persistent failures are tracked independently and do not inflate regression counts.
    expect(scoreOneToOne(actualPersistentComplete, expectedPersistentComplete)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: { numerator: 3, denominator: 3, value: 1 },
      recall: { numerator: 3, denominator: 3, value: 1 },
    });

    // Unknown cases (dynamic values, incomplete schema) are kept separate from clean cases.
    expect(cleanCaseIds).toEqual(['corrected-revision-clean']);
    expect(persistentOnlyCaseIds).toEqual(['persistent-failure-only']);
    expect(unknownCaseIds.sort()).toEqual(['dynamic-values-unknown', 'incomplete-schema-unknown']);
  });

  it('detects both a false positive and a miss when an expected label is perturbed', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(({ id }) => id === 'newly-required-property');
    expect(item).toBeDefined();

    const result = compareAnalyticsEmissionRegressions({
      before: item!.before,
      after: item!.after,
      emissions: item!.emissions,
    });
    const observed = observe(item!.id, result.newFailures);
    const expected = item!.expectedNewFailures.map((label) => ({ caseId: item!.id, ...label }));

    // Perturb one label's line number to verify one-to-one identity scoring catches extras and misses.
    const perturbed = expected.map((label, index) =>
      index === 0 ? { ...label, line: label.line + 1 } : label,
    );

    expect(scoreOneToOne(observed, perturbed)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: { numerator: 2, denominator: 3, value: 2 / 3 },
      recall: { numerator: 2, denominator: 3, value: 2 / 3 },
    });
  });

  it('distinguishes identical property names across different events and duplicate call sites', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(({ id }) => id === 'newly-required-property');
    expect(item).toBeDefined();

    const result = compareAnalyticsEmissionRegressions({
      before: item!.before,
      after: item!.after,
      emissions: item!.emissions,
    });
    const observed = observe(item!.id, result.newFailures);

    // Neither invoice_issued nor the preexisting amount failure on checkout_submitted appears as a new failure.
    expect(observed.some((entry) => entry.event === 'invoice_issued')).toBe(false);
    expect(observed.some((entry) => entry.property === 'amount')).toBe(false);

    // Both call-site locations for checkout_submitted report the newly required currency property.
    expect(
      observed
        .filter((entry) => entry.property === 'currency')
        .map((entry) => `${entry.path}:${entry.line}`)
        .sort(),
    ).toEqual(['src/checkout/express.ts:18', 'src/checkout/submit.ts:42']);
  });
});
