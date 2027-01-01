import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { AnalyticsEventInventory } from '../src/analytics-event-delta.js';
import {
  compareAnalyticsEnumEmissionFit,
  type AnalyticsEnumEmissionObservation,
  type AnalyticsEnumEmissionSnapshot,
} from '../src/analytics-enum-emission-fit.js';

type ExpectedFinding = {
  code: 'incompatible-literal';
  event: string;
  property: string;
  identity: string;
  value: string;
  path: string;
  line: number;
};
type ExpectedUncertainty = {
  reason: 'dynamic-value' | 'absent-observation' | 'incomplete-inventory';
  event?: string;
  property?: string;
  identity?: string;
  path?: string;
  line?: number;
};
type CorpusCase = {
  id: string;
  category: 'seeded' | 'clean';
  description: string;
  before: AnalyticsEventInventory;
  after: AnalyticsEventInventory;
  base: AnalyticsEnumEmissionSnapshot;
  head: AnalyticsEnumEmissionSnapshot;
  expectedFindings: ExpectedFinding[];
  expectedUncertainties: ExpectedUncertainty[];
};
type Corpus = { version: number; cases: CorpusCase[] };
type FindingObservation = ExpectedFinding & { caseId: string };
type UncertaintyObservation = ExpectedUncertainty & { caseId: string };
type Score = { truePositives: number; falsePositives: number; misses: number };

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/analytics-literal-exchanges-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function readCorpus(): Corpus {
  return JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
}

function findingKey(item: FindingObservation): string {
  return JSON.stringify([
    item.caseId,
    item.code,
    item.event,
    item.property,
    item.identity,
    item.value,
    item.path,
    item.line,
  ]);
}

function uncertaintyKey(item: UncertaintyObservation): string {
  return JSON.stringify([
    item.caseId,
    item.reason,
    item.event ?? '',
    item.property ?? '',
    item.identity ?? '',
    item.path ?? '',
    item.line ?? 0,
  ]);
}

function scoreOneToOne<T>(
  actual: readonly T[],
  expected: readonly T[],
  key: (item: T) => string,
): Score {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => key(label) === key(item));
    if (index < 0) continue;
    truePositives += 1;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
  };
}

function compare(item: CorpusCase) {
  return compareAnalyticsEnumEmissionFit({
    before: item.before,
    after: item.after,
    base: item.base,
    head: item.head,
  });
}

function findingObservations(
  caseId: string,
  findings: readonly ExpectedFinding[],
): FindingObservation[] {
  return findings.map((finding) => ({ caseId, ...finding }));
}

function uncertaintyObservations(
  caseId: string,
  uncertainties: readonly ExpectedUncertainty[],
): UncertaintyObservation[] {
  return uncertainties.map((uncertainty) => ({ caseId, ...uncertainty }));
}

function histogram(emissions: readonly AnalyticsEnumEmissionObservation[]): string[] {
  return emissions
    .filter((emission) => emission.kind === 'literal')
    .map((emission) => emission.value!)
    .sort();
}

describe('JourneyWise analytics literal exchanges corpus v1', () => {
  it('scores exact findings and uncertainties, keeping unknown emissions out of clean credit', () => {
    const corpus = readCorpus();
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'exchange-with-dynamic-unknown',
      'shared-values-clean',
    ]);
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const actualFindings: FindingObservation[] = [];
    const expectedFindings: FindingObservation[] = [];
    const actualUncertainties: UncertaintyObservation[] = [];
    const expectedUncertainties: UncertaintyObservation[] = [];
    const cleanCaseIds: string[] = [];
    const unknownCaseIds: string[] = [];

    for (const item of corpus.cases) {
      const result = compare(item);
      expect(result.evidenceLevel, `${item.id}: evidence level`).toBe('model_inferred');

      const actualCaseFindings = findingObservations(item.id, result.findings);
      const expectedCaseFindings = findingObservations(item.id, item.expectedFindings);
      const actualCaseUncertainties = uncertaintyObservations(item.id, result.uncertainties);
      const expectedCaseUncertainties = uncertaintyObservations(
        item.id,
        item.expectedUncertainties,
      );

      expect(
        scoreOneToOne(actualCaseFindings, expectedCaseFindings, findingKey),
        `${item.id}: findings`,
      ).toEqual({
        truePositives: expectedCaseFindings.length,
        falsePositives: 0,
        misses: 0,
      });
      expect(
        scoreOneToOne(actualCaseUncertainties, expectedCaseUncertainties, uncertaintyKey),
        `${item.id}: uncertainties`,
      ).toEqual({ truePositives: expectedCaseUncertainties.length, falsePositives: 0, misses: 0 });

      actualFindings.push(...actualCaseFindings);
      expectedFindings.push(...expectedCaseFindings);
      actualUncertainties.push(...actualCaseUncertainties);
      expectedUncertainties.push(...expectedCaseUncertainties);

      if (result.uncertainties.length > 0) unknownCaseIds.push(item.id);
      else if (result.findings.length === 0) cleanCaseIds.push(item.id);
    }

    expect(scoreOneToOne(actualFindings, expectedFindings, findingKey)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
    });
    expect(scoreOneToOne(actualUncertainties, expectedUncertainties, uncertaintyKey)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
    });
    expect(cleanCaseIds).toEqual(['shared-values-clean']);
    expect(unknownCaseIds).toEqual(['exchange-with-dynamic-unknown']);

    const exchange = corpus.cases.find(({ id }) => id === 'exchange-with-dynamic-unknown')!;
    expect(histogram(exchange.base.emissions)).toEqual(histogram(exchange.head.emissions));
    expect(histogram(exchange.base.emissions)).toEqual(['checkout', 'legacy', 'signup']);
    expect(
      actualFindings.map(({ caseId, event, property, identity, path, line }) => [
        caseId,
        event,
        property,
        identity,
        path,
        line,
      ]),
    ).toEqual([
      [
        'exchange-with-dynamic-unknown',
        'checkout_started',
        'source',
        'checkout-main',
        'src/flows/checkout.ts',
        44,
      ],
      [
        'exchange-with-dynamic-unknown',
        'signup_started',
        'source',
        'signup-main',
        'src/signup.ts',
        20,
      ],
    ]);
  });

  it('turns a perturbed hand label into both a false positive and a miss', () => {
    const item = readCorpus().cases.find(({ id }) => id === 'exchange-with-dynamic-unknown')!;
    const result = compare(item);
    const actual = findingObservations(item.id, result.findings);
    const expected = findingObservations(item.id, item.expectedFindings);
    const perturbed = expected.map((label, index) =>
      index === 0 ? { ...label, line: label.line + 1 } : label,
    );

    expect(scoreOneToOne(actual, perturbed, findingKey)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
    });
  });
});
