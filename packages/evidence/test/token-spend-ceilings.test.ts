import { describe, expect, it } from 'vitest';
import {
  TOKEN_COST_ESTIMATOR_VERSION,
  type TokenCostProvenance,
  type TokenProjection,
  type TokenRate,
} from '../src/token-cost-estimate.js';
import {
  TOKEN_ESTIMATE_TOTALS_MAX_DIGITS,
  TOKEN_ESTIMATE_TOTALS_MAX_ITEMS,
  TOKEN_ESTIMATE_TOTALS_VERSION,
} from '../src/token-estimate-totals.js';
import {
  compareTokenSpendToCeilings,
  TOKEN_SPEND_CEILINGS_MAX_DIGITS,
  TOKEN_SPEND_CEILINGS_MAX_ITEMS,
  TOKEN_SPEND_CEILINGS_VERSION,
  type CurrencySpendCeiling,
} from '../src/token-spend-ceilings.js';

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
  before: { input: '100', output: '0' },
  after: { input: '100', output: '0' },
  ...overrides,
});

const makeCeiling = (overrides: Partial<CurrencySpendCeiling> = {}): CurrencySpendCeiling => ({
  currency: 'USD',
  denominator: '1',
  maxMinorNumerator: '10',
  ...overrides,
});

describe('offline token spend ceiling comparison', () => {
  it('flags unchanged high spend as an existing overage rather than a new overage', () => {
    const rates = [makeRate({ tokensPerRate: '1', inputMinor: '1', outputMinor: '0' })];
    const projections = [
      makeProjection({ before: { input: '50', output: '0' }, after: { input: '50', output: '0' } }),
    ];
    const ceilings = [makeCeiling({ currency: 'USD', denominator: '1', maxMinorNumerator: '20' })];

    const result = compareTokenSpendToCeilings({ rates, projections, ceilings }, provenance);

    expect(TOKEN_SPEND_CEILINGS_VERSION).toBe('1.0.0');
    expect(result).toEqual({
      provenance,
      report: {
        kind: 'token-spend-ceilings',
        ceilingsVersion: '1.0.0',
        totalsVersion: TOKEN_ESTIMATE_TOTALS_VERSION,
        estimatorVersion: TOKEN_COST_ESTIMATOR_VERSION,
        evidenceLevel: 'static_tool',
        coverage: 'complete',
        partial: false,
        estimateCount: 1,
        missingPriceCount: 0,
        newOverageCount: 0,
        existingOverageCount: 1,
        uncertainCount: 0,
        currencies: [
          {
            currency: 'USD',
            estimateCount: 1,
            coverage: 'complete',
            before: { numerator: '50', denominator: '1' },
            after: { numerator: '50', denominator: '1' },
            ceiling: { numerator: '20', denominator: '1' },
            beforeExceeded: true,
            afterExceeded: true,
            beforeOverage: { numerator: '30', denominator: '1' },
            afterOverage: { numerator: '30', denominator: '1' },
            changed: 'unchanged',
            status: 'existing-overage',
          },
        ],
        diagnostics: [],
      },
    });
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  it('distinguishes reductions within ceiling from reductions that remain over ceiling', () => {
    const rates = [
      makeRate({ model: 'm-usd', currency: 'USD', tokensPerRate: '1', inputMinor: '1' }),
      makeRate({ model: 'm-eur', currency: 'EUR', tokensPerRate: '1', inputMinor: '1' }),
    ];
    const projections = [
      makeProjection({
        model: 'm-usd',
        before: { input: '30', output: '0' },
        after: { input: '15', output: '0' },
      }),
      makeProjection({
        model: 'm-eur',
        before: { input: '30', output: '0' },
        after: { input: '25', output: '0' },
      }),
    ];
    const ceilings = [
      makeCeiling({ currency: 'USD', denominator: '1', maxMinorNumerator: '20' }),
      makeCeiling({ currency: 'EUR', denominator: '1', maxMinorNumerator: '20' }),
    ];

    const result = compareTokenSpendToCeilings({ rates, projections, ceilings }, provenance);

    expect(result.report.newOverageCount).toBe(0);
    expect(result.report.existingOverageCount).toBe(1);
    expect(result.report.currencies).toEqual([
      {
        currency: 'EUR',
        estimateCount: 1,
        coverage: 'complete',
        before: { numerator: '30', denominator: '1' },
        after: { numerator: '25', denominator: '1' },
        ceiling: { numerator: '20', denominator: '1' },
        beforeExceeded: true,
        afterExceeded: true,
        beforeOverage: { numerator: '10', denominator: '1' },
        afterOverage: { numerator: '5', denominator: '1' },
        changed: 'decreased',
        status: 'existing-overage',
      },
      {
        currency: 'USD',
        estimateCount: 1,
        coverage: 'complete',
        before: { numerator: '30', denominator: '1' },
        after: { numerator: '15', denominator: '1' },
        ceiling: { numerator: '20', denominator: '1' },
        beforeExceeded: true,
        afterExceeded: false,
        beforeOverage: { numerator: '10', denominator: '1' },
        afterOverage: { numerator: '0', denominator: '1' },
        changed: 'decreased',
        status: 'within-ceiling',
      },
    ]);
  });

  it('detects one fractional minor unit over a ceiling and treats exact equality as within ceiling', () => {
    const rates = [
      makeRate({ model: 'm-eq', currency: 'EUR', tokensPerRate: '1000', inputMinor: '1' }),
      makeRate({ model: 'm-over', currency: 'USD', tokensPerRate: '1000', inputMinor: '1' }),
    ];
    const projections = [
      makeProjection({
        model: 'm-eq',
        before: { input: '999', output: '0' },
        after: { input: '1000', output: '0' },
      }),
      makeProjection({
        model: 'm-over',
        before: { input: '1000', output: '0' },
        after: { input: '1001', output: '0' },
      }),
    ];
    const ceilings = [
      makeCeiling({ currency: 'EUR', denominator: '1', maxMinorNumerator: '1' }),
      makeCeiling({ currency: 'USD', denominator: '1', maxMinorNumerator: '1' }),
    ];

    const result = compareTokenSpendToCeilings({ rates, projections, ceilings }, provenance);

    expect(result.report.newOverageCount).toBe(1);
    expect(result.report.existingOverageCount).toBe(0);
    expect(result.report.currencies).toEqual([
      {
        currency: 'EUR',
        estimateCount: 1,
        coverage: 'complete',
        before: { numerator: '999', denominator: '1000' },
        after: { numerator: '1', denominator: '1' },
        ceiling: { numerator: '1', denominator: '1' },
        beforeExceeded: false,
        afterExceeded: false,
        beforeOverage: { numerator: '0', denominator: '1' },
        afterOverage: { numerator: '0', denominator: '1' },
        changed: 'increased',
        status: 'within-ceiling',
      },
      {
        currency: 'USD',
        estimateCount: 1,
        coverage: 'complete',
        before: { numerator: '1', denominator: '1' },
        after: { numerator: '1001', denominator: '1000' },
        ceiling: { numerator: '1', denominator: '1' },
        beforeExceeded: false,
        afterExceeded: true,
        beforeOverage: { numerator: '0', denominator: '1' },
        afterOverage: { numerator: '1', denominator: '1000' },
        changed: 'increased',
        status: 'new-overage',
      },
    ]);
  });

  it('groups mixed currencies deterministically without converting or combining them', () => {
    const rates = [
      makeRate({ model: 'm-usd', currency: 'USD', tokensPerRate: '3', inputMinor: '1' }),
      makeRate({ model: 'm-jpy', currency: 'JPY', tokensPerRate: '2', outputMinor: '5' }),
      makeRate({ model: 'm-gbp', currency: 'GBP', tokensPerRate: '4', inputMinor: '3' }),
    ];
    const projections = [
      makeProjection({
        model: 'm-usd',
        before: { input: '1', output: '0' },
        after: { input: '2', output: '0' },
      }),
      makeProjection({
        model: 'm-jpy',
        before: { input: '0', output: '1' },
        after: { input: '0', output: '2' },
      }),
      makeProjection({
        model: 'm-gbp',
        before: { input: '2', output: '0' },
        after: { input: '3', output: '0' },
      }),
    ];
    const ceilings = [
      makeCeiling({ currency: 'USD', denominator: '2', maxMinorNumerator: '1' }),
      makeCeiling({ currency: 'EUR', denominator: '1', maxMinorNumerator: '5' }),
    ];

    const baseline = compareTokenSpendToCeilings({ rates, projections, ceilings }, provenance);
    const reversed = compareTokenSpendToCeilings(
      {
        rates: [...rates].reverse(),
        projections: [...projections].reverse(),
        ceilings: [...ceilings].reverse(),
      },
      provenance,
    );

    expect(reversed).toEqual(baseline);
    expect(baseline.report.currencies.map((c) => c.currency)).toEqual(['EUR', 'GBP', 'JPY', 'USD']);
    // EUR has ceiling with zero priced projections -> 0/1 <= 5/1
    expect(baseline.report.currencies[0]).toEqual({
      currency: 'EUR',
      estimateCount: 0,
      coverage: 'complete',
      before: { numerator: '0', denominator: '1' },
      after: { numerator: '0', denominator: '1' },
      ceiling: { numerator: '5', denominator: '1' },
      beforeExceeded: false,
      afterExceeded: false,
      beforeOverage: { numerator: '0', denominator: '1' },
      afterOverage: { numerator: '0', denominator: '1' },
      changed: 'unchanged',
      status: 'within-ceiling',
    });
    // GBP has no ceiling -> status no-ceiling
    expect(baseline.report.currencies[1]?.status).toBe('no-ceiling');
    expect(baseline.report.currencies[1]?.ceiling).toBeNull();
    // JPY has no ceiling -> status no-ceiling
    expect(baseline.report.currencies[2]?.status).toBe('no-ceiling');
    // USD: 1/3 <= 1/2 before, 2/3 > 1/2 after -> new-overage of 1/6
    expect(baseline.report.currencies[3]).toEqual({
      currency: 'USD',
      estimateCount: 1,
      coverage: 'complete',
      before: { numerator: '1', denominator: '3' },
      after: { numerator: '2', denominator: '3' },
      ceiling: { numerator: '1', denominator: '2' },
      beforeExceeded: false,
      afterExceeded: true,
      beforeOverage: { numerator: '0', denominator: '1' },
      afterOverage: { numerator: '1', denominator: '6' },
      changed: 'increased',
      status: 'new-overage',
    });
  });

  it('handles huge integer inputs beyond Number.MAX_SAFE_INTEGER with exact arithmetic', () => {
    const big = '999999999999999999999999999998';
    const bigPlusOne = (BigInt(big) + 1n).toString();
    const rates = [
      makeRate({ model: 'm-big', currency: 'USD', tokensPerRate: '1000', inputMinor: '1' }),
    ];
    const projections = [
      makeProjection({
        model: 'm-big',
        before: { input: big, output: '0' },
        after: { input: bigPlusOne, output: '0' },
      }),
    ];
    const ceilings = [
      makeCeiling({ currency: 'USD', denominator: '1000', maxMinorNumerator: big }),
    ];

    const result = compareTokenSpendToCeilings({ rates, projections, ceilings }, provenance);

    expect(result.report.newOverageCount).toBe(1);
    expect(result.report.currencies[0]).toEqual({
      currency: 'USD',
      estimateCount: 1,
      coverage: 'complete',
      before: { numerator: '499999999999999999999999999999', denominator: '500' },
      after: { numerator: bigPlusOne, denominator: '1000' },
      ceiling: { numerator: '499999999999999999999999999999', denominator: '500' },
      beforeExceeded: false,
      afterExceeded: true,
      beforeOverage: { numerator: '0', denominator: '1' },
      afterOverage: { numerator: '1', denominator: '1000' },
      changed: 'increased',
      status: 'new-overage',
    });
  });

  it('treats missing rates and revision mismatches as uncertain and prevents within-ceiling conclusions', () => {
    const rates = [
      makeRate({ model: 'priced', revision: 'rev-1', tokensPerRate: '1', inputMinor: '1' }),
      makeRate({ model: 'mismatched', revision: 'rev-other', tokensPerRate: '1', inputMinor: '1' }),
    ];
    const projections = [
      makeProjection({
        model: 'priced',
        revision: 'rev-1',
        before: { input: '5', output: '0' },
        after: { input: '8', output: '0' },
      }),
      makeProjection({
        model: 'mismatched',
        revision: 'rev-1',
        // Unchanged high spend with mismatched rate MUST still mark coverage uncertain.
        before: { input: '100', output: '0' },
        after: { input: '100', output: '0' },
      }),
    ];
    const ceilings = [makeCeiling({ currency: 'USD', denominator: '1', maxMinorNumerator: '20' })];

    const result = compareTokenSpendToCeilings({ rates, projections, ceilings }, provenance);

    expect(result.report.coverage).toBe('partial');
    expect(result.report.partial).toBe(true);
    expect(result.report.missingPriceCount).toBe(1);
    expect(result.report.uncertainCount).toBe(1);
    expect(result.report.diagnostics).toEqual([
      { code: 'missing-price', model: 'mismatched', revision: 'rev-1' },
    ]);
    expect(result.report.currencies[0]).toEqual({
      currency: 'USD',
      estimateCount: 1,
      coverage: 'partial',
      before: { numerator: '5', denominator: '1' },
      after: { numerator: '8', denominator: '1' },
      ceiling: { numerator: '20', denominator: '1' },
      beforeExceeded: null,
      afterExceeded: null,
      beforeOverage: { numerator: '0', denominator: '1' },
      afterOverage: { numerator: '0', denominator: '1' },
      changed: 'increased',
      status: 'uncertain',
    });
  });

  it('still flags definite existing overage when known spend already exceeds ceiling despite a missing rate', () => {
    const rates = [
      makeRate({ model: 'priced', revision: 'rev-1', tokensPerRate: '1', inputMinor: '1' }),
    ];
    const projections = [
      makeProjection({
        model: 'priced',
        revision: 'rev-1',
        before: { input: '25', output: '0' },
        after: { input: '30', output: '0' },
      }),
      makeProjection({
        model: 'unpriced',
        revision: 'rev-1',
        before: { input: '1', output: '0' },
        after: { input: '2', output: '0' },
      }),
    ];
    const ceilings = [makeCeiling({ currency: 'USD', denominator: '1', maxMinorNumerator: '20' })];

    const result = compareTokenSpendToCeilings({ rates, projections, ceilings }, provenance);

    expect(result.report.coverage).toBe('partial');
    expect(result.report.partial).toBe(true);
    expect(result.report.existingOverageCount).toBe(1);
    expect(result.report.currencies[0]?.status).toBe('existing-overage');
    expect(result.report.currencies[0]?.beforeExceeded).toBe(true);
    expect(result.report.currencies[0]?.afterExceeded).toBe(true);
  });

  it('keeps coverage complete for zero-token projections with no rate', () => {
    const projections = [
      makeProjection({
        model: 'zero-usage',
        before: { input: '0', output: '0' },
        after: { input: '0', output: '0' },
      }),
    ];
    const ceilings = [makeCeiling({ currency: 'USD', denominator: '1', maxMinorNumerator: '0' })];

    const result = compareTokenSpendToCeilings({ rates: [], projections, ceilings }, provenance);

    expect(result.report.coverage).toBe('complete');
    expect(result.report.partial).toBe(false);
    expect(result.report.missingPriceCount).toBe(0);
    expect(result.report.currencies[0]?.status).toBe('within-ceiling');
  });

  it('rejects malformed, duplicate, sparse, and unbounded inputs without mutating caller objects', () => {
    expect(TOKEN_SPEND_CEILINGS_MAX_ITEMS).toBe(TOKEN_ESTIMATE_TOTALS_MAX_ITEMS);
    expect(TOKEN_SPEND_CEILINGS_MAX_DIGITS).toBe(TOKEN_ESTIMATE_TOTALS_MAX_DIGITS);

    expect(() =>
      compareTokenSpendToCeilings(
        {
          rates: [makeRate()],
          projections: [makeProjection()],
          ceilings: [makeCeiling(), makeCeiling()],
        },
        provenance,
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareTokenSpendToCeilings(
        {
          rates: [],
          projections: [],
          ceilings: [makeCeiling({ denominator: '0' })],
        },
        provenance,
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareTokenSpendToCeilings(
        {
          rates: [],
          projections: [],
          ceilings: [makeCeiling({ currency: 'usd' })],
        },
        provenance,
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareTokenSpendToCeilings(
        {
          rates: [],
          projections: [],
          ceilings: Array(1001).fill(makeCeiling()),
        },
        provenance,
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareTokenSpendToCeilings(
        {
          rates: [],
          projections: [],
          ceilings: new Array(1) as CurrencySpendCeiling[],
        },
        provenance,
      ),
    ).toThrow('invalid normalized input');

    const input = {
      rates: [{ ...makeRate(), extra: 'secret' } as TokenRate],
      projections: [{ ...makeProjection(), extra: 'secret' } as TokenProjection],
      ceilings: [{ ...makeCeiling(), extra: 'secret' } as CurrencySpendCeiling],
    };
    const noisyProvenance = { ...provenance, secret: 'do-not-leak' } as TokenCostProvenance;
    const snapshot = structuredClone({ input, noisyProvenance });

    const result = compareTokenSpendToCeilings(input, noisyProvenance);
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(JSON.stringify(result)).not.toContain('do-not-leak');
    expect({ input, noisyProvenance }).toEqual(snapshot);
  });

  it('bounds intermediate fraction arithmetic when comparing or subtracting large LCM denominators', () => {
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
    const rates = denominators.map((denominator, index) =>
      makeRate({ model: `p-${index}`, tokensPerRate: denominator, inputMinor: '1' }),
    );
    const projections = denominators.map((_, index) =>
      makeProjection({
        model: `p-${index}`,
        before: { input: '0', output: '0' },
        after: { input: '1', output: '0' },
      }),
    );

    expect(() =>
      compareTokenSpendToCeilings({ rates, projections, ceilings: [makeCeiling()] }, provenance),
    ).toThrow('arithmetic limit exceeded');
  });
});
