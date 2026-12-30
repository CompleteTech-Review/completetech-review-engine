import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiSuccessResponses } from '../src/openapi-response-removals.js';

type Diagnostic = { code: string; [key: string]: unknown };
type Case = {
  id: string;
  kind: 'complete' | 'inconclusive';
  comparison: { before: unknown; after: unknown };
  expected: Diagnostic[];
};
type Corpus = { version: number; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/success-response-loss-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'seeded-post-loses-202-openapi-30',
  'corrected-post-restores-202-openapi-30',
  'seeded-post-loses-202-openapi-31',
  'additive-openapi-31-head-is-clean',
  'removed-operation-does-not-double-count-202',
  'default-response-is-inconclusive',
  'range-response-is-inconclusive',
  'unresolved-response-reference-is-inconclusive',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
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

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function evaluate(item: Case) {
  return compareOpenApiSuccessResponses(item.comparison.before, item.comparison.after);
}

describe('APIShield success response loss corpus v1', () => {
  it('matches independently authored exact labels and reports complete-case precision and recall', () => {
    const corpus = loadCorpus();
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    let inconclusiveCases = 0;

    for (const item of corpus.cases) {
      const result = evaluate(item);
      expect(result.status, `${item.id}: status`).toBe(item.kind);
      const measured = score(result.diagnostics, item.expected);
      expect(measured.extras, `${item.id}: extra labels`).toBe(0);
      expect(measured.misses, `${item.id}: missed labels`).toBe(0);
      if (item.kind === 'inconclusive') {
        inconclusiveCases++;
        expect(result.diagnostics).toEqual([{ code: 'inconclusive' }]);
      } else {
        truePositives += measured.truePositives;
        extras += measured.extras;
        misses += measured.misses;
      }
    }

    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    console.info('APIShield success response loss complete-comparison scores', {
      truePositives,
      extras,
      misses,
      precision,
      recall,
      inconclusiveCases,
    });
    expect({ truePositives, extras, misses, precision, recall, inconclusiveCases }).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
      inconclusiveCases: 3,
    });
  });

  it('scores a wrong label as one extra and one miss, and a duplicate as an extra', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(({ id }) => id === 'seeded-post-loses-202-openapi-30')!;
    const actual = evaluate(seeded).diagnostics;
    expect(score(actual, [{ ...seeded.expected[0]!, method: 'get' }])).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(score([...actual, ...actual], seeded.expected)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });

  it('does not let ambiguous cases earn clean-comparison credit', () => {
    const corpus = loadCorpus();
    for (const item of corpus.cases.filter(({ kind }) => kind === 'inconclusive')) {
      const result = evaluate(item);
      expect(result.status, item.id).toBe('inconclusive');
      expect(result.diagnostics).toEqual([{ code: 'inconclusive' }]);
      expect(score(result.diagnostics, [])).toEqual({
        truePositives: 0,
        extras: 1,
        misses: 0,
        precision: 0,
        recall: null,
      });
    }
  });
});
