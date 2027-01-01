import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareTokenRateRevisionImpact,
  type TokenRateRevisionImpactPair,
} from '../src/token-rate-revision-impact.js';
import type { TokenRate } from '../src/token-cost-estimate.js';

type Fraction = { numerator: string; denominator: string };
type Expected = {
  pairId: string;
  input: Fraction;
  output: Fraction;
  combined: Fraction;
};
type CorpusCase = {
  id: string;
  description: string;
  rates: TokenRate[];
  pairs: TokenRateRevisionImpactPair[];
  expected: Expected[];
  diagnostics?: { code: string; id: string }[];
};
type Corpus = { schemaVersion: number; corpusId: string; cases: CorpusCase[] };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/rate-revision-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'output-growth-outweighs-input-saving',
  'input-saving-exactly-offset',
  'equivalent-price-different-denominators',
  'zero-workload',
  'missing-price-unmeasured',
  'incompatible-currency-unmeasured',
];
const provenance = { repository: 'fictional-evaluation', revision: 'corpus-v1' };

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('rate-revision-corpus-v1');
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  for (const item of corpus.cases) {
    expect(new Set(item.pairs.map(({ id }) => id)).size, `${item.id}: unique pair IDs`).toBe(
      item.pairs.length,
    );
    expect(new Set(item.expected.map(({ pairId }) => pairId)).size).toBe(item.expected.length);
  }
  return corpus;
}

function score(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(observation);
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

function label(caseId: string, pairId: string): string {
  return `${caseId}/${pairId}`;
}

describe('CostWise rate revision evaluation corpus v1', () => {
  it('checks independently authored exact component changes and scores cost increases', () => {
    const corpus = loadCorpus();
    const expectedIncreaseLabels: string[] = [];
    const actualIncreaseLabels: string[] = [];
    let measuredPairs = 0;

    for (const item of corpus.cases) {
      const report = compareTokenRateRevisionImpact(
        { rates: item.rates, pairs: item.pairs },
        provenance,
      ).report;
      expect(report.diagnostics, `${item.id}: diagnostics`).toEqual(item.diagnostics ?? []);
      expect(report.comparisons).toHaveLength(item.expected.length);

      for (const expected of item.expected) {
        const comparison = report.comparisons.find(({ id }) => id === expected.pairId);
        expect(comparison, `${item.id}/${expected.pairId}: comparison exists`).toBeDefined();
        expect(comparison!.input.change).toEqual(expected.input);
        expect(comparison!.output.change).toEqual(expected.output);
        expect(comparison!.combined).toEqual(expected.combined);

        const inputSign = BigInt(expected.input.numerator);
        const outputSign = BigInt(expected.output.numerator);
        const combinedSign = BigInt(expected.combined.numerator);
        expect(inputSign < 0n ? -1 : inputSign > 0n ? 1 : 0).toBe(
          BigInt(comparison!.input.change.numerator) < 0n
            ? -1
            : BigInt(comparison!.input.change.numerator) > 0n
              ? 1
              : 0,
        );
        expect(outputSign < 0n ? -1 : outputSign > 0n ? 1 : 0).toBe(
          BigInt(comparison!.output.change.numerator) < 0n
            ? -1
            : BigInt(comparison!.output.change.numerator) > 0n
              ? 1
              : 0,
        );
        expect(combinedSign > 0n).toBe(BigInt(comparison!.combined.numerator) > 0n);
        measuredPairs++;
        if (combinedSign > 0n) expectedIncreaseLabels.push(label(item.id, expected.pairId));
        if (BigInt(comparison!.combined.numerator) > 0n)
          actualIncreaseLabels.push(label(item.id, comparison!.id));
      }
    }

    expect(measuredPairs).toBe(4);
    const measured = score(expectedIncreaseLabels, actualIncreaseLabels);
    expect(measured).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a changed pair label as one miss and one extra', () => {
    const corpus = loadCorpus();
    const expected = corpus.cases.flatMap((item) =>
      item.expected
        .filter(({ combined }) => BigInt(combined.numerator) > 0n)
        .map(({ pairId }) => label(item.id, pairId)),
    );
    const actual = [...expected];
    actual[0] = label('output-growth-outweighs-input-saving', 'wrong-workload');
    expect(score(expected, actual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
