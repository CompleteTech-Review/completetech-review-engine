import { describe, expect, it } from 'vitest';
import {
  splitTokenEstimateAttribution,
  TOKEN_ESTIMATE_ATTRIBUTION_SPLIT_MAX_DIGITS,
  TOKEN_ESTIMATE_ATTRIBUTION_SPLIT_MAX_ITEMS,
  TOKEN_ESTIMATE_ATTRIBUTION_SPLIT_VERSION,
  type TokenEstimateAttributionPair,
} from '../src/token-estimate-attribution-split.js';
import type { TokenCostProvenance, TokenRate } from '../src/token-cost-estimate.js';

const provenance: TokenCostProvenance = { repository: 'example-repo', revision: 'head-1' };
const pair: TokenEstimateAttributionPair = {
  id: 'change-a',
  old: { model: 'model', revision: 'r1' },
  new: { model: 'model', revision: 'r2' },
  before: { input: '100', output: '20' },
  after: { input: '150', output: '30' },
};
const rate = (
  revision: string,
  inputMinor: string,
  outputMinor: string,
  tokensPerRate = '100',
): TokenRate => ({
  model: 'model',
  revision,
  currency: 'USD',
  tokensPerRate,
  inputMinor,
  outputMinor,
});
const run = (
  rates: readonly TokenRate[],
  pairs: readonly TokenEstimateAttributionPair[] = [pair],
) => splitTokenEstimateAttribution({ rates, pairs }, provenance).report;

