import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiResponseHeaderCaseFold } from '../src/openapi-response-header-case-fold.js';

type Diagnostic = ReturnType<typeof compareOpenApiResponseHeaderCaseFold>['diagnostics'][number];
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
    '../../../fixtures/evaluation/response-header-spelling-pairs-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'third-spelling-adds-two-pairs-across-retained-context',
  'repaired-pair',
  'unresolved-header-reference',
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

function reverseKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .reverse()
        .map(([key, item]) => [key, reverseKeys(item)]),
    );
  }
  return value;
}

describe('APIShield response header spelling pairs corpus v1', () => {
  it('matches independently labeled new pairs one to one and scores complete cases', () => {
    const corpus = loadCorpus();
    let total = { truePositives: 0, extras: 0, misses: 0 };
    let indeterminateCases = 0;

    for (const item of corpus.cases) {
      const result = compareOpenApiResponseHeaderCaseFold(item.before, item.after);
      const expectedStatus = item.expected.some(({ code }) => code === 'inconclusive')
        ? 'inconclusive'
        : 'complete';
      expect(result.status, `${item.id}: comparison status`).toBe(expectedStatus);
      const measured = score(result.diagnostics, item.expected);
      expect(measured.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(measured.misses, `${item.id}: missing diagnostics`).toBe(0);
      if (expectedStatus === 'inconclusive') {
        indeterminateCases++;
      } else {
        total = {
          truePositives: total.truePositives + measured.truePositives,
          extras: total.extras + measured.extras,
          misses: total.misses + measured.misses,
        };
      }
    }

    const precision = total.truePositives / (total.truePositives + total.extras);
    const recall = total.truePositives / (total.truePositives + total.misses);
    console.info('APIShield complete-comparison response header spelling scores', {
      ...total,
      precision,
      recall,
      indeterminateCases,
    });
    expect(total).toEqual({ truePositives: 2, extras: 0, misses: 0 });
    expect(indeterminateCases).toBe(1);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('keeps pair attribution stable when document key order is reversed', () => {
    const seeded = loadCorpus().cases.find(
      ({ id }) => id === 'third-spelling-adds-two-pairs-across-retained-context',
    )!;
    expect(
      compareOpenApiResponseHeaderCaseFold(reverseKeys(seeded.before), reverseKeys(seeded.after)),
    ).toEqual(compareOpenApiResponseHeaderCaseFold(seeded.before, seeded.after));
  });

  it('counts predicting the persisted pair as both a false positive and a miss', () => {
    const seeded = loadCorpus().cases.find(
      ({ id }) => id === 'third-spelling-adds-two-pairs-across-retained-context',
    )!;
    const actual = compareOpenApiResponseHeaderCaseFold(seeded.before, seeded.after).diagnostics;
    const wrongLabels = [
      seeded.expected[0]!,
      {
        code: 'new-response-header-case-collision',
        path: '/orders',
        method: 'post',
        status: '201',
        normalizedHeader: 'x-token',
        spellings: ['X-Token', 'x-token'],
        evidenceLevel: 'static_tool',
      } as Diagnostic,
    ];
    expect(score(actual, wrongLabels)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
