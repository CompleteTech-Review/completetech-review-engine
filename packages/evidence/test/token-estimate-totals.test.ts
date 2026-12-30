import { describe, expect, it } from 'vitest';
import {
  TOKEN_COST_ESTIMATOR_VERSION,
  type TokenCostProvenance,
  type TokenProjection,
  type TokenRate,
} from '../src/token-cost-estimate.js';
import {
  estimateTokenTotals,
  TOKEN_ESTIMATE_TOTALS_MAX_DIGITS,
  TOKEN_ESTIMATE_TOTALS_MAX_ITEMS,
  TOKEN_ESTIMATE_TOTALS_VERSION,
} from '../src/token-estimate-totals.js';

const provenance: TokenCostProvenance = { repository: 'example-repo', revision: 'rev-abc123' };

const makeRate = (overrides: Partial<TokenRate> = {}): TokenRate => ({
  model: 'model-a',
  revision: 'rev-1',
  currency: 'USD',
  tokensPerRate: '100',
  inputMinor: '1',
  outputMinor: '1',
  ...overrides,
});

const makeProjection = (overrides: Partial<TokenProjection> = {}): TokenProjection => ({
  model: 'model-a',
  revision: 'rev-1',
  before: { input: '0', output: '0' },
  after: { input: '10', output: '0' },
  ...overrides,
});

