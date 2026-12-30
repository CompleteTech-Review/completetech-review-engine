import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  estimateTokenCosts,
  type TokenCostProvenance,
  type TokenProjection,
  type TokenRate,
} from '../src/token-cost-estimate.js';

interface CostSide {
  inputTokens: string;
  outputTokens: string;
  minorNumerator: string;
}

interface ExpectedEstimate {
  model: string;
  revision: string;
  currency: string;
  denominator: string;
  added: CostSide;
  reduced: CostSide;
}

interface ExpectedDiagnostic {
  code: 'missing-price';
  model: string;
  revision: string;
}

interface CorpusCase {
  id: string;
  provenance: TokenCostProvenance;
  input: {
    rates: TokenRate[];
    projections: TokenProjection[];
  };
  expected: {
    estimates: ExpectedEstimate[];
    diagnostics: ExpectedDiagnostic[];
  };
}

interface Corpus {
  version: number;
  cases: CorpusCase[];
}

interface Score {
  truePositives: number;
  extras: number;
  misses: number;
  precision: number | null;
  recall: number | null;
}

const REQUIRED_CASE_IDS = [
  'mixed-growth-and-reduction',
  'corrected-projection',
  'revision-switch-unpriced',
  'unchanged-usage-unpriced',
  'multi-currency-and-missing',
  'zero-priced-vs-missing',
  'large-exact-integer',
] as const;

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/cost-wise-baseline-v1/corpus.json', import.meta.url),
);

function loadCorpus(): Corpus {
  return JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
}

function validateCaseSet(cases: readonly CorpusCase[]): void {
  expect(cases.length).toBeGreaterThan(0);
  const ids = cases.map((item) => item.id);
  expect(new Set(ids).size, 'duplicate case IDs').toBe(ids.length);
  expect([...ids].sort(), 'required case IDs').toEqual([...REQUIRED_CASE_IDS].sort());
}

function estimateKey(caseId: string, item: ExpectedEstimate): string {
  return JSON.stringify([
    caseId,
    item.model,
    item.revision,
    item.currency,
    item.denominator,
    item.added.inputTokens,
    item.added.outputTokens,
    item.added.minorNumerator,
    item.reduced.inputTokens,
    item.reduced.outputTokens,
    item.reduced.minorNumerator,
  ]);
}

function diagnosticKey(caseId: string, item: ExpectedDiagnostic): string {
  return JSON.stringify([caseId, item.code, item.model, item.revision]);
}

