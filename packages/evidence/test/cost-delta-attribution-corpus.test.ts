import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { splitTokenEstimateAttribution } from '../src/token-estimate-attribution-split.js';
import type { TokenCostProvenance, TokenRate } from '../src/token-cost-estimate.js';
import type { TokenEstimateAttributionPair } from '../src/token-estimate-attribution-split.js';

interface Effect {
  readonly item: string;
  readonly direction: 'increase' | 'decrease';
  readonly component: 'input-volume' | 'input-rate' | 'output-volume' | 'output-rate';
  readonly fraction: { readonly numerator: string; readonly denominator: string };
}
interface Case {
  readonly id: string;
  readonly kind: 'seeded' | 'clean';
  readonly summary: string;
  readonly provenance: TokenCostProvenance;
  readonly rates: readonly TokenRate[];
  readonly pairs: readonly TokenEstimateAttributionPair[];
  readonly expectedEffects: readonly Effect[];
}
interface Corpus {
  readonly version: number;
  readonly cases: readonly Case[];
}
interface Fraction {
  readonly n: bigint;
  readonly d: bigint;
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/cost-delta-attribution-v1/corpus.json', import.meta.url),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
const f = (n: string | bigint, d: string | bigint = 1n): Fraction => {
  let numerator = BigInt(n);
  let denominator = BigInt(d);
  const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b));
  const divisor = gcd(numerator < 0n ? -numerator : numerator, denominator);
  numerator /= divisor;
  denominator /= divisor;
  return { n: numerator, d: denominator };
};
const add = (a: Fraction, b: Fraction): Fraction => f(a.n * b.d + b.n * a.d, a.d * b.d);
const sub = (a: Fraction, b: Fraction): Fraction => f(a.n * b.d - b.n * a.d, a.d * b.d);
const from = (value: { numerator: string; denominator: string }): Fraction =>
  f(value.numerator, value.denominator);
const serialized = (value: Fraction) => ({
  numerator: value.n.toString(),
  denominator: value.d.toString(),
});
const effectKey = (value: Effect): string =>
  JSON.stringify([
    value.item,
    value.direction,
    value.component,
    value.fraction.numerator,
    value.fraction.denominator,
  ]);

function actualEffects(
  item: string,
  comparison: {
    input: { volume: Effect['fraction']; rate: Effect['fraction'] };
    output: { volume: Effect['fraction']; rate: Effect['fraction'] };
  },
): Effect[] {
  const found: Effect[] = [];
  for (const [sideName, side] of [
    ['input', comparison.input],
    ['output', comparison.output],
  ] as const) {
    for (const component of ['volume', 'rate'] as const) {
      const value = side[component];
      const n = BigInt(value.numerator);
      if (n !== 0n)
        found.push({
          item,
          direction: n > 0n ? 'increase' : 'decrease',
          component: `${sideName}-${component}` as Effect['component'],
          fraction: value,
        });
    }
  }
  return found;
}

function score(expected: readonly Effect[], actual: readonly Effect[]) {
  const remaining = expected.map(effectKey);
  let truePositives = 0;
  let falsePositives = 0;
  for (const effect of actual) {
    const index = remaining.indexOf(effectKey(effect));
    if (index === -1) falsePositives++;
    else {
      remaining.splice(index, 1);
      truePositives++;
    }
  }
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives === 0
        ? null
        : truePositives / (truePositives + falsePositives),
    recall: truePositives + misses === 0 ? null : truePositives / (truePositives + misses),
  };
}

function endpoint(
  pair: TokenEstimateAttributionPair,
  rates: readonly TokenRate[],
  old: boolean,
  side: 'input' | 'output',
): Fraction {
  const binding = old ? pair.old : pair.new;
  const rate = rates.find(
    (value) => value.model === binding.model && value.revision === binding.revision,
  )!;
  const count = old ? pair.before[side] : pair.after[side];
  return f(
    BigInt(count) * BigInt(side === 'input' ? rate.inputMinor : rate.outputMinor),
    rate.tokensPerRate,
  );
}

