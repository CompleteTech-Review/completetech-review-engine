import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { findI18nextKeySeparatorCollisions } from '../src/i18next-key-separator-collisions.js';

type Label = {
  code: string;
  locale: string;
  namespace: string;
  requiredKey: string;
  sourcePaths: string[][];
};
type Input = Parameters<typeof findI18nextKeySeparatorCollisions>[0];
type CorpusCase = { id: string; description: string; input: Input; labels: Label[] };
type Corpus = {
  version: number;
  corpusId: string;
  cases: CorpusCase[];
  invalidInputs: { id: string; input: Input }[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/translation-key-separators-v1/corpus.json',
    import.meta.url,
  ),
);

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function scoreOneToOne(actual: readonly unknown[], expected: readonly unknown[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(item));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + falseNegatives),
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.corpusId).toBe('translation-key-separators-v1');
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  expect(corpus.cases.map(({ id }) => id)).toEqual([
    'default-separator-scoped-collisions-and-clean-lookups',
    'disabled-separator-does-not-invent-nested-keys',
    'custom-separator-and-repeated-required-lookup',
    'incomplete-inventory-visible-collision-and-singleton',
    'single-representation-clean-controls',
  ]);
  expect(corpus.invalidInputs.map(({ id }) => id)).toEqual(['array-in-resource-tree']);
  return corpus;
}

describe('i18next key separator evaluation corpus v1', () => {
  it('runs the implementation, matches exact labels one to one, and scores clean cases', () => {
    const corpus = loadCorpus();
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    let cleanCaseFalsePositives = 0;

    for (const example of corpus.cases) {
      const result = findI18nextKeySeparatorCollisions(example.input);
      const measured = scoreOneToOne(result.diagnostics, example.labels);
      expect(measured.falsePositives, `${example.id}: extra labels`).toBe(0);
      expect(measured.falseNegatives, `${example.id}: missed labels`).toBe(0);
      truePositives += measured.truePositives;
      falsePositives += measured.falsePositives;
      falseNegatives += measured.falseNegatives;
      if (example.labels.length === 0) cleanCaseFalsePositives += result.diagnostics.length;

      const reordered = findI18nextKeySeparatorCollisions({
        ...example.input,
        resources: [...example.input.resources].reverse(),
      });
      expect(reordered.diagnostics, `${example.id}: resource order`).toEqual(result.diagnostics);
    }

    const precision = truePositives / (truePositives + falsePositives);
    const recall = truePositives / (truePositives + falseNegatives);
    expect({ truePositives, falsePositives, falseNegatives, cleanCaseFalsePositives }).toEqual({
      truePositives: 5,
      falsePositives: 0,
      falseNegatives: 0,
      cleanCaseFalsePositives: 0,
    });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('rejects malformed arrays and preserves the exact decoded paths per affected lookup', () => {
    const corpus = loadCorpus();
    for (const example of corpus.invalidInputs) {
      expect(() => findI18nextKeySeparatorCollisions(example.input), example.id).toThrow();
    }

    const scoped = corpus.cases[0]!;
    expect(findI18nextKeySeparatorCollisions(scoped.input).diagnostics).toEqual(scoped.labels);
    expect(
      scoped.labels.map(({ locale, namespace, requiredKey }) => [locale, namespace, requiredKey]),
    ).toEqual([
      ['en', 'common', 'menu.title'],
      ['en', 'settings', 'menu.title'],
      ['fr', 'common', 'menu.title'],
    ]);
  });
});
