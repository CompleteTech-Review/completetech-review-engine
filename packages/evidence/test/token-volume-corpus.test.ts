import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { TokenRate } from '../src/token-cost-estimate.js';
import {
  estimateTokenCostVolumeEnvelope,
  type TokenCostVolumeBound,
  type TokenCostVolumeCurrencyEnvelope,
  type TokenCostVolumeItem,
} from '../src/token-cost-volume-envelope.js';

type Workload = { id: string; items: TokenCostVolumeItem[] };
type Amounts = { added: string; reduced: string; net: string };
type Classification = 'guaranteed' | 'possible' | 'non-increase' | 'incomplete';
type Label = {
  id: string;
  missingPrices: { model: string; revision: string }[];
  currencies: {
    currency: string;
    classification: Classification;
    lower: Amounts;
    upper: Amounts;
  }[];
};

const directory = new URL('../../../fixtures/evaluation/token-volume-corpus-v1/', import.meta.url);
const corpus = JSON.parse(readFileSync(new URL('corpus.json', directory), 'utf8')) as {
  version: number;
  rates: TokenRate[];
  cases: Workload[];
};
const expected = JSON.parse(readFileSync(new URL('expected.json', directory), 'utf8')) as {
  version: number;
  cases: Label[];
};

function fraction(n: bigint, d: bigint): string {
  let a = n < 0n ? -n : n;
  let b = d;
  while (b) [a, b] = [b, a % b];
  return `${n / a}/${d / a}`;
}

// Work in one integer scale per currency. Retain every call vector, including interior counts.
function enumerate(items: TokenCostVolumeItem[], currency: string) {
  const priced = items.flatMap((item) => {
    const rate = corpus.rates.find(
      (r) => r.model === item.model && r.revision === item.revision && r.currency === currency,
    );
    return rate ? [{ item, rate }] : [];
  });
  expect(priced.length).toBeGreaterThan(0);
  const scale = priced.reduce((d, { rate }) => d * BigInt(rate.tokensPerRate), 1n);
  let totals = [{ added: 0n, reduced: 0n, net: 0n }];
  for (const { item, rate } of priced) {
    const { before, after, calls } = item;
    const unit = scale / BigInt(rate.tokensPerRate);
    const input = (BigInt(after.input) - BigInt(before.input)) * BigInt(rate.inputMinor) * unit;
    const output = (BigInt(after.output) - BigInt(before.output)) * BigInt(rate.outputMinor) * unit;
    const min = BigInt(calls.min);
    const max = BigInt(calls.max);
    expect(min <= max && BigInt(totals.length) * (max - min + 1n) <= 1000n).toBe(true);
    const next: typeof totals = [];
    for (const previous of totals) {
      for (let count = min; count <= max; count++) {
        let { added, reduced } = previous;
        for (const delta of [input * count, output * count]) {
          if (delta > 0n) added += delta;
          else reduced -= delta;
        }
        next.push({ added, reduced, net: added - reduced });
      }
    }
    totals = next;
  }

  // Ascending calls and a stable sort keep first/last witnesses for zero-net ties.
  totals.sort((a, b) => (a.net < b.net ? -1 : a.net > b.net ? 1 : 0));
  const normalize = ({ added, reduced, net }: (typeof totals)[number]) => ({
    added: fraction(added, scale),
    reduced: fraction(reduced, scale),
    net: fraction(net, scale),
  });
  return {
    itemCount: priced.length,
    lower: normalize(totals[0]!),
    upper: normalize(totals.at(-1)!),
  };
}

function amounts({ added, reduced, net }: TokenCostVolumeBound): Amounts {
  return {
    added: `${added.numerator}/${added.denominator}`,
    reduced: `${reduced.numerator}/${reduced.denominator}`,
    net: `${net.numerator}/${net.denominator}`,
  };
}

function classify(row: TokenCostVolumeCurrencyEnvelope, partial: boolean): Classification {
  if (partial) return 'incomplete';
  if (BigInt(row.lower.net.numerator) > 0n) return 'guaranteed';
  return BigInt(row.upper.net.numerator) > 0n ? 'possible' : 'non-increase';
}

