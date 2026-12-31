import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  diffRetryTaxonomy,
  RETRY_TAXONOMY_DELTA_VERSION,
  type RetryTaxonomyDeltaDiagnostic,
} from '../src/retry-taxonomy-delta.js';

type DiffInput = Parameters<typeof diffRetryTaxonomy>[0];
type CorpusCase =
  | {
      id: string;
      category: 'scored';
      input: DiffInput;
      expected: RetryTaxonomyDeltaDiagnostic[];
    }
  | {
      id: string;
      category: 'inconclusive';
      input: DiffInput;
      expected: RetryTaxonomyDeltaDiagnostic[];
    }
  | {
      id: string;
      category: 'rejected';
      input: DiffInput;
      expectedError: string;
    };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/terminal-retry-corpus-v1/corpus.json', import.meta.url),
);

const expectedIds = [
  'newly-listed-terminal-error',
  'reclassified-shared-error',
  'new-policy-terminal-retry',
  'unchanged-preexisting-violation',
  'repaired-revision',
  'conflicting-classification-inconclusive',
  'inconsistent-revision-binding-rejected',
];

const attributionKey = (item: RetryTaxonomyDeltaDiagnostic) =>
  JSON.stringify({
    code: item.code,
    policyId: item.policyId,
    error: item.error,
    sources: item.sources.map(({ repository, revision, path, line }) => ({
      repository,
      revision,
      path,
      line,
    })),
    evidenceLevel: item.evidenceLevel,
  });

function score(
  expected: readonly RetryTaxonomyDeltaDiagnostic[],
  actual: readonly RetryTaxonomyDeltaDiagnostic[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => attributionKey(label) === attributionKey(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus() {
  return JSON.parse(readFileSync(corpusPath, 'utf8')) as {
    version: number;
    cases: CorpusCase[];
  };
}

function reversePolicies(input: DiffInput): DiffInput {
  return {
    before: {
      ...input.before,
      policies: [...input.before.policies].reverse(),
    },
    after: {
      ...input.after,
      policies: [...input.after.policies].reverse(),
    },
  };
}

describe('ResilienceGuard terminal retry corpus v1', () => {
  it('scores complete revision pairs one to one and separates inconclusive and rejected cases', () => {
    const corpus = loadCorpus();
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const scoredExpected: RetryTaxonomyDeltaDiagnostic[] = [];
    const scoredActual: RetryTaxonomyDeltaDiagnostic[] = [];
    const inconclusiveExpected: RetryTaxonomyDeltaDiagnostic[] = [];
    const inconclusiveActual: RetryTaxonomyDeltaDiagnostic[] = [];
    let rejectedCases = 0;

    for (const item of corpus.cases) {
      const snapshot = structuredClone(item.input);

      if (item.category === 'rejected') {
        expect(() => diffRetryTaxonomy(item.input), item.id).toThrow(item.expectedError);
        expect(item.input).toEqual(snapshot);
        rejectedCases++;
        continue;
      }

      const result = diffRetryTaxonomy(item.input);
      expect(item.input).toEqual(snapshot);
      expect(result.validatorVersion, `${item.id}: validator version`).toBe(
        RETRY_TAXONOMY_DELTA_VERSION,
      );

      for (const diagnostic of result.diagnostics) {
        for (const source of diagnostic.sources) {
          expect(source.repository, `${item.id}: source repository`).toBe(
            item.input.after.repository,
          );
          expect(source.revision, `${item.id}: source revision`).toBe(item.input.after.revision);
        }
      }

      const caseScore = score(item.expected, result.diagnostics);
      expect(caseScore.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing diagnostics`).toBe(0);

      if (item.category === 'inconclusive') {
        inconclusiveExpected.push(...item.expected);
        inconclusiveActual.push(...result.diagnostics);
      } else {
        scoredExpected.push(...item.expected);
        scoredActual.push(...result.diagnostics);
      }
    }

    expect(score(scoredExpected, scoredActual)).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(inconclusiveExpected, inconclusiveActual)).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(rejectedCases).toBe(1);

    const sample = scoredExpected[0]!;
    const changedLabel: RetryTaxonomyDeltaDiagnostic = {
      ...sample,
      sources: sample.sources.map((source, index) =>
        index === 0 ? { ...source, line: source.line + 1 } : source,
      ),
    };
    expect(score([changedLabel], [sample])).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('keeps scores stable when policy lists are reordered', () => {
    const corpus = loadCorpus();
    const scoredCases = corpus.cases.filter(
      (item): item is Extract<CorpusCase, { category: 'scored' }> => item.category === 'scored',
    );

    const baselineExpected: RetryTaxonomyDeltaDiagnostic[] = [];
    const baselineActual: RetryTaxonomyDeltaDiagnostic[] = [];
    const reorderedActual: RetryTaxonomyDeltaDiagnostic[] = [];

    for (const item of scoredCases) {
      const baseline = diffRetryTaxonomy(item.input);
      const reordered = diffRetryTaxonomy(reversePolicies(item.input));

      expect(reordered.diagnostics, `${item.id}: reordered diagnostics`).toEqual(
        baseline.diagnostics,
      );
      expect(score(item.expected, reordered.diagnostics), `${item.id}: reordered score`).toEqual(
        score(item.expected, baseline.diagnostics),
      );

      baselineExpected.push(...item.expected);
      baselineActual.push(...baseline.diagnostics);
      reorderedActual.push(...reordered.diagnostics);
    }

    expect(score(baselineExpected, reorderedActual)).toEqual(
      score(baselineExpected, baselineActual),
    );
    expect(score(baselineExpected, reorderedActual)).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });
});
