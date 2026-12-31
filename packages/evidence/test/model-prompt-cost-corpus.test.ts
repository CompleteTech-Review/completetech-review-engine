import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareModelPromptCosts } from '../src/model-prompt-cost-delta.js';
import type { TokenRate } from '../src/token-cost-estimate.js';

const corpus = JSON.parse(
  readFileSync(
    resolve(process.cwd(), '../../fixtures/evaluation/model-prompt-cost-corpus-v1/corpus.json'),
    'utf8',
  ),
) as {
  corpusId: string;
  rates: TokenRate[];
  cases: {
    id: string;
    prompts: {
      promptId: string;
      beforeRevision: string;
      afterRevision: string;
      model: string;
      pricingRevision: string;
      before: { input: string; output: string };
      after: { input: string; output: string };
    }[];
    labels: {
      promptId: string;
      beforeRevision: string;
      afterRevision: string;
      model: string;
      pricingRevision: string;
      currency: string;
      denominator: string;
      added: { inputTokens: string; outputTokens: string; minorNumerator: string };
      reduced: { inputTokens: string; outputTokens: string; minorNumerator: string };
      netIncreaseNumerator: string;
    }[];
    unavailable: {
      promptId: string;
      beforeRevision: string;
      afterRevision: string;
      model: string;
      pricingRevision: string;
    }[];
  }[];
  unsupportedRepeatedIdentity: {
    promptId: string;
    pairs: Omit<
      {
        promptId: string;
        beforeRevision: string;
        afterRevision: string;
        model: string;
        pricingRevision: string;
        before: { input: string; output: string };
        after: { input: string; output: string };
      },
      'promptId'
    >[];
  };
};

const provenance = { repository: 'fictional-corpus', revision: 'fixture-v1' } as const;
const identity = (value: {
  caseId: string;
  promptId: string;
  beforeRevision: string;
  afterRevision: string;
}) => JSON.stringify([value.caseId, value.promptId, value.beforeRevision, value.afterRevision]);