describe('offline token estimate attribution split', () => {
  it('uses old rates for volume and new counts at both rates for rate attribution', () => {
    const report = run([rate('r1', '10', '20'), rate('r2', '5', '40')]);
    expect(TOKEN_ESTIMATE_ATTRIBUTION_SPLIT_VERSION).toBe('1.0.0');
    expect(report.comparisons[0]).toMatchObject({
      input: {
        volume: { numerator: '5', denominator: '1' },
        rate: { numerator: '-15', denominator: '2' },
        total: { numerator: '-5', denominator: '2' },
      },
      output: {
        volume: { numerator: '2', denominator: '1' },
        rate: { numerator: '6', denominator: '1' },
        total: { numerator: '8', denominator: '1' },
      },
      combined: { numerator: '11', denominator: '2' },
    });
    const c = report.comparisons[0]!;
    for (const side of [c.input, c.output]) {
      const componentNumerator =
        BigInt(side.volume.numerator) * BigInt(side.rate.denominator) +
        BigInt(side.rate.numerator) * BigInt(side.volume.denominator);
      expect(componentNumerator * BigInt(side.total.denominator)).toBe(
        BigInt(side.total.numerator) *
          BigInt(side.volume.denominator) *
          BigInt(side.rate.denominator),
      );
    }
  });

  it('preserves opposing effects that cancel, independently by input and output', () => {
    const result = run([rate('r1', '10', '10'), rate('r2', '5', '30')]).comparisons[0]!;
    expect(result.input).toEqual({
      volume: { numerator: '5', denominator: '1' },
      rate: { numerator: '-15', denominator: '2' },
      total: { numerator: '-5', denominator: '2' },
    });
    expect(result.output).toEqual({
      volume: { numerator: '1', denominator: '1' },
      rate: { numerator: '6', denominator: '1' },
      total: { numerator: '7', denominator: '1' },
    });
    expect(result.combined).toEqual({ numerator: '9', denominator: '2' });
  });

  it('uses exact fractions across different denominators and signed reductions', () => {
    const reduction = {
      ...pair,
      before: { input: '4', output: '0' },
      after: { input: '1', output: '0' },
    };
    const result = run([rate('r1', '1', '0', '3'), rate('r2', '2', '0', '7')], [reduction])
      .comparisons[0]!;
    expect(result.input).toEqual({
      volume: { numerator: '-1', denominator: '1' },
      rate: { numerator: '-1', denominator: '21' },
      total: { numerator: '-22', denominator: '21' },
    });
    expect(result.output.total).toEqual({ numerator: '0', denominator: '1' });
  });

  it('handles zero counts and zero changes exactly', () => {
    const zero = {
      ...pair,
      before: { input: '0', output: '0' },
      after: { input: '0', output: '0' },
    };
    const report = run([rate('r1', '4', '5'), rate('r2', '9', '8')], [zero]);
    expect(report.comparisons[0]?.combined).toEqual({ numerator: '0', denominator: '1' });
    const onlyInput = { ...zero, after: { input: '1', output: '0' } };
    expect(
      run([rate('r1', '4', '5'), rate('r2', '9', '8')], [onlyInput]).comparisons[0]?.output.total,
    ).toEqual({ numerator: '0', denominator: '1' });
  });

  it('reports missing prices and incompatible currencies without a partial comparison', () => {
    expect(run([rate('r1', '1', '1')]).diagnostics).toEqual([
      { code: 'missing-price', id: 'change-a' },
    ]);
    expect(
      run([rate('r1', '1', '1'), { ...rate('r2', '1', '1'), currency: 'EUR' }]).diagnostics,
    ).toEqual([{ code: 'incompatible-currency', id: 'change-a' }]);
  });

  it('sorts attribution deterministically, ignores extras and does not mutate inputs', () => {
    const rates = [rate('r2', '5', '40'), rate('r1', '10', '20')];
    const pairs = [
      { ...pair, id: 'z', secret: 'hidden' },
      { ...pair, id: 'a' },
    ] as TokenEstimateAttributionPair[];
    const snapshot = structuredClone({ rates, pairs, provenance });
    const baseline = splitTokenEstimateAttribution({ rates, pairs }, provenance);
    const reversed = splitTokenEstimateAttribution(
      { rates: [...rates].reverse(), pairs: [...pairs].reverse() },
      provenance,
    );
    expect(reversed).toEqual(baseline);
    expect(baseline.report.comparisons.map((item) => item.id)).toEqual(['a', 'z']);
    expect(JSON.stringify(baseline)).not.toContain('hidden');
    expect({ rates, pairs, provenance }).toEqual(snapshot);
  });

  it('rejects malformed, incomplete, duplicate and over-limit inputs', () => {
    expect(TOKEN_ESTIMATE_ATTRIBUTION_SPLIT_MAX_ITEMS).toBe(1000);
    expect(() => run([rate('r1', '1', '1')], [pair, pair])).toThrow('invalid normalized input');
    expect(() => run([rate('r1', '1', '1'), rate('r1', '2', '2')])).toThrow(
      'invalid normalized input',
    );
    expect(() => run([], [{ ...pair, before: { input: '01', output: '0' } }])).toThrow(
      'invalid normalized input',
    );
    expect(() => run([], [{ ...pair, new: { model: '../bad', revision: 'r2' } }])).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      splitTokenEstimateAttribution({ rates: [], pairs: new Array(1) }, provenance),
    ).toThrow('invalid normalized input');
    expect(() =>
      splitTokenEstimateAttribution({ rates: new Array(1), pairs: [] }, provenance),
    ).toThrow('invalid normalized input');
    expect(() =>
      splitTokenEstimateAttribution({ rates: [], pairs: Array(1001).fill(pair) }, provenance),
    ).toThrow('invalid normalized input');
    expect(() =>
      splitTokenEstimateAttribution(
        { rates: Array(1001).fill(rate('r1', '1', '1')), pairs: [] },
        provenance,
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      splitTokenEstimateAttribution(
        { rates: [], pairs: [] },
        { repository: '../bad', revision: 'head' },
      ),
    ).toThrow('invalid normalized input');
  });

  it('accepts the count boundary and rejects counts beyond the arithmetic input bound', () => {
    expect(TOKEN_ESTIMATE_ATTRIBUTION_SPLIT_MAX_DIGITS).toBe(512);
    const huge = '999999999999999999999999999999';
    const large = {
      ...pair,
      before: { input: '0', output: '0' },
      after: { input: huge, output: '0' },
    };
    const maxPrice = '999999999999999999999999999999';
    const boundary = run(
      [rate('r1', maxPrice, '0', maxPrice), rate('r2', maxPrice, '0', '3')],
      [large],
    );
    expect(boundary.comparisons).toHaveLength(1);
    expect(boundary.comparisons[0]?.input.total.denominator).toBeTruthy();
    expect(() =>
      run([rate('r1', '1', '0')], [{ ...large, after: { input: `${huge}0`, output: '0' } }]),
    ).toThrow('invalid normalized input');
  });

  it('returns an empty deterministic report for no pairs while validating rates', () => {
    const result = splitTokenEstimateAttribution(
      { rates: [rate('r1', '1', '1')], pairs: [] },
      provenance,
    );
    expect(result.report.comparisons).toEqual([]);
    expect(result.report.diagnostics).toEqual([]);
    expect(() =>
      splitTokenEstimateAttribution(
        { rates: [{ ...rate('r1', '1', '1'), currency: 'usd' }], pairs: [] },
        provenance,
      ),
    ).toThrow('invalid normalized input');
  });
});