describe('exact per-currency token estimate totals', () => {
  it('combines added and reduced fractions across unequal denominators and reduces results', () => {
    const rates: TokenRate[] = [
      makeRate({ model: 'm1', tokensPerRate: '6', inputMinor: '1', outputMinor: '0' }),
      makeRate({ model: 'm2', tokensPerRate: '10', inputMinor: '1', outputMinor: '0' }),
      makeRate({ model: 'm3', tokensPerRate: '4', inputMinor: '0', outputMinor: '1' }),
      makeRate({ model: 'm4', tokensPerRate: '6', inputMinor: '0', outputMinor: '1' }),
    ];
    const projections: TokenProjection[] = [
      // added 1/6
      makeProjection({
        model: 'm1',
        before: { input: '0', output: '0' },
        after: { input: '1', output: '0' },
      }),
      // added 1/10 -> 1/6 + 1/10 = 16/60 = 4/15
      makeProjection({
        model: 'm2',
        before: { input: '0', output: '0' },
        after: { input: '1', output: '0' },
      }),
      // reduced 1/4
      makeProjection({
        model: 'm3',
        before: { input: '0', output: '1' },
        after: { input: '0', output: '0' },
      }),
      // reduced 1/6 -> 1/4 + 1/6 = 5/12
      makeProjection({
        model: 'm4',
        before: { input: '0', output: '1' },
        after: { input: '0', output: '0' },
      }),
    ];

    const result = estimateTokenTotals({ rates, projections }, provenance);

    expect(TOKEN_ESTIMATE_TOTALS_VERSION).toBe('1.0.0');
    expect(result).toEqual({
      provenance,
      report: {
        kind: 'token-estimate-totals',
        totalsVersion: '1.0.0',
        estimatorVersion: TOKEN_COST_ESTIMATOR_VERSION,
        evidenceLevel: 'static_tool',
        coverage: 'complete',
        partial: false,
        estimateCount: 4,
        missingPriceCount: 0,
        totals: [
          {
            currency: 'USD',
            estimateCount: 4,
            added: { numerator: '4', denominator: '15' },
            reduced: { numerator: '5', denominator: '12' },
          },
        ],
        diagnostics: [],
      },
    });
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  it('keeps simultaneous input savings and output growth separate without netting', () => {
    const rates: TokenRate[] = [
      makeRate({ model: 'm1', tokensPerRate: '1000', inputMinor: '25', outputMinor: '100' }),
    ];
    const projections: TokenProjection[] = [
      makeProjection({
        model: 'm1',
        before: { input: '200', output: '10' },
        after: { input: '100', output: '35' },
      }),
    ];

    const result = estimateTokenTotals({ rates, projections }, provenance);

    expect(result.report.totals).toEqual([
      {
        currency: 'USD',
        estimateCount: 1,
        // added: 25 * 100 / 1000 = 2500 / 1000 = 5 / 2
        added: { numerator: '5', denominator: '2' },
        // reduced: 100 * 25 / 1000 = 2500 / 1000 = 5 / 2
        reduced: { numerator: '5', denominator: '2' },
      },
    ]);
  });

  it('uses exact integer arithmetic for very large counts beyond safe numbers', () => {
    const big = '999999999999999999999999999999';
    const rates: TokenRate[] = [
      makeRate({ model: 'm1', tokensPerRate: '1000000', inputMinor: '25', outputMinor: '0' }),
      makeRate({ model: 'm2', tokensPerRate: '3', inputMinor: '1', outputMinor: '0' }),
    ];
    const projections: TokenProjection[] = [
      makeProjection({
        model: 'm1',
        before: { input: '0', output: '0' },
        after: { input: big, output: '0' },
      }),
      makeProjection({
        model: 'm2',
        before: { input: '0', output: '0' },
        after: { input: big, output: '0' },
      }),
    ];

    const result = estimateTokenTotals({ rates, projections }, provenance);

    // m1: (big * 25) / 1_000_000 = big / 40_000
    // m2: big / 3
    // sum: big * (3 + 40_000) / 120_000 = big * 40_003 / 120_000
    // gcd(big, 3) = 3, since big = 10^30 - 1 is divisible by 3 (and 9).
    const num = (BigInt(big) * 40_003n) / 3n;
    const den = 40_000n;
    expect(result.report.totals).toEqual([
      {
        currency: 'USD',
        estimateCount: 2,
        added: { numerator: num.toString(), denominator: den.toString() },
        reduced: { numerator: '0', denominator: '1' },
      },
    ]);
  });

  it('groups totals by currency in deterministic order without mixing currencies', () => {
    const rates: TokenRate[] = [
      makeRate({
        model: 'm-usd',
        currency: 'USD',
        tokensPerRate: '3',
        inputMinor: '1',
        outputMinor: '0',
      }),
      makeRate({
        model: 'm-eur',
        currency: 'EUR',
        tokensPerRate: '7',
        inputMinor: '2',
        outputMinor: '0',
      }),
      makeRate({
        model: 'm-jpy',
        currency: 'JPY',
        tokensPerRate: '2',
        inputMinor: '0',
        outputMinor: '5',
      }),
    ];
    const projections: TokenProjection[] = [
      makeProjection({
        model: 'm-usd',
        before: { input: '0', output: '0' },
        after: { input: '1', output: '0' },
      }),
      makeProjection({
        model: 'm-eur',
        before: { input: '0', output: '0' },
        after: { input: '1', output: '0' },
      }),
      makeProjection({
        model: 'm-jpy',
        before: { input: '0', output: '1' },
        after: { input: '0', output: '0' },
      }),
    ];

    const result = estimateTokenTotals({ rates, projections }, provenance);

    expect(result.report.totals).toEqual([
      {
        currency: 'EUR',
        estimateCount: 1,
        added: { numerator: '2', denominator: '7' },
        reduced: { numerator: '0', denominator: '1' },
      },
      {
        currency: 'JPY',
        estimateCount: 1,
        added: { numerator: '0', denominator: '1' },
        reduced: { numerator: '5', denominator: '2' },
      },
      {
        currency: 'USD',
        estimateCount: 1,
        added: { numerator: '1', denominator: '3' },
        reduced: { numerator: '0', denominator: '1' },
      },
    ]);
  });

  it('preserves missing-price diagnostics and marks coverage partial, while zero-change unpriced stays complete', () => {
    const rates: TokenRate[] = [
      makeRate({
        model: 'priced',
        revision: 'rev-1',
        tokensPerRate: '4',
        inputMinor: '1',
        outputMinor: '0',
      }),
    ];
    const projections: TokenProjection[] = [
      makeProjection({
        model: 'priced',
        revision: 'rev-1',
        before: { input: '0', output: '0' },
        after: { input: '2', output: '0' },
      }),
      makeProjection({
        model: 'missing',
        revision: 'rev-1',
        before: { input: '0', output: '0' },
        after: { input: '5', output: '0' },
      }),
      makeProjection({
        model: 'unchanged',
        revision: 'rev-1',
        before: { input: '5', output: '5' },
        after: { input: '5', output: '5' },
      }),
    ];

    const partialResult = estimateTokenTotals({ rates, projections }, provenance);
    expect(partialResult.report.coverage).toBe('partial');
    expect(partialResult.report.partial).toBe(true);
    expect(partialResult.report.estimateCount).toBe(1);
    expect(partialResult.report.missingPriceCount).toBe(1);
    expect(partialResult.report.diagnostics).toEqual([
      { code: 'missing-price', model: 'missing', revision: 'rev-1' },
    ]);
    expect(partialResult.report.totals).toEqual([
      {
        currency: 'USD',
        estimateCount: 1,
        added: { numerator: '1', denominator: '2' },
        reduced: { numerator: '0', denominator: '1' },
      },
    ]);

    const completeResult = estimateTokenTotals(
      { rates, projections: [projections[0]!, projections[2]!] },
      provenance,
    );
    expect(completeResult.report.coverage).toBe('complete');
    expect(completeResult.report.partial).toBe(false);
    expect(completeResult.report.missingPriceCount).toBe(0);
    expect(completeResult.report.diagnostics).toEqual([]);
  });

  it('is invariant to input permutations and retains clean provenance without mutating inputs', () => {
    const rates: TokenRate[] = [
      {
        ...makeRate({ model: 'm1', currency: 'USD', tokensPerRate: '3', inputMinor: '1' }),
        extra: 'secret',
      } as TokenRate,
      makeRate({ model: 'm2', currency: 'USD', tokensPerRate: '5', inputMinor: '2' }),
      makeRate({ model: 'm3', currency: 'EUR', tokensPerRate: '7', outputMinor: '3' }),
    ];
    const projections: TokenProjection[] = [
      makeProjection({
        model: 'm1',
        before: { input: '0', output: '0' },
        after: { input: '1', output: '0' },
      }),
      makeProjection({
        model: 'm2',
        before: { input: '0', output: '0' },
        after: { input: '1', output: '0' },
      }),
      makeProjection({
        model: 'm3',
        before: { input: '0', output: '1' },
        after: { input: '0', output: '0' },
      }),
      makeProjection({
        model: 'm4',
        before: { input: '0', output: '0' },
        after: { input: '1', output: '0' },
      }),
    ];
    const noisyProvenance = { ...provenance, secretNote: 'do-not-leak' } as TokenCostProvenance;
    const snapshot = structuredClone({ rates, projections, noisyProvenance });

    const baseline = estimateTokenTotals({ rates, projections }, noisyProvenance);
    const reversed = estimateTokenTotals(
      { rates: [...rates].reverse(), projections: [...projections].reverse() },
      noisyProvenance,
    );
    const rotated = estimateTokenTotals(
      {
        rates: [rates[1]!, rates[2]!, rates[0]!],
        projections: [projections[2]!, projections[0]!, projections[3]!, projections[1]!],
      },
      noisyProvenance,
    );

    expect(reversed).toEqual(baseline);
    expect(rotated).toEqual(baseline);
    expect(JSON.stringify(baseline)).not.toContain('secret');
    expect(JSON.stringify(baseline)).not.toContain('do-not-leak');
    expect({ rates, projections, noisyProvenance }).toEqual(snapshot);
  });

  it('bounds intermediate fraction arithmetic when denominators cause LCM overflow', () => {
    // 20 distinct 30-digit denominators whose LCM exceeds TOKEN_ESTIMATE_TOTALS_MAX_DIGITS (512).
    const denominators = [
      '100000000000000000000000000057',
      '100000000000000000000000000093',
      '100000000000000000000000000099',
      '100000000000000000000000000129',
      '100000000000000000000000000183',
      '100000000000000000000000000249',
      '100000000000000000000000000253',
      '100000000000000000000000000277',
      '100000000000000000000000000283',
      '100000000000000000000000000313',
      '100000000000000000000000000369',
      '100000000000000000000000000373',
      '100000000000000000000000000433',
      '100000000000000000000000000459',
      '100000000000000000000000000487',
      '100000000000000000000000000523',
      '100000000000000000000000000561',
      '100000000000000000000000000603',
      '100000000000000000000000000627',
      '100000000000000000000000000637',
    ];
    expect(TOKEN_ESTIMATE_TOTALS_MAX_DIGITS).toBe(512);
    const rates = denominators.map((denominator, index) =>
      makeRate({
        model: `p-${index}`,
        tokensPerRate: denominator,
        inputMinor: '1',
        outputMinor: '0',
      }),
    );
    const projections = denominators.map((_, index) =>
      makeProjection({
        model: `p-${index}`,
        before: { input: '0', output: '0' },
        after: { input: '1', output: '0' },
      }),
    );

    expect(() => estimateTokenTotals({ rates, projections }, provenance)).toThrow(
      'arithmetic limit exceeded',
    );
  });

  it('rejects inputs exceeding documented count limits and malformed inputs', () => {
    expect(TOKEN_ESTIMATE_TOTALS_MAX_ITEMS).toBe(1000);
    expect(() =>
      estimateTokenTotals({ rates: Array(1001).fill(makeRate()), projections: [] }, provenance),
    ).toThrow('invalid normalized input');
    expect(() =>
      estimateTokenTotals(
        { rates: [], projections: Array(1001).fill(makeProjection()) },
        provenance,
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      estimateTokenTotals(
        { rates: [makeRate({ currency: 'usd' })], projections: [makeProjection()] },
        provenance,
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      estimateTokenTotals(
        { rates: [makeRate()], projections: [makeProjection()] },
        { repository: '../bad', revision: 'rev-1' },
      ),
    ).toThrow('invalid normalized input');
  });

  it('returns empty totals with complete coverage when given empty input', () => {
    expect(estimateTokenTotals({ rates: [], projections: [] }, provenance)).toEqual({
      provenance,
      report: {
        kind: 'token-estimate-totals',
        totalsVersion: '1.0.0',
        estimatorVersion: TOKEN_COST_ESTIMATOR_VERSION,
        evidenceLevel: 'static_tool',
        coverage: 'complete',
        partial: false,
        estimateCount: 0,
        missingPriceCount: 0,
        totals: [],
        diagnostics: [],
      },
    });
  });
});