describe('model-prompt-cost-corpus-v1', () => {
  it('independently verifies labeled integer arithmetic and retains each prompt revision pair', () => {
    expect(corpus.corpusId).toBe('model-prompt-cost-corpus-v1');
    const observed: ((typeof corpus.cases)[number]['labels'][number] & { caseId: string })[] = [];
    for (const item of corpus.cases) {
      const result = compareModelPromptCosts(
        { rates: corpus.rates, prompts: item.prompts },
        provenance,
      );
      const comparisons = result.report.comparisons;
      const actualForCase = comparisons.map((comparison) => ({
        promptId: comparison.promptId,
        beforeRevision: comparison.beforeRevision,
        afterRevision: comparison.afterRevision,
        model: comparison.model,
        pricingRevision: comparison.pricingRevision,
        currency: comparison.currency,
        denominator: comparison.denominator,
        added: comparison.added,
        reduced: comparison.reduced,
      }));

      const expectedPricedIds = item.prompts
        .filter((prompt) =>
          corpus.rates.some(
            (rate) => rate.model === prompt.model && rate.revision === prompt.pricingRevision,
          ),
        )
        .map((prompt) =>
          identity({
            caseId: item.id,
            promptId: prompt.promptId,
            beforeRevision: prompt.beforeRevision,
            afterRevision: prompt.afterRevision,
          }),
        )
        .sort();
      expect(
        actualForCase.map((comparison) => identity({ caseId: item.id, ...comparison })).sort(),
      ).toEqual(expectedPricedIds);
      expect(comparisons.every((comparison) => comparison.evidenceLevel === 'model_inferred')).toBe(
        true,
      );

      for (const comparison of comparisons) {
        const prompt = item.prompts.find((candidate) => candidate.promptId === comparison.promptId);
        const rate = corpus.rates.find(
          (candidate) =>
            candidate.model === comparison.model &&
            candidate.revision === comparison.pricingRevision,
        );
        expect(prompt).toBeDefined();
        expect(rate).toBeDefined();
        if (!prompt || !rate) throw new Error('comparison lacks prompt or fictional rate');
        const increaseInput =
          BigInt(prompt.after.input) > BigInt(prompt.before.input)
            ? BigInt(prompt.after.input) - BigInt(prompt.before.input)
            : 0n;
        const increaseOutput =
          BigInt(prompt.after.output) > BigInt(prompt.before.output)
            ? BigInt(prompt.after.output) - BigInt(prompt.before.output)
            : 0n;
        const decreaseInput =
          BigInt(prompt.before.input) > BigInt(prompt.after.input)
            ? BigInt(prompt.before.input) - BigInt(prompt.after.input)
            : 0n;
        const decreaseOutput =
          BigInt(prompt.before.output) > BigInt(prompt.after.output)
            ? BigInt(prompt.before.output) - BigInt(prompt.after.output)
            : 0n;
        expect(comparison.added.minorNumerator).toBe(
          (
            increaseInput * BigInt(rate.inputMinor) +
            increaseOutput * BigInt(rate.outputMinor)
          ).toString(),
        );
        expect(comparison.reduced.minorNumerator).toBe(
          (
            decreaseInput * BigInt(rate.inputMinor) +
            decreaseOutput * BigInt(rate.outputMinor)
          ).toString(),
        );
      }

      for (const label of item.labels) {
        const prompt = item.prompts.find((candidate) => candidate.promptId === label.promptId);
        const rate = corpus.rates.find(
          (candidate) =>
            candidate.model === label.model && candidate.revision === label.pricingRevision,
        );
        expect(prompt).toBeDefined();
        expect(rate).toBeDefined();
        if (!prompt || !rate) throw new Error('corpus label lacks prompt or fictional rate');

        const addedInput =
          BigInt(prompt.after.input) > BigInt(prompt.before.input)
            ? BigInt(prompt.after.input) - BigInt(prompt.before.input)
            : 0n;
        const addedOutput =
          BigInt(prompt.after.output) > BigInt(prompt.before.output)
            ? BigInt(prompt.after.output) - BigInt(prompt.before.output)
            : 0n;
        const reducedInput =
          BigInt(prompt.before.input) > BigInt(prompt.after.input)
            ? BigInt(prompt.before.input) - BigInt(prompt.after.input)
            : 0n;
        const reducedOutput =
          BigInt(prompt.before.output) > BigInt(prompt.after.output)
            ? BigInt(prompt.before.output) - BigInt(prompt.after.output)
            : 0n;
        const addedNumerator =
          addedInput * BigInt(rate.inputMinor) + addedOutput * BigInt(rate.outputMinor);
        const reducedNumerator =
          reducedInput * BigInt(rate.inputMinor) + reducedOutput * BigInt(rate.outputMinor);
        expect(addedNumerator.toString()).toBe(label.added.minorNumerator);
        expect(reducedNumerator.toString()).toBe(label.reduced.minorNumerator);
        expect((addedNumerator - reducedNumerator).toString()).toBe(label.netIncreaseNumerator);
        expect(addedNumerator).toBeGreaterThan(reducedNumerator);
        observed.push({ ...label, caseId: item.id });
      }

      expect(
        result.report.diagnostics.map((diagnostic) => ({
          promptId: diagnostic.promptId,
          beforeRevision: diagnostic.beforeRevision,
          afterRevision: diagnostic.afterRevision,
          model: diagnostic.model,
          pricingRevision: diagnostic.pricingRevision,
        })),
      ).toEqual(item.unavailable);
      expect(
        result.report.diagnostics.every((diagnostic) => diagnostic.code === 'missing-price'),
      ).toBe(true);
    }

    const expected = corpus.cases.flatMap((item) =>
      item.labels.map((label) => ({ ...label, caseId: item.id })),
    );
    const observedIds = observed.map(identity);
    const expectedIds = expected.map(identity);
    expect(new Set(observedIds).size).toBe(observedIds.length);
    expect(observedIds.sort()).toEqual(expectedIds.sort());
    expect(observed).toHaveLength(5);

    const wrong = [...observed, { ...observed[0]!, promptId: 'deliberately-wrong-label' }];
    const expectedSet = new Set(expected.map(identity));
    const wrongSet = new Set(wrong.map(identity));
    const truePositives = [...wrongSet].filter((entry) => expectedSet.has(entry)).length;
    const falsePositives = [...wrongSet].filter((entry) => !expectedSet.has(entry)).length;
    const falseNegatives = [...expectedSet].filter((entry) => !wrongSet.has(entry)).length;
    expect({ truePositives, falsePositives, falseNegatives }).toEqual({
      truePositives: 5,
      falsePositives: 1,
      falseNegatives: 0,
    });
    expect(truePositives / (truePositives + falsePositives)).toBe(5 / 6);
    expect(truePositives / (truePositives + falseNegatives)).toBe(1);
  });

  it('keeps exact offsets unlabelled and rejects a repeated prompt identity across pairs', () => {
    const offset = corpus.cases.find((item) => item.id === 'opposite-changes-exactly-offset');
    expect(offset).toBeDefined();
    if (!offset) throw new Error('missing offset case');
    const offsetResult = compareModelPromptCosts(
      { rates: corpus.rates, prompts: offset.prompts },
      provenance,
    );
    expect(offsetResult.report.comparisons[0]?.direction).toBe('mixed');
    expect(offsetResult.report.comparisons[0]?.added.minorNumerator).toBe('80');
    expect(offsetResult.report.comparisons[0]?.reduced.minorNumerator).toBe('80');

    const repeated = corpus.unsupportedRepeatedIdentity;
    expect(() =>
      compareModelPromptCosts(
        {
          rates: corpus.rates,
          prompts: repeated.pairs.map((pair) => ({ promptId: repeated.promptId, ...pair })),
        },
        provenance,
      ),
    ).toThrow('invalid normalized input');
  });
});
