import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { measureBrowserSupportUsageWeight } from '../src/browser-support-usage-weight.js';

type WitnessLabel = {
  browser: string;
  version: string;
  weight: number;
  unsupportedFeatures: string[];
  uncertainFeatures: string[];
};
type Bucket = 'newlyAffected' | 'recovered' | 'unresolved';
type Case = {
  id: string;
  input: Parameters<typeof measureBrowserSupportUsageWeight>[0];
  expected: Record<Bucket, WitnessLabel[]> & {
    weights: {
      denominator: number;
      newlyAffectedWeight: number;
      recoveredWeight: number;
      unresolvedWeight: number;
    };
  };
};
type Corpus = { schemaVersion: number; corpusId: string; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/browser-weighted-impact-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = ['single-heavy-target-loss', 'several-light-targets-same-weight'];

function targetId(target: { browser: string; version: string }): string {
  return JSON.stringify([target.browser, target.version]);
}

function score(
  actual: readonly { browser: string; version: string }[],
  expected: readonly WitnessLabel[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const target of actual) {
    const index = remaining.findIndex((label) => targetId(label) === targetId(target));
    if (index !== -1) {
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('browser-weighted-impact-v1');
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('browser weighted impact corpus v1', () => {
  it('replays hand-labeled target witnesses and audience totals', () => {
    const corpus = loadCorpus();
    const totals = { truePositives: 0, extras: 0, misses: 0 };
    let indeterminateTargets = 0;
    let firstCaseAffectedWeight: number | undefined;
    let firstCaseTargets: string[] | undefined;

    for (const item of corpus.cases) {
      const result = measureBrowserSupportUsageWeight(item.input);
      expect(result.provenance).toEqual({
        validatorVersion: '1.0.0',
        tableRevision: 'synthetic-support-v1',
        evidenceLevel: 'static_tool',
      });
      expect(result.denominator, item.id).toBe(item.expected.weights.denominator);
      expect(result.newlyAffectedWeight, item.id).toBe(item.expected.weights.newlyAffectedWeight);
      expect(result.recoveredWeight, item.id).toBe(item.expected.weights.recoveredWeight);
      expect(result.unresolvedWeight, item.id).toBe(item.expected.weights.unresolvedWeight);

      for (const bucket of ['newlyAffected', 'recovered', 'unresolved'] as const) {
        const actual = result[bucket].map(
          ({ browser, version, weight, unsupportedFeatures, uncertainFeatures }) => ({
            browser,
            version,
            weight,
            unsupportedFeatures,
            uncertainFeatures,
          }),
        );
        expect(actual, `${item.id}/${bucket}`).toEqual(item.expected[bucket]);
      }

      const measured = score(result.newlyAffected, item.expected.newlyAffected);
      totals.truePositives += measured.truePositives;
      totals.extras += measured.extras;
      totals.misses += measured.misses;
      indeterminateTargets += result.unresolved.length;
      if (item.id === requiredCaseIds[0]) {
        firstCaseAffectedWeight = result.newlyAffectedWeight;
        firstCaseTargets = result.newlyAffected.map(targetId);
      } else {
        expect(result.newlyAffectedWeight).toBe(firstCaseAffectedWeight);
        expect(result.newlyAffected.map(targetId)).not.toEqual(firstCaseTargets);
      }
    }

    const precision = totals.truePositives / (totals.truePositives + totals.extras);
    const recall = totals.truePositives / (totals.truePositives + totals.misses);
    expect(totals).toEqual({ truePositives: 5, extras: 0, misses: 0 });
    expect({ precision, recall, indeterminateTargets }).toEqual({
      precision: 1,
      recall: 1,
      indeterminateTargets: 2,
    });
  });

  it('is invariant to observation order and counts a multi-feature loss once per target', () => {
    const item = loadCorpus().cases[0]!;
    const result = measureBrowserSupportUsageWeight(item.input);
    const reordered = measureBrowserSupportUsageWeight({
      ...item.input,
      requiredFeatures: [...item.input.requiredFeatures].reverse(),
      targets: [...item.input.targets].reverse(),
      before: [...item.input.before].reverse(),
      after: [...item.input.after].reverse(),
    });

    expect(reordered).toEqual(result);
    expect(result.newlyAffected).toHaveLength(1);
    expect(result.newlyAffected[0]).toMatchObject({
      browser: 'northstar',
      version: '1',
      weight: 50,
      unsupportedFeatures: ['css.grid', 'css.subgrid'],
    });
    expect(result.newlyAffectedWeight).toBe(50);
  });
});
