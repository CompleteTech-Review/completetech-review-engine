import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkI18nextContextCoverage,
  type I18nextContextCoverageInput,
  type I18nextContextDiagnostic,
} from '../src/i18next-context-coverage.js';

interface Observation {
  readonly code: I18nextContextDiagnostic['code'];
  readonly namespace: string;
  readonly resourceKey: string;
}

interface CorpusCase {
  readonly id: string;
  readonly input: I18nextContextCoverageInput;
  readonly expected: readonly Observation[];
}

interface Corpus {
  readonly version: number;
  readonly cases: readonly CorpusCase[];
}

function observationKey(observation: Observation): string {
  return JSON.stringify([observation.code, observation.namespace, observation.resourceKey]);
}

function score(actual: readonly Observation[], expected: readonly Observation[]) {
  const remaining = new Map<string, number>();
  for (const label of expected) {
    const key = observationKey(label);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }

  let truePositives = 0;
  let falsePositives = 0;
  for (const observation of actual) {
    const key = observationKey(observation);
    const count = remaining.get(key) ?? 0;
    if (count > 0) {
      truePositives++;
      remaining.set(key, count - 1);
    } else {
      falsePositives++;
    }
  }
  const misses = [...remaining.values()].reduce((sum, count) => sum + count, 0);
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives === 0
        ? null
        : truePositives / (truePositives + falsePositives),
    recall: truePositives + misses === 0 ? null : truePositives / (truePositives + misses),
  };
}

function resultObservations(diagnostics: readonly I18nextContextDiagnostic[]): Observation[] {
  return diagnostics.map((diagnostic) => {
    if (!diagnostic.namespace) throw new Error(`diagnostic has no namespace: ${diagnostic.code}`);
    return {
      code: diagnostic.code,
      namespace: diagnostic.namespace,
      resourceKey: diagnostic.resourceKey,
    };
  });
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/i18next-context-corpus-v1/corpus.json', import.meta.url),
);

async function loadCorpus(): Promise<Corpus> {
  return JSON.parse(await readFile(corpusPath, 'utf8')) as Corpus;
}

describe('i18next context coverage corpus v1', () => {
  it('replays exact labeled observations and scores misses and extras', async () => {
    const corpus = await loadCorpus();
    expect(corpus.version).toBe(1);
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'missing-context-with-base-and-other-namespace-lookalike',
      'corrected-context-entry',
      'opaque-caller-resolved-dotted-key-present',
      'ambiguous-resource-key-mapping',
      'incomplete-namespace-is-unknown',
      'complete-namespace-missing-context-is-not-unknown',
    ]);

    const observations: Observation[] = [];
    const labels: Observation[] = [];
    for (const testCase of corpus.cases) {
      const result = checkI18nextContextCoverage(testCase.input);
      const actual = resultObservations(result.diagnostics);
      const inconclusive = testCase.expected.some(
        ({ code }) => code === 'unknown-context-variant' || code === 'ambiguous-key-mapping',
      );
      expect(result.status, testCase.id).toBe(inconclusive ? 'inconclusive' : 'checked');
      expect(score(actual, testCase.expected), testCase.id).toEqual({
        truePositives: testCase.expected.length,
        falsePositives: 0,
        misses: 0,
        precision: testCase.expected.length ? 1 : null,
        recall: testCase.expected.length ? 1 : null,
      });
      observations.push(...actual);
      labels.push(...testCase.expected);
    }

    expect(
      corpus.cases.find(({ id }) => id === 'incomplete-namespace-is-unknown')?.input,
    ).toBeDefined();
    expect(
      corpus.cases.find(({ id }) => id === 'complete-namespace-missing-context-is-not-unknown')
        ?.input,
    ).toBeDefined();
    expect(score(observations, labels)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const intentionallyWrong = labels.map((label, index) =>
      index === 0 ? { ...label, resourceKey: 'wrong_key' } : label,
    );
    expect(score(observations, intentionallyWrong)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 1,
      precision: 0.75,
      recall: 0.75,
    });
  });
});
