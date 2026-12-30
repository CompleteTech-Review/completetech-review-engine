import { describe, expect, it } from 'vitest';
import {
  compareTokenRateRevisionImpact,
  type TokenRateRevisionImpactPair,
} from '../src/token-rate-revision-impact.js';
import type { TokenRate } from '../src/token-cost-estimate.js';

const provenance = { repository: 'example', revision: 'head' };
const pair: TokenRateRevisionImpactPair = {
  id: 'switch',
  old: { model: 'model', revision: 'v1' },
  new: { model: 'model', revision: 'v2' },
  tokens: { input: '100', output: '20' },
};
const rate = (
  revision: string,
  inputMinor: string,
  outputMinor: string,
  tokensPerRate = '100',
) => ({
  model: 'model',
  revision,
  currency: 'USD',
  tokensPerRate,
  inputMinor,
  outputMinor,
});

function compare(
  rates: readonly TokenRate[],
  pairs: readonly TokenRateRevisionImpactPair[] = [pair],
) {
  return compareTokenRateRevisionImpact({ rates, pairs }, provenance).report;
}

describe('offline token rate revision impact', () => {
  it('compares equal costs exactly across different denominators', () => {
    const report = compare([rate('v1', '1', '5', '10'), rate('v2', '2', '10', '20')]);
    expect(report.comparisons[0]).toMatchObject({
      id: 'switch',
      old: { model: 'model', revision: 'v1', currency: 'USD', denominator: '10' },
      new: { model: 'model', revision: 'v2', currency: 'USD', denominator: '20' },
      input: { change: { numerator: '0', denominator: '1' } },
      output: { change: { numerator: '0', denominator: '1' } },
      combined: { numerator: '0', denominator: '1' },
    });
  });

  it('reports a cheaper input rate offset by a more expensive output rate', () => {
    const report = compare([rate('v1', '10', '10'), rate('v2', '5', '35')]);
    expect(report.comparisons[0]).toMatchObject({
      input: { change: { numerator: '-5', denominator: '1' } },
      output: { change: { numerator: '5', denominator: '1' } },
      combined: { numerator: '0', denominator: '1' },
    });
  });

  it('measures zero counts as zero while retaining both revision bindings', () => {
    const zeroPair = { ...pair, tokens: { input: '0', output: '0' } };
    const report = compare([rate('v1', '10', '20'), rate('v2', '1', '2')], [zeroPair]);
    expect(report.comparisons[0]).toMatchObject({
      id: 'switch',
      old: { revision: 'v1' },
      new: { revision: 'v2' },
      combined: { numerator: '0', denominator: '1' },
    });
    expect(report.diagnostics).toEqual([]);
  });

  it('keeps missing prices and incompatible currencies unmeasured', () => {
    const missing = compare([rate('v1', '1', '1')]);
    expect(missing.comparisons).toEqual([]);
    expect(missing.diagnostics).toMatchObject([{ code: 'missing-price', id: 'switch' }]);

    const mismatch = compare([rate('v1', '1', '1'), { ...rate('v2', '1', '1'), currency: 'EUR' }]);
    expect(mismatch.comparisons).toEqual([]);
    expect(mismatch.diagnostics).toMatchObject([{ code: 'incompatible-currency', id: 'switch' }]);
  });

  it('handles very large accepted token counts with bounded exact arithmetic', () => {
    const largePair = { ...pair, tokens: { input: '999999999999999999999999999999', output: '0' } };
    const report = compare([rate('v1', '0', '0', '3'), rate('v2', '1', '0', '7')], [largePair]);
    expect(report.comparisons[0]?.input.change).toEqual({
      numerator: '142857142857142857142857142857',
      denominator: '1',
    });
    expect(() =>
      compare(
        [rate('v1', '0', '0'), rate('v2', '1000000000000000000000000000000', '0')],
        [largePair],
      ),
    ).toThrow('invalid normalized input');
  });

  it('is invariant to rate and pair ordering and rejects ambiguous duplicate rates', () => {
    const otherPair = {
      ...pair,
      id: 'other',
      old: { model: 'model', revision: 'v2' },
      new: { model: 'model', revision: 'v1' },
    };
    const rates = [rate('v1', '10', '2'), rate('v2', '4', '8')];
    const baseline = compare(rates, [pair, otherPair]);
    expect(compare([...rates].reverse(), [otherPair, pair])).toEqual(baseline);
    expect(() => compare([...rates, rates[0]!])).toThrow('invalid normalized input');
  });
});
