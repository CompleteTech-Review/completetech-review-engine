import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareRetryBackoffReductions,
  type RetryBackoffReductionDiagnostic,
} from '../src/retry-backoff-reductions.js';

interface Case {
  id: string;
  description: string;
  before: unknown;
  after: unknown;
  expected: RetryBackoffReductionDiagnostic[];
}
interface Corpus {
  version: number;
  corpusId: string;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/backoff-reduction-corpus-v1/corpus.json', import.meta.url),
);

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

function score(
  actual: readonly RetryBackoffReductionDiagnostic[],
  expected: readonly RetryBackoffReductionDiagnostic[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.corpusId).toBe('backoff-reduction-corpus-v1');
  expect(corpus.cases.map(({ id }) => id)).toEqual([
    'initial-delay-shrinks',
    'maximum-delay-shrinks',
    'both-delays-shrink',
    'corrected-policy',
    'unchanged-effective-waits',
    'similar-names-distinct-scopes',
    'ambiguous-duplicate-identity',
  ]);
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function observe(item: Case) {
  return compareRetryBackoffReductions({
    before: item.before as Parameters<typeof compareRetryBackoffReductions>[0]['before'],
    after: item.after as Parameters<typeof compareRetryBackoffReductions>[0]['after'],
  }).diagnostics;
}

describe('retry backoff reduction corpus v1', () => {
  it('matches each independently labeled synthetic observation one to one', () => {
    const corpus = loadCorpus();
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    let unavailableCases = 0;

    for (const item of corpus.cases) {
      const actual = observe(item);
      const unavailable = item.expected.some(({ code }) => code === 'inconclusive');
      expect(
        actual.some(({ code }) => code === 'inconclusive'),
        item.id,
      ).toBe(unavailable);
      expect(actual, item.id).toEqual(item.expected);
      if (unavailable) {
        unavailableCases++;
        continue;
      }
      const measured = score(actual, item.expected);
      truePositives += measured.truePositives;
      extras += measured.extras;
      misses += measured.misses;
    }

    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    console.info('Backoff reduction complete-comparison scores', {
      truePositives,
      extras,
      misses,
      precision,
      recall,
      unavailableCases,
    });
    expect({ truePositives, extras, misses, precision, recall, unavailableCases }).toEqual({
      truePositives: 6,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
      unavailableCases: 1,
    });
  });

  it('makes an altered diagnostic label fail exact one-to-one matching', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(({ id }) => id === 'initial-delay-shrinks')!;
    const actual = observe(item);
    const altered = [{ ...item.expected[0]!, identity: 'other:operation' }];
    expect(score(actual, altered)).toEqual({ truePositives: 0, extras: 1, misses: 1 });
  });

  it('excludes inconclusive comparisons from precision and recall', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'ambiguous-duplicate-identity')!;
    const actual = observe(item);
    expect(actual).toEqual(item.expected);
    expect(actual).toHaveLength(1);
    expect(actual[0]?.code).toBe('inconclusive');
    expect(item.expected.some(({ code }) => code !== 'inconclusive')).toBe(false);
  });
});
