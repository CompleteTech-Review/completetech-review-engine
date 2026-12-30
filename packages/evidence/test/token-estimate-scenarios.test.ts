import { describe, expect, it } from 'vitest';
import { estimateTokenScenarios } from '../src/token-estimate-scenarios.js';
import type {
  TokenCostProvenance,
  TokenProjection,
  TokenRate,
} from '../src/token-cost-estimate.js';

const provenance: TokenCostProvenance = { repository: 'example-repo', revision: 'run-1' };
const projections: TokenProjection[] = [
  {
    model: 'alpha',
    revision: 'projection-v1',
    before: { input: '10', output: '0' },
    after: { input: '20', output: '0' },
  },
  {
    model: 'beta',
    revision: 'projection-v1',
    before: { input: '0', output: '8' },
    after: { input: '0', output: '3' },
  },
];
const rate = (model: string, revision: string, fields: Partial<TokenRate> = {}): TokenRate => ({
  model,
  revision,
  currency: 'USD',
  tokensPerRate: '10',
  inputMinor: '2',
  outputMinor: '4',
  ...fields,
});
const input = (
  first = [rate('alpha', 'rate-a'), rate('beta', 'rate-a')],
  second = [rate('alpha', 'rate-b'), rate('beta', 'rate-b')],
) => ({
  workloadId: 'same-workload',
  projections,
  scenarios: [
    { revision: 'rate-a', rates: first },
    { revision: 'rate-b', rates: second },
  ] as const,
});

describe('two revision token estimate scenarios', () => {
  it('estimates the same quantities independently under changed rates and preserves provenance', () => {
    const result = estimateTokenScenarios(
      input(
        [rate('alpha', 'rate-a'), rate('beta', 'rate-a')],
        [
          rate('alpha', 'rate-b', { inputMinor: '5' }),
          rate('beta', 'rate-b', { outputMinor: '8' }),
        ],
      ),
      provenance,
    );
    expect(result.provenance).toEqual(provenance);
    expect(result.report.evidenceLevel).toBe('static_tool');
    expect(result.report.workloadId).toBe('same-workload');
    expect(result.report.partial).toBe(false);
    expect(result.report.scenarios.map((scenario) => scenario.totals.totals)).toEqual([
      [
        {
          currency: 'USD',
          estimateCount: 2,
          added: { numerator: '2', denominator: '1' },
          reduced: { numerator: '2', denominator: '1' },
        },
      ],
      [
        {
          currency: 'USD',
          estimateCount: 2,
          added: { numerator: '5', denominator: '1' },
          reduced: { numerator: '4', denominator: '1' },
        },
      ],
    ]);
  });

  it('keeps currencies separate, combines distinct denominators exactly, and supports multiple models', () => {
    const result = estimateTokenScenarios(
      input(
        [
          rate('alpha', 'rate-a', { tokensPerRate: '3', inputMinor: '1' }),
          rate('beta', 'rate-a', { tokensPerRate: '7', outputMinor: '2' }),
        ],
        [
          rate('alpha', 'rate-b', { currency: 'EUR', tokensPerRate: '5' }),
          rate('beta', 'rate-b', { tokensPerRate: '11' }),
        ],
      ),
      provenance,
    );
    expect(result.report.scenarios[0].totals.totals).toEqual([
      {
        currency: 'USD',
        estimateCount: 2,
        added: { numerator: '10', denominator: '3' },
        reduced: { numerator: '10', denominator: '7' },
      },
    ]);
    expect(result.report.scenarios[1].totals.totals.map((total) => total.currency)).toEqual([
      'EUR',
      'USD',
    ]);
    expect(result.report.coverage).toBe('partial');
    expect(result.report.diagnostics).toEqual([
      { code: 'currency-mismatch', model: 'alpha', revisions: ['rate-a', 'rate-b'] },
    ]);
  });

  it('marks missing prices partial without borrowing a rate from the other revision', () => {
    const result = estimateTokenScenarios(
      input([rate('alpha', 'rate-a'), rate('beta', 'rate-a')], [rate('beta', 'rate-b')]),
      provenance,
    );
    expect(result.report.coverage).toBe('partial');
    expect(result.report.scenarios[1].totals.diagnostics).toEqual([
      { code: 'missing-price', model: 'alpha', revision: 'rate-b' },
    ]);
    expect(result.report.diagnostics).toEqual([
      { code: 'missing-price', model: 'alpha', revisions: ['rate-a', 'rate-b'] },
    ]);
  });

  it('checks rate inventories for unchanged models before comparing currencies', () => {
    const unchanged = ['unpriced', 'one-sided', 'currency-change'].map((model) => ({
      model,
      revision: 'projection-v1',
      before: { input: '5', output: '0' },
      after: { input: '5', output: '0' },
    }));
    const result = estimateTokenScenarios(
      {
        workloadId: 'unchanged-workload',
        projections: unchanged,
        scenarios: [
          {
            revision: 'rate-a',
            rates: [rate('one-sided', 'rate-a'), rate('currency-change', 'rate-a')],
          },
          {
            revision: 'rate-b',
            rates: [rate('currency-change', 'rate-b', { currency: 'EUR' })],
          },
        ],
      },
      provenance,
    );

    expect(result.report.coverage).toBe('partial');
    expect(result.report.diagnostics).toEqual([
      { code: 'currency-mismatch', model: 'currency-change', revisions: ['rate-a', 'rate-b'] },
      { code: 'missing-price', model: 'one-sided', revisions: ['rate-a', 'rate-b'] },
      { code: 'missing-price', model: 'unpriced', revisions: ['rate-a', 'rate-b'] },
    ]);
  });

  it('retains exact arithmetic beyond safe integer precision', () => {
    const huge = '999999999999999999999999999999';
    const workload = {
      workloadId: 'huge',
      projections: [
        {
          model: 'alpha',
          revision: 'p',
          before: { input: '0', output: '0' },
          after: { input: huge, output: '0' },
        },
      ],
      scenarios: [
        {
          revision: 'rate-a',
          rates: [rate('alpha', 'rate-a', { tokensPerRate: '3', inputMinor: '2' })],
        },
        {
          revision: 'rate-b',
          rates: [rate('alpha', 'rate-b', { tokensPerRate: '7', inputMinor: '3' })],
        },
      ] as const,
    };
    const result = estimateTokenScenarios(workload, provenance);
    expect(result.report.scenarios[0].totals.totals[0]?.added).toEqual({
      numerator: ((BigInt(huge) / 3n) * 2n).toString(),
      denominator: '1',
    });
    expect(result.report.scenarios[1].totals.totals[0]?.added).toEqual({
      numerator: ((BigInt(huge) / 7n) * 3n).toString(),
      denominator: '1',
    });
  });

  it('rejects revision fallback, unknown models, duplicate model mappings and malformed workload identity', () => {
    expect(() => estimateTokenScenarios(input([rate('alpha', 'wrong')]), provenance)).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      estimateTokenScenarios(input([rate('alpha', 'rate-a'), rate('gamma', 'rate-a')]), provenance),
    ).toThrow('invalid normalized input');
    expect(() =>
      estimateTokenScenarios(input([rate('alpha', 'rate-a'), rate('alpha', 'rate-a')]), provenance),
    ).toThrow('invalid normalized input');
    expect(() =>
      estimateTokenScenarios({ ...input(), workloadId: '../other' }, provenance),
    ).toThrow('invalid normalized input');
  });
});
