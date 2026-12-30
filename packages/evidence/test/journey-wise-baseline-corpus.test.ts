import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareAnalyticsEventSchemas,
  type AnalyticsEventDeltaDiagnostic,
  type AnalyticsEventInventory,
} from '../src/analytics-event-delta.js';

type Label = Exclude<AnalyticsEventDeltaDiagnostic, { code: 'inconclusive' }>;
type Case = {
  id: string;
  description: string;
  before: AnalyticsEventInventory;
  after: AnalyticsEventInventory;
  expected: Label[];
};
const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/journey-wise-baseline-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'checkout-contract-break',
  'signup-property-type-break',
  'unchanged-control',
  'checkout-corrected-follow-up',
];

function identity(item: Label): string {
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

function score(actual: readonly Label[], expected: readonly Label[]) {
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

describe('JourneyWise analytics event baseline corpus v1', () => {
  it('replays each fictional contract pair against independent exact-identity labels', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    let actualTotal: Label[] = [];
    let expectedTotal: Label[] = [];
    for (const item of corpus.cases) {
      const result = compareAnalyticsEventSchemas({ before: item.before, after: item.after });
      expect(result.status, `${item.id}: complete declarations`).toBe('complete');
      const actual = result.diagnostics.filter(
        (diagnostic): diagnostic is Label => diagnostic.code !== 'inconclusive',
      );
      const caseScore = score(actual, item.expected);
      expect(caseScore.falsePositives, `${item.id}: unexpected observations`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing labels`).toBe(0);
      actualTotal = [...actualTotal, ...actual];
      expectedTotal = [...expectedTotal, ...item.expected];
    }

    const measured = score(actualTotal, expectedTotal);
    expect(measured).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a changed exact event/change label as both one false positive and one miss', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as { cases: Case[] };
    const item = corpus.cases.find(({ id }) => id === 'checkout-contract-break');
    expect(item).toBeDefined();
    const observed = compareAnalyticsEventSchemas({ before: item!.before, after: item!.after })
      .diagnostics as Label[];
    const altered = item!.expected.map((label, index) =>
      index === 0 ? { ...label, event: 'profile_saved' } : label,
    );
    expect(score(observed, altered)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
