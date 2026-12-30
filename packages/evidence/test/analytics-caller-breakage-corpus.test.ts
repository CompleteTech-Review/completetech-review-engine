import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareAnalyticsEventSchemas,
  type AnalyticsEventDeltaDiagnostic,
  type AnalyticsEventInventory,
} from '../src/analytics-event-delta.js';
import {
  compareAnalyticsEmissionRegressions,
  type AnalyticsEmissionRegression,
} from '../src/analytics-emission-regressions.js';
import type { AnalyticsEventEmissionDiagnostic } from '../src/analytics-event-emissions.js';

type SchemaLabel = Exclude<AnalyticsEventDeltaDiagnostic, { code: 'inconclusive' }>;
type CallerLabel = AnalyticsEventEmissionDiagnostic & {
  readonly code: Exclude<AnalyticsEventEmissionDiagnostic['code'], 'inconclusive'>;
};
type Site = { event: string; path: string; line: number };
type Case = {
  id: string;
  before: AnalyticsEventInventory;
  after: AnalyticsEventInventory;
  emissions: {
    event: string;
    path: string;
    line: number;
    properties: { name: string; type: string }[];
    hasDynamicProperties: boolean;
  }[];
  expectedSchema: SchemaLabel[];
  expectedNewCallers: CallerLabel[];
  expectedPersistentCallers: CallerLabel[];
  cleanControls: Site[];
  unavailable: AnalyticsEventEmissionDiagnostic[];
};

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/analytics-caller-breakage-corpus-v1/corpus.json', import.meta.url),
);

function schemaIdentity(item: SchemaLabel): string {
  switch (item.code) {
    case 'removed-event':
      return JSON.stringify([item.code, item.event]);
    case 'removed-required-property':
    case 'property-became-optional':
    case 'new-required-property':
      return JSON.stringify([item.code, item.event, item.property]);
    case 'changed-property-type':
      return JSON.stringify([
        item.code,
        item.event,
        item.property,
        item.beforeType,
        item.afterType,
      ]);
  }
}

function callerIdentity(item: CallerLabel | AnalyticsEventEmissionDiagnostic): string {
  return JSON.stringify([
    item.code,
    item.event ?? '',
    'property' in item ? (item.property ?? '') : '',
    item.path ?? '',
    item.line ?? 0,
  ]);
}

function score<T>(actual: readonly T[], expected: readonly T[], identity: (item: T) => string) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => identity(label) === identity(observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function asCallerLabels(items: readonly AnalyticsEmissionRegression[]): CallerLabel[] {
  return items
    .map(({ diagnostic }) => diagnostic)
    .filter((diagnostic): diagnostic is CallerLabel => diagnostic.code !== 'inconclusive');
}

describe('JourneyWise analytics caller breakage corpus v1', () => {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as { version: number; cases: Case[] };

  it('replays schema deltas and caller regressions against independent exact labels', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'incomplete-evidence',
      'new-required-caller-impact',
      'repaired-existing-emission',
    ]);

    const schemaActual: SchemaLabel[] = [];
    const schemaExpected: SchemaLabel[] = [];
    const newActual: CallerLabel[] = [];
    const newExpected: CallerLabel[] = [];
    const persistentActual: CallerLabel[] = [];
    const persistentExpected: CallerLabel[] = [];

    for (const item of corpus.cases) {
      const schemaResult = compareAnalyticsEventSchemas({ before: item.before, after: item.after });
      const regressionResult = compareAnalyticsEmissionRegressions({
        before: item.before,
        after: item.after,
        emissions: item.emissions,
      });
      const schema = schemaResult.diagnostics.filter(
        (diagnostic): diagnostic is SchemaLabel => diagnostic.code !== 'inconclusive',
      );
      const fresh = asCallerLabels(regressionResult.newFailures);
      const persistent = asCallerLabels(regressionResult.persistentFailures);
      const unavailable = [...regressionResult.newFailures, ...regressionResult.persistentFailures]
        .map(({ diagnostic }) => diagnostic)
        .filter((diagnostic) => diagnostic.code === 'inconclusive');

      expect(
        score(schema, item.expectedSchema, schemaIdentity),
        `${item.id}: schema`,
      ).toMatchObject({
        falsePositives: 0,
        misses: 0,
      });
      expect(
        score(fresh, item.expectedNewCallers, callerIdentity),
        `${item.id}: new callers`,
      ).toMatchObject({
        falsePositives: 0,
        misses: 0,
      });
      expect(
        score(persistent, item.expectedPersistentCallers, callerIdentity),
        `${item.id}: persistent callers`,
      ).toMatchObject({ falsePositives: 0, misses: 0 });
      expect(unavailable, `${item.id}: unavailable evidence`).toEqual(item.unavailable);

      const observedSites = [...fresh, ...persistent].map(({ event, path, line }) => ({
        event,
        path,
        line,
      }));
      for (const control of item.cleanControls) {
        expect(
          observedSites,
          `${item.id}: clean control ${control.path}:${control.line}`,
        ).not.toContainEqual(control);
      }

      schemaActual.push(...schema);
      schemaExpected.push(...item.expectedSchema);
      newActual.push(...fresh);
      newExpected.push(...item.expectedNewCallers);
      persistentActual.push(...persistent);
      persistentExpected.push(...item.expectedPersistentCallers);
    }

    expect(score(schemaActual, schemaExpected, schemaIdentity)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(newActual, newExpected, callerIdentity)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(persistentActual, persistentExpected, callerIdentity)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('turns a perturbed caller label into one extra result and one miss', () => {
    const item = corpus.cases.find(({ id }) => id === 'new-required-caller-impact')!;
    const observed = asCallerLabels(
      compareAnalyticsEmissionRegressions({
        before: item.before,
        after: item.after,
        emissions: item.emissions,
      }).newFailures,
    );
    const altered = item.expectedNewCallers.map((label, index) =>
      index === 0 ? { ...label, event: 'other_event' } : label,
    );
    expect(score(observed, altered, callerIdentity)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
