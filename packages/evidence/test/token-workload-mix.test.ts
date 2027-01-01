import { describe, expect, it } from 'vitest';
import { projectTokenWorkloadMix, type TokenWorkload } from '../src/token-workload-mix.js';
import { type TokenCostProvenance, type TokenRate } from '../src/token-cost-estimate.js';

const rate: TokenRate = {
  model: 'model-a',
  revision: 'price-1',
  currency: 'USD',
  tokensPerRate: '1000000',
  inputMinor: '25',
  outputMinor: '100',
};
const provenance: TokenCostProvenance = { repository: 'example', revision: 'abc123' };
const workload: TokenWorkload = {
  workloadId: 'chat',
  model: 'model-a',
  revision: 'price-1',
  beforeCalls: '10',
  afterCalls: '20',
  beforePerCall: { input: '100', output: '30' },
  afterPerCall: { input: '100', output: '30' },
};
const run = (rates: unknown, workloads: unknown, source: unknown = provenance) =>
  projectTokenWorkloadMix({ rates, workloads } as never, source as never);

describe('offline token workload mix projection', () => {
  it('projects unchanged per-call sizes across doubled call volume', () => {
    const result = run([rate], [workload]);
    expect(result.report.estimates).toEqual([
      {
        model: 'model-a',
        revision: 'price-1',
        currency: 'USD',
        denominator: '1000000',
        added: { inputTokens: '1000', outputTokens: '300', minorNumerator: '55000' },
        reduced: { inputTokens: '0', outputTokens: '0', minorNumerator: '0' },
      },
    ]);
  });

  it('keeps zero-call workloads and missing prices consistent with estimateTokenCosts', () => {
    const zero = { ...workload, workloadId: 'zero', beforeCalls: '0', afterCalls: '0' };
    const missing = { ...workload, workloadId: 'missing', model: 'model-b' };
    const result = run([], [zero, missing]);
    expect(result.report.estimates).toEqual([]);
    expect(result.report.diagnostics).toEqual([
      { code: 'missing-price', model: 'model-b', revision: 'price-1' },
    ]);
  });

  it('groups workloads sharing a pinned model revision before estimating', () => {
    const other: TokenWorkload = {
      ...workload,
      workloadId: 'batch',
      beforeCalls: '2',
      afterCalls: '1',
      beforePerCall: { input: '20', output: '0' },
      afterPerCall: { input: '20', output: '0' },
    };
    const outputGrowth: TokenWorkload = {
      ...workload,
      beforePerCall: { input: '0', output: '30' },
      afterPerCall: { input: '0', output: '30' },
    };
    const result = run([rate], [other, outputGrowth]);
    expect(result.report.estimates[0]).toMatchObject({
      added: { inputTokens: '0', outputTokens: '300', minorNumerator: '30000' },
      reduced: { inputTokens: '20', outputTokens: '0', minorNumerator: '500' },
    });
    expect(run([rate], [outputGrowth, other])).toEqual(result);
  });

  it('uses exact decimal products beyond floating point precision', () => {
    const large: TokenWorkload = {
      ...workload,
      beforeCalls: '0',
      afterCalls: '9007199254740993',
      beforePerCall: { input: '0', output: '0' },
      afterPerCall: { input: '2', output: '0' },
    };
    expect(run([rate], [large]).report.estimates[0]?.added.inputTokens).toBe('18014398509481986');
  });

  it('rejects duplicate workload identities, malformed values and oversized products', () => {
    expect(() => run([rate], [workload, workload])).toThrow('invalid normalized input');
    expect(() => run([rate], [{ ...workload, revision: '../price' }])).toThrow(
      'invalid normalized input',
    );
    expect(() => run([rate], [{ ...workload, afterCalls: '01' }])).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      run(
        [rate],
        [
          {
            ...workload,
            beforeCalls: '0',
            afterCalls: '999999999999999999999999999999',
            afterPerCall: { input: '9', output: '0' },
          },
        ],
      ),
    ).toThrow('invalid normalized input');
    expect(() => run([rate], new Array(1))).toThrow('invalid normalized input');
  });
});
