import { describe, expect, it } from 'vitest';
import type { TokenRate } from '../src/token-cost-estimate.js';
import {
  compareTokenCostModelSubstitution,
  type TokenCostModelSubstitutionFraction,
  type TokenCostModelSubstitutionPair,
} from '../src/token-cost-model-substitution.js';

const provenance = { repository: 'example', revision: 'head' };

const rate = (
  model: string,
  revision: string,
  inputMinor: string,
  outputMinor: string,
  tokensPerRate = '100',
  currency = 'USD',
): TokenRate => ({
  model,
  revision,
  currency,
  tokensPerRate,
  inputMinor,
  outputMinor,
});

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    [x, y] = [y, x % y];
  }
  return x;
}

function addFractions(
  left: TokenCostModelSubstitutionFraction,
  right: TokenCostModelSubstitutionFraction,
): TokenCostModelSubstitutionFraction {
  const ln = BigInt(left.numerator);
  const ld = BigInt(left.denominator);
  const rn = BigInt(right.numerator);
  const rd = BigInt(right.denominator);
  const num = ln * rd + rn * ld;
  const den = ld * rd;
  if (num === 0n) return { numerator: '0', denominator: '1' };
  const g = gcd(num, den);
  return { numerator: (num / g).toString(), denominator: (den / g).toString() };
}

function substitute(rates: readonly TokenRate[], pairs: readonly TokenCostModelSubstitutionPair[]) {
  return compareTokenCostModelSubstitution({ rates, pairs }, provenance);
}