describe('CostWise cost delta attribution corpus v1', () => {
  it('replays the real splitter, checks exact endpoint conservation, and scores labeled effects', () => {
    expect(corpus.version).toBe(1);
    expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);
    const scores: ReturnType<typeof score>[] = [];
    let cleanFalsePositives = 0;
    let effectCount = 0;

    for (const item of corpus.cases) {
      const report = splitTokenEstimateAttribution(
        { rates: item.rates, pairs: item.pairs },
        item.provenance,
      ).report;
      expect(report.diagnostics, `${item.id}: no unavailable comparisons`).toEqual([]);
      const byId = new Map(report.comparisons.map((comparison) => [comparison.id, comparison]));
      const observed: Effect[] = [];
      for (const pair of item.pairs) {
        const comparison = byId.get(pair.id)!;
        observed.push(...actualEffects(pair.id, comparison));
        for (const [sideName, side] of [
          ['input', comparison.input],
          ['output', comparison.output],
        ] as const) {
          const reconstructed = add(from(side.volume), from(side.rate));
          expect(
            serialized(reconstructed),
            `${item.id}/${pair.id}: ${sideName} component conservation`,
          ).toEqual(side.total);
          const direct = sub(
            endpoint(pair, item.rates, false, sideName),
            endpoint(pair, item.rates, true, sideName),
          );
          expect(serialized(direct), `${item.id}/${pair.id}: ${sideName} endpoint delta`).toEqual(
            side.total,
          );
        }
        const combined = add(from(comparison.input.total), from(comparison.output.total));
        const directCombined = add(
          sub(
            endpoint(pair, item.rates, false, 'input'),
            endpoint(pair, item.rates, true, 'input'),
          ),
          sub(
            endpoint(pair, item.rates, false, 'output'),
            endpoint(pair, item.rates, true, 'output'),
          ),
        );
        expect(serialized(combined), `${item.id}/${pair.id}: combined conservation`).toEqual(
          comparison.combined,
        );
        expect(
          serialized(directCombined),
          `${item.id}/${pair.id}: independent estimate delta`,
        ).toEqual(comparison.combined);
      }
      const result = score(item.expectedEffects, observed);
      scores.push(result);
      effectCount += item.expectedEffects.length;
      if (item.kind === 'clean') cleanFalsePositives += result.falsePositives;
    }

    const total = scores.reduce(
      (sum, value) => ({
        truePositives: sum.truePositives + value.truePositives,
        falsePositives: sum.falsePositives + value.falsePositives,
        misses: sum.misses + value.misses,
      }),
      { truePositives: 0, falsePositives: 0, misses: 0 },
    );
    const metrics = {
      ...total,
      precision:
        total.truePositives + total.falsePositives === 0
          ? null
          : total.truePositives / (total.truePositives + total.falsePositives),
      recall:
        total.truePositives + total.misses === 0
          ? null
          : total.truePositives / (total.truePositives + total.misses),
      cleanFalsePositives,
      effectCount,
    };
    console.info('CostWise cost delta attribution corpus scores', metrics);
    expect(metrics).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
      cleanFalsePositives: 0,
      effectCount: 6,
    });
  });

  it('consumes exact labels once and treats direction, component, and fraction mismatches as errors', () => {
    const expected = corpus.cases[0]!.expectedEffects;
    expect(score(expected, [...expected, expected[0]!])).toMatchObject({
      truePositives: 2,
      falsePositives: 1,
      misses: 0,
    });
    expect(
      score(
        expected,
        expected.map((value, index) =>
          index === 0 ? { ...value, direction: 'decrease' as const } : value,
        ),
      ),
    ).toMatchObject({ truePositives: 1, falsePositives: 1, misses: 1 });
    expect(
      score(
        expected,
        expected.map((value, index) =>
          index === 0 ? { ...value, fraction: { numerator: '4', denominator: '2' } } : value,
        ),
      ),
    ).toMatchObject({ truePositives: 1, falsePositives: 1, misses: 1 });
  });
});