type Pair = { id: string; currency: string };

function score(labels: Pair[], predictions: Pair[]) {
  const remaining = [...labels];
  let truePositives = 0;
  for (const { id, currency } of predictions) {
    const match = remaining.findIndex((p) => p.id === id && p.currency === currency);
    if (match === -1) continue;
    remaining.splice(match, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: predictions.length - truePositives,
    misses: remaining.length,
    precision: predictions.length ? truePositives / predictions.length : null,
    recall: labels.length ? truePositives / labels.length : null,
  };
}

function replay({ id, items }: Workload) {
  return estimateTokenCostVolumeEnvelope(
    { items, rates: corpus.rates },
    { repository: 'synthetic-token-volume', revision: id },
  ).report;
}

describe('CostWise token volume corpus v1', () => {
  it('pairs each workload with exactly one independent label', () => {
    expect(corpus.version).toBe(1);
    expect(expected.version).toBe(1);
    const ids = corpus.cases.map(({ id }) => id).sort();
    expect(ids).toHaveLength(11);
    expect(new Set(ids).size).toBe(ids.length);
    expect(expected.cases.map(({ id }) => id).sort()).toEqual(ids);
  });

  it.each(corpus.cases)('checks exact bounds, coverage and classification for $id', (workload) => {
    const label = expected.cases.find(({ id }) => id === workload.id)!;
    const report = replay(workload);
    const partial = label.missingPrices.length > 0;
    expect(report.evidenceLevel).toBe('static_tool');
    expect(report.coverage).toBe(partial ? 'partial' : 'complete');
    expect(report.partial).toBe(partial);
    expect(report.diagnostics).toEqual(
      label.missingPrices.map((p) => ({ code: 'missing-price', ...p })),
    );
    expect(report.itemCount).toBe(workload.items.length);
    expect(report.pricedItemCount).toBe(workload.items.length - label.missingPrices.length);
    expect(report.currencies.map((r) => r.currency)).toEqual(
      label.currencies.map((r) => r.currency),
    );
    for (const [i, row] of report.currencies.entries()) {
      const { currency, classification, lower, upper } = label.currencies[i]!;
      const exact = enumerate(workload.items, currency);
      expect(exact, currency).toMatchObject({ lower, upper });
      expect(
        { itemCount: row.itemCount, lower: amounts(row.lower), upper: amounts(row.upper) },
        currency,
      ).toEqual(exact);
      expect(classify(row, report.partial), currency).toBe(classification);
    }
  });

  it('scores guaranteed increases by case and currency and separates partial workloads', () => {
    const labels = expected.cases.flatMap(({ id, currencies }) =>
      currencies
        .filter((c) => c.classification === 'guaranteed')
        .map(({ currency }) => ({ id, currency })),
    );
    const predictions: Pair[] = [];
    let incompleteCases = 0;
    let possible = 0;
    let nonIncrease = 0;
    for (const workload of corpus.cases) {
      const report = replay(workload);
      if (report.partial) {
        incompleteCases++;
        continue;
      }
      for (const row of report.currencies) {
        const result = classify(row, report.partial);
        if (result === 'guaranteed') predictions.push({ id: workload.id, currency: row.currency });
        if (result === 'possible') possible++;
        if (result === 'non-increase') nonIncrease++;
      }
    }
    const metrics = { ...score(labels, predictions), possible, nonIncrease, incompleteCases };
    console.info('CostWise token volume corpus v1', metrics);
    expect(metrics).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
      possible: 2,
      nonIncrease: 6,
      incompleteCases: 2,
    });
  });

  it('counts duplicates and wrong identities as extras while retaining missed labels', () => {
    const usd = { id: 'one', currency: 'USD' };
    const eur = { id: 'two', currency: 'EUR' };
    expect(
      score([usd, eur], [usd, usd, { ...usd, currency: 'EUR' }, { ...eur, currency: 'USD' }]),
    ).toEqual({
      truePositives: 1,
      falsePositives: 3,
      misses: 1,
      precision: 0.25,
      recall: 0.5,
    });
  });
});