describe('token cost model substitution', () => {
  it('separates rate effect at old volume from volume effect at new rates across differing denominators', () => {
    const pair: TokenCostModelSubstitutionPair = {
      id: 'switch-a',
      old: { model: 'model-a', revision: 'r1', tokens: { input: '100', output: '40' } },
      new: { model: 'model-b', revision: 'r2', tokens: { input: '150', output: '30' } },
    };
    const rates = [
      rate('model-a', 'r1', '3', '7', '10', 'USD'), // oldCost = (300 + 280)/10 = 58
      rate('model-b', 'r2', '1', '5', '4', 'USD'), // newCost = (150 + 150)/4 = 75
    ];
    // oldVolumeAtNewRate = (100 + 200)/4 = 75
    // rateEffect = 75 - 58 = 17
    // volumeEffect = 75 - 75 = 0
    const { report } = substitute(rates, [pair]);
    expect(report.kind).toBe('token-cost-model-substitution');
    expect(report.evidenceLevel).toBe('static_tool');
    expect(report.coverage).toBe('complete');
    expect(report.partial).toBe(false);
    expect(report.pairCount).toBe(1);
    expect(report.completePairCount).toBe(1);
    expect(report.incompletePairCount).toBe(0);
    expect(report.diagnostics).toEqual([]);

    const comparison = report.comparisons[0]!;
    expect(comparison).toEqual({
      id: 'switch-a',
      currency: 'USD',
      old: {
        model: 'model-a',
        revision: 'r1',
        denominator: '10',
        tokens: { input: '100', output: '40' },
      },
      new: {
        model: 'model-b',
        revision: 'r2',
        denominator: '4',
        tokens: { input: '150', output: '30' },
      },
      oldCost: { numerator: '58', denominator: '1' },
      newCost: { numerator: '75', denominator: '1' },
      rateEffect: { numerator: '17', denominator: '1' },
      volumeEffect: { numerator: '0', denominator: '1' },
      totalChange: { numerator: '17', denominator: '1' },
    });
    expect(addFractions(comparison.rateEffect, comparison.volumeEffect)).toEqual(
      comparison.totalChange,
    );
    expect(report.totals).toEqual([
      {
        currency: 'USD',
        pairCount: 1,
        oldCost: { numerator: '58', denominator: '1' },
        newCost: { numerator: '75', denominator: '1' },
        rateEffect: { numerator: '17', denominator: '1' },
        volumeEffect: { numerator: '0', denominator: '1' },
        totalChange: { numerator: '17', denominator: '1' },
      },
    ]);
  });

  it('verifies opposite-sign rate and volume effects sum to the exact total change', () => {
    const pair: TokenCostModelSubstitutionPair = {
      id: 'opposite',
      old: { model: 'small', revision: 'v1', tokens: { input: '10', output: '10' } },
      new: { model: 'large', revision: 'v1', tokens: { input: '30', output: '30' } },
    };
    // old: 1/3 input, 2/3 output -> oldCost = (10 + 20)/3 = 10
    // new: 1/6 input, 1/6 output -> oldVol@new = (10 + 10)/6 = 10/3, newCost = (30 + 30)/6 = 10
    // rateEffect = 10/3 - 10 = -20/3
    // volumeEffect = 10 - 10/3 = +20/3
    // totalChange = 0/1 (unchanged total despite opposite-sign terms!)
    const rates = [
      rate('small', 'v1', '1', '2', '3', 'USD'),
      rate('large', 'v1', '1', '1', '6', 'USD'),
    ];
    const { report } = substitute(rates, [pair]);
    const comparison = report.comparisons[0]!;
    expect(comparison.rateEffect).toEqual({ numerator: '-20', denominator: '3' });
    expect(comparison.volumeEffect).toEqual({ numerator: '20', denominator: '3' });
    expect(comparison.totalChange).toEqual({ numerator: '0', denominator: '1' });
    expect(addFractions(comparison.rateEffect, comparison.volumeEffect)).toEqual(
      comparison.totalChange,
    );
  });

  it('reports non-zero opposite-sign effects summing to exact non-zero change', () => {
    const pair: TokenCostModelSubstitutionPair = {
      id: 'mixed-net',
      old: { model: 'm1', revision: 'r1', tokens: { input: '100', output: '0' } },
      new: { model: 'm2', revision: 'r2', tokens: { input: '50', output: '0' } },
    };
    // old: 2/10 -> oldCost = 20
    // new: 3/10 -> oldVol@new = 30, newCost = 15
    // rateEffect = +10, volumeEffect = -15, totalChange = -5
    const rates = [rate('m1', 'r1', '2', '0', '10'), rate('m2', 'r2', '3', '0', '10')];
    const { report } = substitute(rates, [pair]);
    const comparison = report.comparisons[0]!;
    expect(comparison.rateEffect).toEqual({ numerator: '10', denominator: '1' });
    expect(comparison.volumeEffect).toEqual({ numerator: '-15', denominator: '1' });
    expect(comparison.totalChange).toEqual({ numerator: '-5', denominator: '1' });
    expect(addFractions(comparison.rateEffect, comparison.volumeEffect)).toEqual(
      comparison.totalChange,
    );
  });

  it('handles unchanged totals when rates and volumes are equivalent', () => {
    const pair: TokenCostModelSubstitutionPair = {
      id: 'unchanged',
      old: { model: 'm1', revision: 'r1', tokens: { input: '100', output: '20' } },
      new: { model: 'm2', revision: 'r2', tokens: { input: '100', output: '20' } },
    };
    const rates = [rate('m1', 'r1', '1', '5', '10'), rate('m2', 'r2', '2', '10', '20')];
    const { report } = substitute(rates, [pair]);
    expect(report.comparisons[0]).toMatchObject({
      oldCost: { numerator: '20', denominator: '1' },
      newCost: { numerator: '20', denominator: '1' },
      rateEffect: { numerator: '0', denominator: '1' },
      volumeEffect: { numerator: '0', denominator: '1' },
      totalChange: { numerator: '0', denominator: '1' },
    });
  });

  it('handles zero usage on one or both sides', () => {
    const rates = [rate('m1', 'r1', '4', '8', '10'), rate('m2', 'r2', '2', '6', '10')];
    const pairs: TokenCostModelSubstitutionPair[] = [
      {
        id: 'both-zero',
        old: { model: 'm1', revision: 'r1', tokens: { input: '0', output: '0' } },
        new: { model: 'm2', revision: 'r2', tokens: { input: '0', output: '0' } },
      },
      {
        id: 'old-zero',
        old: { model: 'm1', revision: 'r1', tokens: { input: '0', output: '0' } },
        new: { model: 'm2', revision: 'r2', tokens: { input: '10', output: '5' } },
      },
      {
        id: 'new-zero',
        old: { model: 'm1', revision: 'r1', tokens: { input: '10', output: '5' } },
        new: { model: 'm2', revision: 'r2', tokens: { input: '0', output: '0' } },
      },
    ];
    const { report } = substitute(rates, pairs);
    expect(report.diagnostics).toEqual([]);
    const byId = new Map(report.comparisons.map((c) => [c.id, c]));

    expect(byId.get('both-zero')).toMatchObject({
      oldCost: { numerator: '0', denominator: '1' },
      newCost: { numerator: '0', denominator: '1' },
      rateEffect: { numerator: '0', denominator: '1' },
      volumeEffect: { numerator: '0', denominator: '1' },
      totalChange: { numerator: '0', denominator: '1' },
    });

    expect(byId.get('old-zero')).toMatchObject({
      oldCost: { numerator: '0', denominator: '1' },
      newCost: { numerator: '5', denominator: '1' },
      rateEffect: { numerator: '0', denominator: '1' },
      volumeEffect: { numerator: '5', denominator: '1' },
      totalChange: { numerator: '5', denominator: '1' },
    });

    // new-zero: oldCost = (40+40)/10 = 8, oldVol@new = (20+30)/10 = 5, newCost = 0
    // rateEffect = 5 - 8 = -3, volumeEffect = 0 - 5 = -5, totalChange = -8
    expect(byId.get('new-zero')).toMatchObject({
      oldCost: { numerator: '8', denominator: '1' },
      newCost: { numerator: '0', denominator: '1' },
      rateEffect: { numerator: '-3', denominator: '1' },
      volumeEffect: { numerator: '-5', denominator: '1' },
      totalChange: { numerator: '-8', denominator: '1' },
    });
  });

  it('keeps missing revisions and incompatible currencies visible and excludes them from complete totals', () => {
    const rates = [
      rate('m1', 'r1', '10', '0', '10', 'USD'),
      rate('m2', 'r2', '20', '0', '10', 'USD'),
      rate('m3', 'r1', '5', '0', '10', 'EUR'),
    ];
    const pairs: TokenCostModelSubstitutionPair[] = [
      {
        id: 'complete-usd',
        old: { model: 'm1', revision: 'r1', tokens: { input: '10', output: '0' } },
        new: { model: 'm2', revision: 'r2', tokens: { input: '15', output: '0' } },
      },
      {
        id: 'missing-new',
        old: { model: 'm1', revision: 'r1', tokens: { input: '10', output: '0' } },
        new: { model: 'm4', revision: 'r1', tokens: { input: '10', output: '0' } },
      },
      {
        id: 'missing-both-zero',
        old: { model: 'm4', revision: 'r1', tokens: { input: '0', output: '0' } },
        new: { model: 'm5', revision: 'r1', tokens: { input: '0', output: '0' } },
      },
      {
        id: 'currency-mismatch',
        old: { model: 'm1', revision: 'r1', tokens: { input: '10', output: '0' } },
        new: { model: 'm3', revision: 'r1', tokens: { input: '10', output: '0' } },
      },
    ];
    const { report } = substitute(rates, pairs);
    expect(report.coverage).toBe('partial');
    expect(report.partial).toBe(true);
    expect(report.pairCount).toBe(4);
    expect(report.completePairCount).toBe(1);
    expect(report.incompletePairCount).toBe(3);
    expect(report.comparisons.map((c) => c.id)).toEqual(['complete-usd']);
    expect(report.diagnostics).toEqual([
      {
        code: 'incompatible-currency',
        id: 'currency-mismatch',
        oldCurrency: 'USD',
        newCurrency: 'EUR',
      },
      { code: 'missing-price', id: 'missing-both-zero', missing: ['old', 'new'] },
      { code: 'missing-price', id: 'missing-new', missing: ['new'] },
    ]);
    expect(report.totals).toEqual([
      {
        currency: 'USD',
        pairCount: 1,
        oldCost: { numerator: '10', denominator: '1' },
        newCost: { numerator: '30', denominator: '1' },
        rateEffect: { numerator: '10', denominator: '1' },
        volumeEffect: { numerator: '10', denominator: '1' },
        totalChange: { numerator: '20', denominator: '1' },
      },
    ]);
  });

  it('aggregates complete totals separately per currency and is invariant to input ordering', () => {
    const rates = [
      rate('u1', 'r1', '1', '0', '3', 'USD'),
      rate('u2', 'r1', '2', '0', '3', 'USD'),
      rate('e1', 'r1', '1', '0', '2', 'EUR'),
      rate('e2', 'r1', '3', '0', '4', 'EUR'),
    ];
    const pairs: TokenCostModelSubstitutionPair[] = [
      {
        id: 'usd-pair',
        old: { model: 'u1', revision: 'r1', tokens: { input: '3', output: '0' } },
        new: { model: 'u2', revision: 'r1', tokens: { input: '6', output: '0' } },
      },
      {
        id: 'eur-pair',
        old: { model: 'e1', revision: 'r1', tokens: { input: '4', output: '0' } },
        new: { model: 'e2', revision: 'r1', tokens: { input: '4', output: '0' } },
      },
    ];
    const first = substitute(rates, pairs);
    const reversed = substitute([...rates].reverse(), [...pairs].reverse());
    expect(reversed).toEqual(first);
    expect(first.report.totals.map((t) => t.currency)).toEqual(['EUR', 'USD']);
    for (const total of first.report.totals) {
      expect(addFractions(total.rateEffect, total.volumeEffect)).toEqual(total.totalChange);
    }
  });

  it('supports comparing identical model and revision bindings', () => {
    const rates = [rate('m1', 'r1', '2', '4', '10', 'USD')];
    const pair: TokenCostModelSubstitutionPair = {
      id: 'same-rev',
      old: { model: 'm1', revision: 'r1', tokens: { input: '10', output: '0' } },
      new: { model: 'm1', revision: 'r1', tokens: { input: '25', output: '5' } },
    };
    const { report } = substitute(rates, [pair]);
    expect(report.comparisons[0]).toMatchObject({
      oldCost: { numerator: '2', denominator: '1' },
      newCost: { numerator: '7', denominator: '1' },
      rateEffect: { numerator: '0', denominator: '1' },
      volumeEffect: { numerator: '5', denominator: '1' },
      totalChange: { numerator: '5', denominator: '1' },
    });
  });

  it('rejects duplicate pair IDs, invalid counts, duplicate rates, and sparse arrays', () => {
    const validRate = rate('m1', 'r1', '1', '1');
    const validPair: TokenCostModelSubstitutionPair = {
      id: 'p1',
      old: { model: 'm1', revision: 'r1', tokens: { input: '1', output: '0' } },
      new: { model: 'm1', revision: 'r1', tokens: { input: '1', output: '0' } },
    };
    expect(() => substitute([validRate], [validPair, validPair])).toThrow(
      'invalid normalized input',
    );
    expect(() => substitute([validRate, validRate], [validPair])).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      substitute(
        [validRate],
        [
          {
            ...validPair,
            old: { ...validPair.old, tokens: { input: '01', output: '0' } },
          },
        ],
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      substitute(
        [validRate],
        [
          {
            ...validPair,
            new: { ...validPair.new, tokens: { input: '-1', output: '0' } },
          },
        ],
      ),
    ).toThrow('invalid normalized input');
    const sparse: TokenCostModelSubstitutionPair[] = [];
    sparse[1] = validPair;
    expect(() => substitute([validRate], sparse)).toThrow('invalid normalized input');
  });

  it('returns empty complete report when no pairs are provided', () => {
    const { report } = substitute([], []);
    expect(report).toMatchObject({
      coverage: 'complete',
      partial: false,
      pairCount: 0,
      completePairCount: 0,
      incompletePairCount: 0,
      comparisons: [],
      totals: [],
      diagnostics: [],
    });
  });
});
