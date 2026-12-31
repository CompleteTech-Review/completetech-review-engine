import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  TOKEN_COST_ESTIMATOR_VERSION,
  type TokenCostProvenance,
  type TokenRate,
} from '../src/token-cost-estimate.js';
import {
  splitTokenEstimateAttribution,
  TOKEN_ESTIMATE_ATTRIBUTION_SPLIT_VERSION,
  type TokenEstimateAttributionComparison as Comparison,
  type TokenEstimateAttributionFraction as Fraction,
  type TokenEstimateAttributionPair as Pair,
  type TokenEstimateAttributionSplitResult,
} from '../src/token-estimate-attribution-split.js';

type Diagnostic = TokenEstimateAttributionSplitResult['report']['diagnostics'][number];
type CorpusCase = { id: string; pair: Omit<Pair, 'id'> } & (
  | { category: 'scored'; expected: Omit<Comparison, 'id'> }
  | { category: 'unavailable'; expected: Omit<Diagnostic, 'id'> }
);

const corpusPath = new URL(
  '../../../fixtures/evaluation/token-price-volume-corpus-v1/corpus.json',
  import.meta.url,
);

function loadCorpus() {
  return JSON.parse(readFileSync(corpusPath, 'utf8')) as {
    version: number;
    provenance: TokenCostProvenance;
    rates: TokenRate[];
    cases: CorpusCase[];
  };
}

function score<T>(expected: readonly T[], actual: readonly T[]) {
  const remaining = [...expected];
  for (const item of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(item, label));
    if (index >= 0) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function expectSum(left: Fraction, right: Fraction, sum: Fraction, context: string) {
  const a = BigInt(left.denominator);
  const b = BigInt(right.denominator);
  expect(
    (BigInt(left.numerator) * b + BigInt(right.numerator) * a) * BigInt(sum.denominator),
    context,
  ).toBe(BigInt(sum.numerator) * a * b);
}

// Cross-check the literal net using only the two endpoint costs, without splitting them.
function endpoint(rates: TokenRate[], binding: Pair['old'], counts: Pair['before']): Fraction {
  const rate = rates.find((r) => r.model === binding.model && r.revision === binding.revision)!;
  return {
    numerator: (
      BigInt(counts.input) * BigInt(rate.inputMinor) +
      BigInt(counts.output) * BigInt(rate.outputMinor)
    ).toString(),
    denominator: rate.tokensPerRate,
  };
}

function replay() {
  const { version, rates, provenance, cases } = loadCorpus();
  expect(version).toBe(1);
  const ids = cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.sort()).toEqual([
    'incompatible-currency',
    'missing-revision',
    'opposing-directions',
    'price-rise-offset',
    'unchanged-counts',
    'unequal-denominators',
    'zero-volume',
  ]);

  const pairs = cases.map(({ id, pair }) => ({ ...pair, id }));
  const snapshot = structuredClone({ rates, pairs, provenance });
  const result = splitTokenEstimateAttribution({ rates, pairs }, provenance);
  expect({ rates, pairs, provenance }).toStrictEqual(snapshot);
  expect(result.provenance).toStrictEqual(provenance);
  expect(result.report).toMatchObject({
    kind: 'token-estimate-attribution-split',
    version: TOKEN_ESTIMATE_ATTRIBUTION_SPLIT_VERSION,
    estimatorVersion: TOKEN_COST_ESTIMATOR_VERSION,
    evidenceLevel: 'static_tool',
  });
  return { cases, rates, pairs, provenance, result };
}

describe('CostWise token price and volume corpus v1', () => {
  it('matches each full attribution once and counts unavailable evidence separately', () => {
    const { cases, rates, result } = replay();
    const { comparisons, diagnostics } = result.report;
    const scored: Comparison[] = [];
    const unavailable: Diagnostic[] = [];
    for (const item of cases) {
      const { id, pair } = item;
      if (item.category === 'unavailable') {
        const label = { ...item.expected, id };
        unavailable.push(label);
        expect(
          diagnostics.filter((item) => item.id === id),
          id,
        ).toStrictEqual([label]);
        expect(
          comparisons.some((item) => item.id === id),
          id,
        ).toBe(false);
        continue;
      }
      expect(item.category, id).toBe('scored');
      const label = { ...item.expected, id };
      scored.push(label);
      const actual = comparisons.find((comparison) => comparison.id === id)!;
      expect(actual, id).toStrictEqual(label);
      for (const side of ['input', 'output'] as const) {
        const { volume, rate, total } = actual[side];
        expectSum(volume, rate, total, `${id} ${side}`);
      }
      const net = item.expected.combined;
      expectSum(actual.input.total, actual.output.total, net, id);
      expectSum(
        endpoint(rates, pair.old, pair.before),
        net,
        endpoint(rates, pair.new, pair.after),
        id,
      );
    }

    expect(score(scored, comparisons)).toEqual({
      truePositives: 5,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(unavailable, diagnostics)).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps the full report stable when rates and pairs are reversed', () => {
    const { rates, pairs, provenance, result } = replay();
    expect(
      splitTokenEstimateAttribution(
        { rates: rates.toReversed(), pairs: pairs.toReversed() },
        provenance,
      ),
    ).toStrictEqual(result);
  });

  it('counts a wrong split with the correct net as one miss and one extra', () => {
    const { cases, result } = replay();
    const sample = cases.find((item) => item.id === 'price-rise-offset')!;
    if (sample.category !== 'scored') throw new Error('Expected a scored price rise');
    const label = { ...sample.expected, id: sample.id };
    const actual = result.report.comparisons.find(({ id }) => id === sample.id)!;
    const { volume, rate } = actual.input;
    const wrong = { ...actual, input: { ...actual.input, volume: rate, rate: volume } };
    expect(score([label], [wrong])).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(score([label], [actual, actual])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
