import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareTokenCacheRateImpact,
  type TokenCacheRate,
} from '../src/token-cache-rate-impact.js';
import { estimateTokenCosts } from '../src/token-cost-estimate.js';

const provenance = { repository: 'fixture', revision: 'head' };
const rate: TokenCacheRate = {
  model: 'm',
  revision: 'r1',
  currency: 'USD',
  tokensPerRate: '7',
  inputMinor: '11',
  cacheReadMinor: '2',
  outputMinor: '5',
};
const projection = {
  id: 'p',
  model: 'm',
  revision: 'r1',
  before: { input: '100', cachedInput: '10', output: '20' },
  after: { input: '100', cachedInput: '30', output: '20' },
};
const run = (rates: readonly TokenCacheRate[], projections = [projection]) =>
  compareTokenCacheRateImpact({ rates, projections }, provenance).report;

describe('offline token cache rate impact', () => {
  it('splits fixed input volume when the explicitly cached fraction changes', () => {
    expect(run([rate]).comparisons[0]).toMatchObject({
      uncachedInput: { numerator: '-220', denominator: '7' },
      cachedInput: { numerator: '40', denominator: '7' },
      output: { numerator: '0', denominator: '1' },
      combined: { numerator: '-180', denominator: '7' },
    });
  });
  it('reconciles with estimateTokenCosts for zero cached tokens and equal rates', () => {
    const zero = {
      ...projection,
      before: { ...projection.before, cachedInput: '0' },
      after: { ...projection.after, cachedInput: '0' },
    };
    const equal = { ...rate, cacheReadMinor: rate.inputMinor };
    for (const [r, p] of [
      [rate, zero],
      [equal, projection],
    ] as const) {
      const split = run([r], [p]).comparisons[0]!;
      const regular = estimateTokenCosts(
        {
          rates: [r],
          projections: [
            {
              model: p.model,
              revision: p.revision,
              before: { input: p.before.input, output: p.before.output },
              after: { input: p.after.input, output: p.after.output },
            },
          ],
        },
        provenance,
      ).report.estimates[0]!;
      expect(BigInt(split.combined.numerator) * BigInt(regular.denominator)).toBe(
        BigInt(regular.added.minorNumerator) * BigInt(split.combined.denominator),
      );
    }
  });
  it('retains exact fractions with distinct denominators and large integers', () => {
    const p = {
      ...projection,
      before: { input: '999999999999999999999999999999', cachedInput: '1', output: '0' },
      after: { input: '999999999999999999999999999999', cachedInput: '2', output: '0' },
    };
    const result = run([{ ...rate, tokensPerRate: '13' }], [p]).comparisons[0]!;
    expect(result.uncachedInput).toEqual({ numerator: '-11', denominator: '13' });
    expect(result.cachedInput).toEqual({ numerator: '2', denominator: '13' });
    expect(result.combined).toEqual({ numerator: '-9', denominator: '13' });
    const second = {
      ...projection,
      id: 'other',
      model: 'other',
      before: { input: '0', cachedInput: '0', output: '0' },
      after: { input: '1', cachedInput: '0', output: '0' },
    };
    const separate = run(
      [rate, { ...rate, model: 'other', tokensPerRate: '13', currency: 'EUR' }],
      [projection, second],
    );
    expect(separate.comparisons.map((x) => [x.currency, x.denominator])).toEqual([
      ['EUR', '13'],
      ['USD', '7'],
    ]);
  });
  it('keeps missing cache prices, excess cached counts, and revision mismatches explicit', () => {
    const noCachePrice = { ...rate };
    delete noCachePrice.cacheReadMinor;
    expect(run([noCachePrice]).diagnostics).toEqual([{ code: 'missing-cache-price', id: 'p' }]);
    expect(() =>
      run([rate], [{ ...projection, after: { ...projection.after, cachedInput: '101' } }]),
    ).toThrow('invalid normalized input');
    expect(run([{ ...rate, revision: 'r2' }]).diagnostics).toEqual([
      { code: 'revision-mismatch', id: 'p' },
    ]);
  });
  it('replays fixture witnesses exactly and excludes unknowns from scoring', () => {
    const fixture = JSON.parse(
      readFileSync(
        new URL(
          '../../../fixtures/evaluation/token-cache-rate-impact-v1/corpus.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      cases: {
        id: string;
        label: 'clean' | 'defect' | 'unknown';
        rates: TokenCacheRate[];
        projections: Parameters<typeof compareTokenCacheRateImpact>[0]['projections'];
        witness: string | null;
      }[];
    };
    let tp = 0,
      fp = 0,
      fn = 0;
    for (const c of fixture.cases) {
      const diagnostics = compareTokenCacheRateImpact(
        { rates: c.rates, projections: c.projections },
        { repository: 'fixture', revision: c.id },
      ).report.diagnostics;
      const predicted = diagnostics.map((d) => `${d.id}:${d.code}`).sort();
      const expected = c.witness ? [c.witness] : [];
      if (c.label === 'unknown') {
        expect(predicted).toEqual(expected);
        continue;
      }
      const p = new Set(predicted),
        e = new Set(expected);
      tp += [...p].filter((x) => e.has(x)).length;
      fp += [...p].filter((x) => !e.has(x)).length;
      fn += [...e].filter((x) => !p.has(x)).length;
    }
    expect({ tp, fp, fn }).toEqual({ tp: 2, fp: 0, fn: 0 });
  });
});
