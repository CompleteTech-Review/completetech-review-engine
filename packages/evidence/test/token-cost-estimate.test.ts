import { describe, expect, it } from 'vitest';
import {
  estimateTokenCosts,
  TOKEN_COST_ESTIMATOR_VERSION,
  type TokenCostProvenance,
  type TokenProjection,
  type TokenRate,
} from '../src/index.js';

const rate: TokenRate = {
  model: 'model-a',
  revision: 'rev-1',
  currency: 'USD',
  tokensPerRate: '1000000',
  inputMinor: '25',
  outputMinor: '100',
};
const usage: TokenProjection = {
  model: 'model-a',
  revision: 'rev-1',
  before: { input: '100', output: '30' },
  after: { input: '110', output: '20' },
};
const provenance: TokenCostProvenance = { repository: 'example', revision: 'abc123' };
const run = (rates: unknown, projections: unknown, source: unknown = provenance) =>
  estimateTokenCosts({ rates, projections } as never, source as never);

describe('offline token cost estimates', () => {
  it('keeps added and reduced usage and fractional minor units separate', () => {
    const result = run([rate], [usage]);
    expect(TOKEN_COST_ESTIMATOR_VERSION).toBe('1.0.0');
    expect(result).toEqual({
      provenance,
      report: {
        kind: 'token-cost-estimate',
        estimatorVersion: '1.0.0',
        evidenceLevel: 'static_tool',
        estimates: [
          {
            model: 'model-a',
            revision: 'rev-1',
            currency: 'USD',
            denominator: '1000000',
            added: { inputTokens: '10', outputTokens: '0', minorNumerator: '250' },
            reduced: { inputTokens: '0', outputTokens: '10', minorNumerator: '1000' },
          },
        ],
        diagnostics: [],
      },
    });
  });
  it('uses exact integers for counts beyond safe numbers and preserves currencies', () => {
    const big = '999999999999999999999999999999';
    const second = {
      ...rate,
      model: 'model-b',
      currency: 'EUR',
      tokensPerRate: '3',
      inputMinor: '2',
    };
    const projection = {
      ...usage,
      before: { input: '0', output: '0' },
      after: { input: big, output: '0' },
    };
    const result = run([second, rate], [{ ...projection, model: 'model-b' }, projection]);
    expect(
      result.report.estimates.map((e) => [e.currency, e.added.minorNumerator, e.denominator]),
    ).toEqual([
      ['USD', (BigInt(big) * 25n).toString(), '1000000'],
      ['EUR', (BigInt(big) * 2n).toString(), '3'],
    ]);
  });
  it('reports missing prices without inventing a cost, while zero change needs no price', () => {
    const missing = { ...usage, model: 'missing' };
    const zero = { ...missing, model: 'zero', after: missing.before };
    const result = run([], [zero, missing]);
    expect(result.report.estimates).toEqual([]);
    expect(result.report.diagnostics).toEqual([
      { code: 'missing-price', model: 'missing', revision: 'rev-1' },
    ]);
  });
  it('does not match another revision or aggregate currencies', () => {
    const result = run([{ ...rate, revision: 'other' }], [usage]);
    expect(result.report.diagnostics).toEqual([
      { code: 'missing-price', model: 'model-a', revision: 'rev-1' },
    ]);
  });
  it('rejects malformed, ambiguous and unbounded inputs with stable errors', () => {
    for (const bad of ['', '-1', '01', '1.0', '1e3', '1'.repeat(31), 3]) {
      expect(() => run([rate], [{ ...usage, after: { ...usage.after, input: bad } }])).toThrow(
        'invalid normalized input',
      );
    }
    for (const bad of ['0', '-1', '01'])
      expect(() => run([{ ...rate, tokensPerRate: bad }], [usage])).toThrow(
        'invalid normalized input',
      );
    expect(() => run([{ ...rate, currency: 'usd' }], [usage])).toThrow('invalid normalized input');
    expect(() => run([rate, rate], [usage])).toThrow('invalid normalized input');
    expect(() => run([rate], [usage, usage])).toThrow('invalid normalized input');
    expect(() => run(Array(1001).fill(rate), [])).toThrow('invalid normalized input');
    expect(() => run([], new Array(1))).toThrow('invalid normalized input');
    expect(() => run([rate], [usage], { repository: '../private', revision: 'abc' })).toThrow(
      'invalid normalized input',
    );
  });
  it('is deterministic, does not mutate inputs or copy extra report data into provenance', () => {
    const rates = [{ ...rate, privateText: 'secret text' }];
    const projections = [{ ...usage, privateText: 'secret text' }];
    const source = { ...provenance, privateText: 'secret text' };
    const snapshot = structuredClone({ rates, projections, source });
    expect(run(rates, projections, source)).toEqual(run(rates, projections, source));
    expect(JSON.stringify(run(rates, projections, source))).not.toContain('secret text');
    expect({ rates, projections, source }).toEqual(snapshot);
  });
});
