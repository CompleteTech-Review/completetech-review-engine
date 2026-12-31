import { describe, expect, it } from 'vitest';
import {
  estimateTokenCostVolumeEnvelope,
  TOKEN_COST_VOLUME_ENVELOPE_MAX_ITEMS,
} from '../src/token-cost-volume-envelope.js';
import { estimateTokenTotals } from '../src/token-estimate-totals.js';
import type { TokenCostVolumeItem } from '../src/token-cost-volume-envelope.js';
import type { TokenCostProvenance, TokenRate } from '../src/token-cost-estimate.js';

const provenance: TokenCostProvenance = { repository: 'sample-repo', revision: 'rev-1' };
const rate = (
  model: string,
  currency = 'USD',
  denominator = '10',
  input = '2',
  output = '3',
): TokenRate => ({
  model,
  revision: 'price-1',
  currency,
  tokensPerRate: denominator,
  inputMinor: input,
  outputMinor: output,
});
const item = (
  itemId: string,
  model: string,
  before: [string, string],
  after: [string, string],
  min = '1',
  max = min,
): TokenCostVolumeItem => ({
  itemId,
  model,
  revision: 'price-1',
  before: { input: before[0], output: before[1] },
  after: { input: after[0], output: after[1] },
  calls: { min, max },
});

describe('token cost volume envelope', () => {
  it('matches exact token totals for degenerate call ranges', () => {
    const rates = [rate('rise'), rate('fall', 'USD', '7', '1', '4')];
    const items = [
      item('a', 'rise', ['2', '8'], ['5', '9']),
      item('b', 'fall', ['7', '3'], ['1', '5']),
    ];
    const envelope = estimateTokenCostVolumeEnvelope({ rates, items }, provenance).report
      .currencies[0]!;
    const totals = estimateTokenTotals(
      {
        rates,
        projections: items.map(({ model, revision, before, after }) => ({
          model,
          revision,
          before: {
            input: (
              BigInt(before.input) * BigInt(items.find((i) => i.model === model)!.calls.min)
            ).toString(),
            output: (
              BigInt(before.output) * BigInt(items.find((i) => i.model === model)!.calls.min)
            ).toString(),
          },
          after: {
            input: (
              BigInt(after.input) * BigInt(items.find((i) => i.model === model)!.calls.min)
            ).toString(),
            output: (
              BigInt(after.output) * BigInt(items.find((i) => i.model === model)!.calls.min)
            ).toString(),
          },
        })),
      },
      provenance,
    ).report.totals[0]!;
    expect(envelope.lower.added).toEqual(totals.added);
    expect(envelope.lower.reduced).toEqual(totals.reduced);
    expect(envelope.upper).toEqual(envelope.lower);
  });

  it('chooses endpoints per item by sign and exhaustively encloses every small workload', () => {
    const rates = [
      rate('grow'),
      rate('shrink', 'USD', '6', '5', '1'),
      rate('other', 'EUR', '4', '0', '3'),
    ];
    const items = [
      item('growth', 'grow', ['0', '0'], ['1', '0'], '1', '3'),
      item('reduction', 'shrink', ['1', '0'], ['0', '0'], '2', '4'),
      item('mixed', 'other', ['0', '1'], ['2', '0'], '1', '2'),
    ];
    const result = estimateTokenCostVolumeEnvelope({ rates, items }, provenance).report;
    const usd = result.currencies.find((c) => c.currency === 'USD')!;
    expect(usd.lower.net).toEqual({ numerator: '-47', denominator: '15' });
    expect(usd.upper.net).toEqual({ numerator: '-16', denominator: '15' });
    for (let a = 1; a <= 3; a++)
      for (let b = 2; b <= 4; b++)
        for (let c = 1; c <= 2; c++) {
          const exact = estimateTokenTotals(
            {
              rates,
              projections: items.map(({ model, revision, before, after }, i) => {
                const calls = [a, b, c][i]!;
                const scaled = (v: string) => (BigInt(v) * BigInt(calls)).toString();
                return {
                  model,
                  revision,
                  before: { input: scaled(before.input), output: scaled(before.output) },
                  after: { input: scaled(after.input), output: scaled(after.output) },
                };
              }),
            },
            provenance,
          ).report.totals;
          const ccy = exact.find((entry) => entry.currency === 'USD')!;
          const signedNumerator =
            BigInt(ccy.added.numerator) * BigInt(ccy.reduced.denominator) -
            BigInt(ccy.reduced.numerator) * BigInt(ccy.added.denominator);
          const signedDenominator = BigInt(ccy.added.denominator) * BigInt(ccy.reduced.denominator);
          const loN = BigInt(usd.lower.net.numerator) * signedDenominator;
          const valueN = signedNumerator * BigInt(usd.lower.net.denominator);
          const hiN = BigInt(usd.upper.net.numerator) * signedDenominator;
          expect(valueN >= loN && valueN <= hiN).toBe(true);
        }
  });

  it('keeps currencies and incomplete pricing separate with stable diagnostics', () => {
    const result = estimateTokenCostVolumeEnvelope(
      {
        rates: [rate('priced', 'EUR')],
        items: [
          item('z', 'missing', ['0', '0'], ['1', '0'], '0', '2'),
          item('a', 'priced', ['0', '0'], ['1', '0'], '0', '2'),
        ],
      },
      provenance,
    ).report;
    expect(result.coverage).toBe('partial');
    expect(result.diagnostics).toEqual([
      { code: 'missing-price', model: 'missing', revision: 'price-1' },
    ]);
    expect(result.currencies.map((c) => c.currency)).toEqual(['EUR']);
  });

  it('rejects malformed ranges, duplicate item identities, sparse and oversized inputs', () => {
    const one = item('a', 'm', ['0', '0'], ['1', '0']);
    expect(TOKEN_COST_VOLUME_ENVELOPE_MAX_ITEMS).toBe(1000);
    expect(() =>
      estimateTokenCostVolumeEnvelope(
        { rates: [rate('m')], items: [{ ...one, calls: { min: '3', max: '2' } }] },
        provenance,
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      estimateTokenCostVolumeEnvelope({ rates: [rate('m')], items: [one, one] }, provenance),
    ).toThrow('invalid normalized input');
    expect(() =>
      estimateTokenCostVolumeEnvelope({ rates: [rate('m')], items: new Array(1) }, provenance),
    ).toThrow('invalid normalized input');
    expect(() =>
      estimateTokenCostVolumeEnvelope({ rates: [], items: Array(1001).fill(one) }, provenance),
    ).toThrow('invalid normalized input');
  });
});
