import { describe, expect, it } from 'vitest';
import { estimateTokenInputOutputBreakdown } from '../src/token-input-output-breakdown.js';
import type {
  TokenCostProvenance,
  TokenProjection,
  TokenRate,
} from '../src/token-cost-estimate.js';

const provenance: TokenCostProvenance = { repository: 'sample-repo', revision: 'rev-1' };
const rate = (
  model: string,
  revision = 'price-1',
  inputMinor = '2',
  outputMinor = '5',
  tokensPerRate = '10',
): TokenRate => ({ model, revision, currency: 'USD', inputMinor, outputMinor, tokensPerRate });
const projection = (
  model: string,
  before: [string, string],
  after: [string, string],
  revision = 'price-1',
): TokenProjection => ({
  model,
  revision,
  before: { input: before[0], output: before[1] },
  after: { input: after[0], output: after[1] },
});
const run = (rates: TokenRate[], projections: TokenProjection[]) =>
  estimateTokenInputOutputBreakdown({ rates, projections }, provenance).report;

describe('token input/output cost breakdown', () => {
  it('prices matched output-for-input exchange and residual volume exactly', () => {
    const report = run([rate('model')], [projection('model', ['100', '20'], ['110', '13'])]);
    expect(report.estimates[0]).toEqual({
      model: 'model',
      revision: 'price-1',
      currency: 'USD',
      denominator: '10',
      exchange: {
        direction: 'output-for-input',
        tokens: '7',
        minorNumerator: '-21',
      },
      residual: { inputTokens: '3', outputTokens: '0', minorNumerator: '6' },
      totalDeltaMinorNumerator: '-15',
    });
    expect(
      BigInt(report.estimates[0]!.exchange.minorNumerator) +
        BigInt(report.estimates[0]!.residual.minorNumerator),
    ).toBe(BigInt(report.estimates[0]!.totalDeltaMinorNumerator));
  });

  it('handles input-for-output exchange and residual output growth', () => {
    const estimate = run([rate('model')], [projection('model', ['20', '100'], ['13', '110'])])
      .estimates[0]!;
    expect(estimate.exchange).toEqual({
      direction: 'input-for-output',
      tokens: '7',
      minorNumerator: '21',
    });
    expect(estimate.residual).toEqual({
      inputTokens: '0',
      outputTokens: '3',
      minorNumerator: '15',
    });
    expect(estimate.totalDeltaMinorNumerator).toBe('36');
  });

  it('keeps same-direction volume residuals and zero-price-difference exchanges', () => {
    const sameDirection = run([rate('up')], [projection('up', ['1', '2'], ['4', '6'])])
      .estimates[0]!;
    expect(sameDirection.exchange).toEqual({
      direction: 'none',
      tokens: '0',
      minorNumerator: '0',
    });
    expect(sameDirection.residual).toEqual({
      inputTokens: '3',
      outputTokens: '4',
      minorNumerator: '26',
    });

    const equalPrices = run(
      [rate('equal', 'price-1', '4', '4')],
      [projection('equal', ['30', '5'], ['36', '0'])],
    ).estimates[0]!;
    expect(equalPrices.exchange.minorNumerator).toBe('0');
    expect(equalPrices.totalDeltaMinorNumerator).toBe('4');
  });

  it('keeps revisions separate and preserves missing-price diagnostics', () => {
    const report = run(
      [rate('model', 'r1', '2', '5'), rate('model', 'r2', '3', '8')],
      [
        projection('model', ['10', '10'], ['15', '5'], 'r2'),
        projection('missing', ['1', '4'], ['4', '1'], 'r3'),
      ],
    );
    expect(report.estimates).toHaveLength(1);
    expect(report.estimates[0]!.revision).toBe('r2');
    expect(report.estimates[0]!.exchange.minorNumerator).toBe('-25');
    expect(report.diagnostics).toEqual([
      { code: 'missing-price', model: 'missing', revision: 'r3' },
    ]);
  });

  it('uses exact integer arithmetic beyond JavaScript safe integers', () => {
    const count = '900719925474099312345678901234';
    const report = run(
      [rate('huge', 'price-1', '7', '2', '3')],
      [projection('huge', [count, '0'], ['0', count])],
    );
    const estimate = report.estimates[0]!;
    expect(estimate.exchange.tokens).toBe(count);
    expect(estimate.exchange.minorNumerator).toBe((-BigInt(count) * 5n).toString());
    expect(estimate.totalDeltaMinorNumerator).toBe(estimate.exchange.minorNumerator);
    expect(report.evidenceLevel).toBe('static_tool');
  });

  it('validates with the estimator and omits zero-change missing prices', () => {
    expect(run([], [projection('zero', ['2', '3'], ['2', '3'])])).toMatchObject({
      estimates: [],
      diagnostics: [],
    });
    expect(() => run([rate('x'), rate('x')], [])).toThrow('invalid normalized input');
    expect(() => run([rate('x')], [projection('x', ['0', '0'], ['01', '0'])])).toThrow(
      'invalid normalized input',
    );
  });
});
