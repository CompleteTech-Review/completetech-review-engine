import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiResponseNumberBounds } from '../src/openapi-response-number-bounds.js';

type Diagnostic = { code: string; [key: string]: unknown };
interface Case {
  id: string;
  before: unknown;
  after: unknown;
  expected: Diagnostic[];
}
interface Corpus {
  version: number;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/response-number-range-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'seeded-widened-and-removed-bounds',
  'seeded-exclusive-to-inclusive-endpoint',
  'tightened-control',
  'corrected-seeded-revision',
  'unresolved-retained-response-schema',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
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
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('OpenAPI response number range corpus v1', () => {
  it('replays every independently labeled case with exact diagnostic identity', () => {
    const corpus = loadCorpus();
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    let unavailable = 0;

    for (const item of corpus.cases) {
      const result = compareOpenApiResponseNumberBounds(item.before, item.after);
      const expectedStatus = item.expected.some(({ code }) => code === 'inconclusive')
        ? 'inconclusive'
        : 'complete';
      expect(result.status, `${item.id}: comparison status`).toBe(expectedStatus);
      const measured = score(result.diagnostics, item.expected);
      expect(measured.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(measured.misses, `${item.id}: missing diagnostics`).toBe(0);
      if (expectedStatus === 'inconclusive') unavailable++;
      else {
        truePositives += measured.truePositives;
        extras += measured.extras;
        misses += measured.misses;
      }
    }

    console.info('OpenAPI response number bounds complete-comparison scores', {
      truePositives,
      extras,
      misses,
      precision: truePositives / (truePositives + extras),
      recall: truePositives / (truePositives + misses),
      unavailableCases: unavailable,
    });
    expect({ truePositives, extras, misses, unavailable }).toEqual({
      truePositives: 5,
      extras: 0,
      misses: 0,
      unavailable: 1,
    });
  });

  it('matches method, path, status, property, side and endpoint one to one', () => {
    const seeded = loadCorpus().cases.find(({ id }) => id === 'seeded-widened-and-removed-bounds')!;
    const actual = compareOpenApiResponseNumberBounds(seeded.before, seeded.after).diagnostics;
    expect(actual).toEqual(seeded.expected);

    const changed = seeded.expected.map((label, index) =>
      index === 0 ? { ...label, status: '201' } : label,
    );
    expect(score(actual, changed)).toEqual({ truePositives: 2, extras: 1, misses: 1 });
  });
});
