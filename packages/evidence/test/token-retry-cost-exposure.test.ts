import { describe, expect, it } from 'vitest';
import { TOKEN_COST_ESTIMATOR_VERSION, type TokenRate } from '../src/token-cost-estimate.js';
import { estimateTokenRetryCostExposure } from '../src/token-retry-cost-exposure.js';

const provenance = { repository: 'sample', revision: 'head-1' };
const rate: TokenRate = {
  model: 'primary',
  revision: 'v1',
  currency: 'USD',
  tokensPerRate: '10',
  inputMinor: '2',
  outputMinor: '3',
};
const first = { model: 'primary', revision: 'v1', input: '2', output: '1' };
const retry = { ...first, input: '1', output: '0' };
const fallback = { ...first, model: 'alternate', input: '1' };
const amount = (currency: string, numerator: string, denominator: string) => ({
  currency,
  minor: { numerator, denominator },
});

describe('offline token retry cost exposure', () => {
  it('prices a single success without adding a retry', () => {
    const result = estimateTokenRetryCostExposure({ rates: [rate], attempts: [first] }, provenance);
    expect(result).toEqual({
      provenance,
      report: {
        kind: 'token-retry-cost-exposure',
        version: '1.0.0',
        estimatorVersion: TOKEN_COST_ESTIMATOR_VERSION,
        evidenceLevel: 'static_tool',
        coverage: 'complete',
        partial: false,
        firstAttempt: {
          ...first,
          attemptNumber: 1,
          coverage: 'complete',
          cost: amount('USD', '7', '10'),
        },
        retryPrefixes: [],
        diagnostics: [],
      },
    });
  });

  it('prices each attempt independently and separates retry-only from all-attempt totals', () => {
    const alternate = { ...rate, model: fallback.model, tokensPerRate: '6', inputMinor: '1' };
    const { report } = estimateTokenRetryCostExposure(
      { rates: [alternate, rate], attempts: [first, retry, fallback] },
      provenance,
    );
    expect(report.firstAttempt.cost).toEqual(amount('USD', '7', '10'));
    expect(report.retryPrefixes).toEqual([
      {
        attempt: {
          ...retry,
          attemptNumber: 2,
          coverage: 'complete',
          cost: amount('USD', '1', '5'),
        },
        incremental: { coverage: 'complete', totals: [amount('USD', '1', '5')] },
        cumulative: { coverage: 'complete', totals: [amount('USD', '9', '10')] },
      },
      {
        attempt: {
          ...fallback,
          attemptNumber: 3,
          coverage: 'complete',
          cost: amount('USD', '2', '3'),
        },
        incremental: { coverage: 'complete', totals: [amount('USD', '13', '15')] },
        cumulative: { coverage: 'complete', totals: [amount('USD', '47', '30')] },
      },
    ]);
  });

  it('keeps currencies separate and rate ordering and extra fields out of the result', () => {
    const rates = [
      { ...rate, extra: 'discard' },
      { ...rate, revision: 'v2', currency: 'EUR' },
    ];
    const attempts = [first, { ...retry, revision: 'v2', extra: 'discard' }, retry];
    const source = { ...provenance, extra: 'discard' };
    const original = structuredClone({ rates, attempts, source });
    const result = estimateTokenRetryCostExposure({ rates, attempts }, source);
    expect(result).toEqual(
      estimateTokenRetryCostExposure({ rates: rates.toReversed(), attempts }, provenance),
    );
    expect(result.provenance).toEqual(provenance);
    expect(JSON.stringify(result)).not.toContain('discard');
    expect({ rates, attempts, source }).toEqual(original);
    const [second, third] = result.report.retryPrefixes;
    expect(second!.incremental.totals).toEqual([amount('EUR', '1', '5')]);
    expect(third!.incremental.totals).toEqual([amount('EUR', '1', '5'), amount('USD', '1', '5')]);
    expect(third!.cumulative.totals).toEqual([amount('EUR', '1', '5'), amount('USD', '9', '10')]);
  });

  it('locates missing revisions and carries partial coverage forward only where affected', () => {
    const missing = { ...first, revision: 'v2' };
    const { report } = estimateTokenRetryCostExposure(
      { rates: [rate], attempts: [missing, retry, missing, first] },
      provenance,
    );
    expect(report.coverage).toBe('partial');
    expect(report.partial).toBe(true);
    expect(report.diagnostics).toEqual(
      [1, 3].map((attemptNumber) => ({
        attemptNumber,
        code: 'missing-price',
        model: 'primary',
        revision: 'v2',
      })),
    );
    expect(report.firstAttempt).toMatchObject({ coverage: 'partial', cost: null });
    const [second, third, fourth] = report.retryPrefixes;
    expect(second!.incremental).toEqual({
      coverage: 'complete',
      totals: [amount('USD', '1', '5')],
    });
    expect(second!.cumulative).toEqual({ coverage: 'partial', totals: [amount('USD', '1', '5')] });
    expect(third!.attempt.cost).toBeNull();
    expect(third!.incremental).toEqual({ coverage: 'partial', totals: [amount('USD', '1', '5')] });
    expect(fourth!.attempt.coverage).toBe('complete');
    expect(fourth!.incremental).toEqual({
      coverage: 'partial',
      totals: [amount('USD', '9', '10')],
    });
    expect(fourth!.cumulative).toEqual(fourth!.incremental);
  });

  it('keeps earlier prices complete when only the fallback is unpriced', () => {
    const { report } = estimateTokenRetryCostExposure(
      { rates: [rate], attempts: [first, fallback] },
      provenance,
    );
    expect(report.firstAttempt.coverage).toBe('complete');
    expect(report.retryPrefixes[0]).toEqual({
      attempt: { ...fallback, attemptNumber: 2, coverage: 'partial', cost: null },
      incremental: { coverage: 'partial', totals: [] },
      cumulative: { coverage: 'partial', totals: [amount('USD', '7', '10')] },
    });
    expect(report.diagnostics).toEqual([
      { attemptNumber: 2, code: 'missing-price', model: 'alternate', revision: 'v1' },
    ]);
  });

  it('distinguishes a priced zero from zero tokens needing no price', () => {
    const zero = { ...first, input: '0', output: '0' };
    const { report } = estimateTokenRetryCostExposure(
      { rates: [rate], attempts: [zero, { ...zero, model: 'unknown' }] },
      provenance,
    );
    expect(report.firstAttempt.cost).toEqual(amount('USD', '0', '1'));
    expect(report.retryPrefixes[0]!.incremental).toEqual({ coverage: 'complete', totals: [] });
    expect(report.diagnostics).toEqual([]);
    expect(report.coverage).toBe('complete');
  });

  it('preserves 30-digit counts and rates across repeated attempts and JSON serialization', () => {
    const big = '9'.repeat(30);
    const attempt = { ...first, input: big, output: big };
    const { report } = estimateTokenRetryCostExposure(
      { rates: [{ ...rate, inputMinor: big, outputMinor: big }], attempts: [attempt, attempt] },
      provenance,
    );
    const product = BigInt(big) ** 2n;
    expect(report.firstAttempt.cost).toEqual(amount('USD', String(product), '5'));
    expect(report.retryPrefixes[0]!.cumulative.totals).toEqual([
      amount('USD', String(2n * product), '5'),
    ]);
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
  });

  it('accepts 1,000 attempts and rejects oversized, sparse or malformed inputs', () => {
    const attempts = Array.from({ length: 1000 }, () => retry);
    const result = estimateTokenRetryCostExposure({ rates: [rate], attempts }, provenance);
    expect(result.report.retryPrefixes.at(-1)!.cumulative.totals).toEqual([
      amount('USD', '200', '1'),
    ]);
    for (const invalid of [
      [],
      [...attempts, first],
      new Array(2),
      [first, null],
      [first, { ...retry, input: '01' }],
      [{ ...first, output: '1'.repeat(31) }],
      [{ ...first, revision: 'bad revision' }],
      [{ ...first, output: 0 }],
      [{ ...first, input: '-1' }],
    ]) {
      expect(() =>
        estimateTokenRetryCostExposure({ rates: [rate], attempts: invalid }, provenance),
      ).toThrow('invalid normalized input');
    }
    for (const rates of [
      [rate, rate],
      new Array(1),
      [rate, { ...rate, model: 'unused', tokensPerRate: '0' }],
      Array.from({ length: 1001 }, (_, i) => ({ ...rate, model: String(i) })),
    ]) {
      expect(() =>
        estimateTokenRetryCostExposure({ rates, attempts: [first] }, provenance),
      ).toThrow('invalid normalized input');
    }
    expect(() =>
      estimateTokenRetryCostExposure(
        { rates: [], attempts: [first] },
        { ...provenance, repository: '' },
      ),
    ).toThrow('invalid normalized input');
  });

  it('rejects prefixes whose exact denominators exceed the arithmetic bound', () => {
    const rates = Array.from({ length: 25 }, (_, i) => ({
      ...rate,
      model: String(i),
      inputMinor: '1',
      tokensPerRate: String(10n ** 29n + BigInt(i)),
    }));
    const attempts = rates.map(({ model }) => ({ ...retry, model }));
    expect(() => estimateTokenRetryCostExposure({ rates, attempts }, provenance)).toThrow(
      'arithmetic limit exceeded',
    );
  });
});
