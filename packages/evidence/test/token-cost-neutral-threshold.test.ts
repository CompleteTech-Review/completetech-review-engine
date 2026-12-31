import { describe, expect, it } from 'vitest';
import type { TokenCostProvenance, TokenRate } from '../src/token-cost-estimate.js';
import {
  estimateTokenCostsNeutralThreshold,
  type TokenCostNeutralThresholdInput,
} from '../src/token-cost-neutral-threshold.js';

const provenance: TokenCostProvenance = { repository: 'example', revision: 'head' };
const rate = (overrides: Partial<TokenRate> = {}): TokenRate => ({
  model: 'model',
  revision: 'r1',
  currency: 'USD',
  tokensPerRate: '100',
  inputMinor: '2',
  outputMinor: '3',
  ...overrides,
});
const comparison = (
  overrides: Partial<TokenCostNeutralThresholdInput> = {},
): TokenCostNeutralThresholdInput => ({
  id: 'case',
  model: 'model',
  revision: 'r1',
  inputTokensAdded: '3',
  outputTokensAvailable: '2',
  ...overrides,
});
function estimate(
  rates: readonly TokenRate[],
  comparisons: readonly TokenCostNeutralThresholdInput[],
) {
  return estimateTokenCostsNeutralThreshold({ rates, comparisons }, provenance).report;
}

describe('offline token cost neutral thresholds', () => {
  it('uses exact division and rounds a one-unit remainder up', () => {
    expect(
      estimate([rate({ inputMinor: '2', outputMinor: '3' })], [comparison()]).comparisons[0],
    ).toMatchObject({ outputTokensRequired: '2', fits: true, outcome: 'threshold' });
    expect(
      estimate([rate({ inputMinor: '2', outputMinor: '4' })], [comparison()]).comparisons[0],
    ).toMatchObject({ outputTokensRequired: '2', fits: true });
    expect(
      estimate([rate({ inputMinor: '5', outputMinor: '3' })], [comparison()]).comparisons[0],
    ).toMatchObject({ outputTokensRequired: '5', fits: false });
  });

  it('handles large accepted counts with integer arithmetic', () => {
    const large = comparison({
      inputTokensAdded: '999999999999999999999999999999',
      outputTokensAvailable: '999999999999999999999999999999',
    });
    expect(
      estimate([rate({ inputMinor: '1', outputMinor: '3' })], [large]).comparisons[0]
        ?.outputTokensRequired,
    ).toBe('333333333333333333333333333333');
  });

  it('reports zero output rates, free input growth, and no input growth explicitly', () => {
    expect(estimate([rate({ outputMinor: '0' })], [comparison()]).comparisons[0]).toMatchObject({
      outputTokensRequired: null,
      fits: false,
      outcome: 'zero-output-rate',
    });
    expect(
      estimate([rate({ inputMinor: '0', outputMinor: '0' })], [comparison()]).comparisons[0],
    ).toMatchObject({ outputTokensRequired: '0', fits: true, outcome: 'free-input-growth' });
    expect(
      estimate(
        [rate({ inputMinor: '5', outputMinor: '0' })],
        [comparison({ inputTokensAdded: '0' })],
      ).comparisons[0],
    ).toMatchObject({ outputTokensRequired: '0', fits: true, outcome: 'no-input-growth' });
  });

  it('reports missing revisions and keeps entries for a shared pinned revision distinct', () => {
    const report = estimate(
      [rate()],
      [
        comparison({ id: 'missing', revision: 'r2' }),
        comparison({ id: 'first' }),
        comparison({ id: 'second', outputTokensAvailable: '5' }),
      ],
    );
    expect(report.diagnostics).toEqual([
      { code: 'missing-price', id: 'missing', model: 'model', revision: 'r2' },
    ]);
    expect(report.comparisons.map((item) => item.id)).toEqual(['first', 'second']);
  });
});
