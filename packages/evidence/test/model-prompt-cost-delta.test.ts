import { describe, expect, it } from 'vitest';
import {
  compareModelPromptCosts,
  MODEL_PROMPT_COST_DELTA_VERSION,
  type ModelPromptCostPair,
} from '../src/model-prompt-cost-delta.js';
import {
  TOKEN_COST_ESTIMATOR_VERSION,
  type TokenCostProvenance,
  type TokenRate,
} from '../src/token-cost-estimate.js';

const baseRate: TokenRate = {
  model: 'model-a',
  revision: 'price-v1',
  currency: 'USD',
  tokensPerRate: '1000000',
  inputMinor: '25',
  outputMinor: '100',
};

const basePrompt: ModelPromptCostPair = {
  promptId: 'prompt.summarize',
  beforeRevision: 'prompt-v1',
  afterRevision: 'prompt-v2',
  model: 'model-a',
  pricingRevision: 'price-v1',
  before: { input: '100', output: '30' },
  after: { input: '140', output: '40' },
};

const provenance: TokenCostProvenance = { repository: 'example-repo', revision: 'sha-123' };

const run = (rates: unknown, prompts: unknown, source: unknown = provenance) =>
  compareModelPromptCosts({ rates, prompts } as never, source as never);

describe('ModelGuard offline prompt cost delta', () => {
  it('reports token cost growth and caps ModelGuard conclusions at model_inferred', () => {
    const result = run([baseRate], [basePrompt]);
    expect(MODEL_PROMPT_COST_DELTA_VERSION).toBe('1.0.0');
    expect(TOKEN_COST_ESTIMATOR_VERSION).toBe('1.0.0');
    expect(result).toEqual({
      provenance,
      report: {
        kind: 'model-prompt-cost-delta',
        version: '1.0.0',
        estimatorVersion: '1.0.0',
        estimatorEvidenceLevel: 'static_tool',
        evidenceLevel: 'model_inferred',
        comparisons: [
          {
            promptId: 'prompt.summarize',
            beforeRevision: 'prompt-v1',
            afterRevision: 'prompt-v2',
            model: 'model-a',
            pricingRevision: 'price-v1',
            currency: 'USD',
            denominator: '1000000',
            direction: 'growth',
            added: { inputTokens: '40', outputTokens: '10', minorNumerator: '2000' },
            reduced: { inputTokens: '0', outputTokens: '0', minorNumerator: '0' },
            evidenceLevel: 'model_inferred',
          },
        ],
        diagnostics: [],
      },
    });
  });

  it('reports reduction, no change and mixed directions without cancelling sides', () => {
    const reduced: ModelPromptCostPair = {
      ...basePrompt,
      promptId: 'prompt.a-reduced',
      before: { input: '200', output: '50' },
      after: { input: '150', output: '40' },
    };
    const unchanged: ModelPromptCostPair = {
      ...basePrompt,
      promptId: 'prompt.b-unchanged',
      before: { input: '100', output: '20' },
      after: { input: '100', output: '20' },
    };
    const mixed: ModelPromptCostPair = {
      ...basePrompt,
      promptId: 'prompt.c-mixed',
      before: { input: '100', output: '30' },
      after: { input: '110', output: '20' },
    };
    const result = run([baseRate], [mixed, unchanged, reduced]);
    expect(
      result.report.comparisons.map((c) => [c.promptId, c.direction, c.added, c.reduced]),
    ).toEqual([
      [
        'prompt.a-reduced',
        'reduction',
        { inputTokens: '0', outputTokens: '0', minorNumerator: '0' },
        { inputTokens: '50', outputTokens: '10', minorNumerator: '2250' },
      ],
      [
        'prompt.b-unchanged',
        'no-change',
        { inputTokens: '0', outputTokens: '0', minorNumerator: '0' },
        { inputTokens: '0', outputTokens: '0', minorNumerator: '0' },
      ],
      [
        'prompt.c-mixed',
        'mixed',
        { inputTokens: '10', outputTokens: '0', minorNumerator: '250' },
        { inputTokens: '0', outputTokens: '10', minorNumerator: '1000' },
      ],
    ]);
  });

  it('keeps distinct prompts using the same model and pricing revision separate', () => {
    const secondPrompt: ModelPromptCostPair = {
      ...basePrompt,
      promptId: 'prompt.classify',
      beforeRevision: 'cls-v3',
      afterRevision: 'cls-v4',
      before: { input: '50', output: '10' },
      after: { input: '40', output: '10' },
    };
    const result = run([baseRate], [basePrompt, secondPrompt]);
    expect(result.report.comparisons).toHaveLength(2);
    expect(
      result.report.comparisons.map((c) => [c.promptId, c.direction, c.model, c.pricingRevision]),
    ).toEqual([
      ['prompt.classify', 'reduction', 'model-a', 'price-v1'],
      ['prompt.summarize', 'growth', 'model-a', 'price-v1'],
    ]);
  });

  it('preserves exact integer numerators, denominators and currencies beyond safe numeric precision', () => {
    const big = '999999999999999999999999999999';
    const eurRate: TokenRate = {
      model: 'model-b',
      revision: 'price-eu-1',
      currency: 'EUR',
      tokensPerRate: '3',
      inputMinor: '2',
      outputMinor: '7',
    };
    const bigPromptA: ModelPromptCostPair = {
      ...basePrompt,
      promptId: 'prompt.big-usd',
      before: { input: '0', output: '0' },
      after: { input: big, output: '1' },
    };
    const bigPromptB: ModelPromptCostPair = {
      ...basePrompt,
      promptId: 'prompt.big-eur',
      model: 'model-b',
      pricingRevision: 'price-eu-1',
      before: { input: big, output: '0' },
      after: { input: '0', output: '0' },
    };
    const result = run([baseRate, eurRate], [bigPromptB, bigPromptA]);
    expect(
      result.report.comparisons.map((c) => [
        c.promptId,
        c.currency,
        c.denominator,
        c.added.minorNumerator,
        c.reduced.minorNumerator,
      ]),
    ).toEqual([
      ['prompt.big-eur', 'EUR', '3', '0', (BigInt(big) * 2n).toString()],
      ['prompt.big-usd', 'USD', '1000000', (BigInt(big) * 25n + 100n).toString(), '0'],
    ]);
  });

  it('reports missing prices and mismatched pricing revisions without inventing costs', () => {
    const missingPrompt: ModelPromptCostPair = {
      ...basePrompt,
      promptId: 'prompt.missing',
      model: 'model-unknown',
      pricingRevision: 'price-v1',
    };
    const mismatchedPrompt: ModelPromptCostPair = {
      ...basePrompt,
      promptId: 'prompt.mismatched',
      pricingRevision: 'price-v2',
    };
    const unchangedMissing: ModelPromptCostPair = {
      ...basePrompt,
      promptId: 'prompt.zero-missing',
      model: 'model-unknown',
      after: basePrompt.before,
    };
    const result = run([baseRate], [missingPrompt, mismatchedPrompt, unchangedMissing]);
    expect(result.report.comparisons).toEqual([]);
    expect(result.report.diagnostics).toEqual([
      {
        code: 'missing-price',
        promptId: 'prompt.mismatched',
        beforeRevision: 'prompt-v1',
        afterRevision: 'prompt-v2',
        model: 'model-a',
        pricingRevision: 'price-v2',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'missing-price',
        promptId: 'prompt.missing',
        beforeRevision: 'prompt-v1',
        afterRevision: 'prompt-v2',
        model: 'model-unknown',
        pricingRevision: 'price-v1',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('rejects duplicate prompt identities, duplicate rates, malformed counts and sparse arrays', () => {
    expect(() =>
      run(
        [baseRate],
        [basePrompt, { ...basePrompt, model: 'model-b', pricingRevision: 'price-v2' }],
      ),
    ).toThrow('invalid normalized input');
    expect(() => run([baseRate, baseRate], [basePrompt])).toThrow('invalid normalized input');
    expect(() => run([baseRate], [{ ...basePrompt, after: { input: '-1', output: '0' } }])).toThrow(
      'invalid normalized input',
    );
    expect(() => run([baseRate], new Array(1))).toThrow('invalid normalized input');
    expect(() => run(new Array(1), [])).toThrow('invalid normalized input');
    expect(() => run([{ ...baseRate, tokensPerRate: '0' }], [])).toThrow(
      'invalid normalized input',
    );
    expect(() => run([baseRate], [], { repository: '../private', revision: 'abc' })).toThrow(
      'invalid normalized input',
    );
  });

  it('omits prompt bodies, variable values and unknown extra properties without mutating inputs', () => {
    const rates = [{ ...baseRate, providerKey: 'secret-rate-key' }];
    const prompts = [
      {
        ...basePrompt,
        promptBody: 'You are a secret system prompt',
        variables: { customerToken: 'tok_secret_123' },
      },
    ];
    const source = { ...provenance, extra: 'secret-provenance-note' };
    const snapshot = structuredClone({ rates, prompts, source });

    const first = run(rates, prompts, source);
    const second = run(rates, prompts, source);
    expect(first).toEqual(second);
    const serialized = JSON.stringify(first);
    expect(serialized).not.toContain('secret system prompt');
    expect(serialized).not.toContain('tok_secret_123');
    expect(serialized).not.toContain('secret-rate-key');
    expect(serialized).not.toContain('secret-provenance-note');
    expect({ rates, prompts, source }).toEqual(snapshot);
  });
});