// Match labels one to one as multisets so duplicates count separately.
function score(expected: readonly string[], actual: readonly string[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('CostWise baseline corpus v1', () => {
  it('runs estimateTokenCosts across every labeled case and reports one-to-one scores', () => {
    const corpus = loadCorpus();
    expect(corpus.version).toBe(1);
    validateCaseSet(corpus.cases);

    const expectedEstimates: string[] = [];
    const actualEstimates: string[] = [];
    const expectedIncreases: string[] = [];
    const actualIncreases: string[] = [];
    const expectedMissing: string[] = [];
    const actualMissing: string[] = [];

    for (const item of corpus.cases) {
      const result = estimateTokenCosts(item.input, item.provenance);
      expect(result.provenance, item.id).toEqual(item.provenance);

      const caseExpectedEstimates = item.expected.estimates.map((e) => estimateKey(item.id, e));
      const caseActualEstimates = result.report.estimates.map((e) => estimateKey(item.id, e));
      expect(score(caseExpectedEstimates, caseActualEstimates), `${item.id} estimates`).toEqual({
        truePositives: caseExpectedEstimates.length,
        extras: 0,
        misses: 0,
        precision: caseActualEstimates.length ? 1 : null,
        recall: caseExpectedEstimates.length ? 1 : null,
      });

      const caseExpectedMissing = item.expected.diagnostics.map((d) => diagnosticKey(item.id, d));
      const caseActualMissing = result.report.diagnostics.map((d) => diagnosticKey(item.id, d));
      expect(score(caseExpectedMissing, caseActualMissing), `${item.id} missing-price`).toEqual({
        truePositives: caseExpectedMissing.length,
        extras: 0,
        misses: 0,
        precision: caseActualMissing.length ? 1 : null,
        recall: caseExpectedMissing.length ? 1 : null,
      });

      expectedEstimates.push(...caseExpectedEstimates);
      actualEstimates.push(...caseActualEstimates);
      expectedIncreases.push(
        ...item.expected.estimates
          .filter((e) => BigInt(e.added.minorNumerator) > 0n)
          .map((e) => estimateKey(item.id, e)),
      );
      actualIncreases.push(
        ...result.report.estimates
          .filter((e) => BigInt(e.added.minorNumerator) > 0n)
          .map((e) => estimateKey(item.id, e)),
      );
      expectedMissing.push(...caseExpectedMissing);
      actualMissing.push(...caseActualMissing);
    }

    const estimateScore = score(expectedEstimates, actualEstimates);
    const increaseScore = score(expectedIncreases, actualIncreases);
    const missingScore = score(expectedMissing, actualMissing);
    console.info('cost-wise baseline scores', {
      estimates: estimateScore,
      costIncreases: increaseScore,
      missingPrices: missingScore,
    });

    expect(estimateScore).toEqual({
      truePositives: 6,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(increaseScore).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(missingScore).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects a missing case from the corpus', () => {
    const corpus = loadCorpus();
    const withoutOne = corpus.cases.filter((item) => item.id !== 'revision-switch-unpriced');
    expect(() => validateCaseSet(withoutOne)).toThrow();
    expect(() => validateCaseSet([])).toThrow();
  });

  it('fails scoring when an estimate or missing-price label changes', () => {
    const corpus = loadCorpus();
    const mixed = corpus.cases.find((item) => item.id === 'mixed-growth-and-reduction')!;
    const actualMixed = estimateTokenCosts(mixed.input, mixed.provenance).report.estimates.map(
      (e) => estimateKey(mixed.id, e),
    );
    const expectedBase = mixed.expected.estimates[0]!;

    const variants: ExpectedEstimate[] = [
      { ...expectedBase, currency: 'EUR' },
      { ...expectedBase, denominator: '2000' },
      { ...expectedBase, added: { ...expectedBase.added, minorNumerator: '451' } },
      { ...expectedBase, reduced: { ...expectedBase.reduced, minorNumerator: '769' } },
      { ...expectedBase, revision: 'rev-2' },
      { ...expectedBase, model: 'synth-other' },
    ];
    for (const variant of variants) {
      expect(score([estimateKey(mixed.id, variant)], actualMixed)).toEqual({
        truePositives: 0,
        extras: 1,
        misses: 1,
        precision: 0,
        recall: 0,
      });
    }

    const revSwitch = corpus.cases.find((item) => item.id === 'revision-switch-unpriced')!;
    const actualDiag = estimateTokenCosts(
      revSwitch.input,
      revSwitch.provenance,
    ).report.diagnostics.map((d) => diagnosticKey(revSwitch.id, d));
    const wrongDiag: ExpectedDiagnostic = {
      code: 'missing-price',
      model: 'synth-beta',
      revision: 'rev-1',
    };
    expect(score([diagnosticKey(revSwitch.id, wrongDiag)], actualDiag)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });

    // Duplicate actual output must be counted as an extra when only one label exists.
    expect(score([estimateKey(mixed.id, expectedBase)], [...actualMixed, ...actualMixed])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });

  it('keeps unresolved prices distinct from an explicit zero rate', () => {
    const corpus = loadCorpus();
    const zeroCase = corpus.cases.find((item) => item.id === 'zero-priced-vs-missing')!;
    const result = estimateTokenCosts(zeroCase.input, zeroCase.provenance);
    expect(result.report.estimates).toHaveLength(1);
    expect(result.report.estimates[0]?.model).toBe('synth-free');
    expect(result.report.estimates[0]?.added.minorNumerator).toBe('0');
    expect(result.report.diagnostics).toEqual([
      { code: 'missing-price', model: 'synth-unpriced', revision: 'rev-1' },
    ]);
  });
});
