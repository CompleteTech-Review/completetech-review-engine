import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiResponseHeaders } from '../src/openapi-response-headers.js';
import { compareOpenApiResponseMedia } from '../src/openapi-response-media-delta.js';
import { compareOpenApiSuccessResponses } from '../src/openapi-response-removals.js';

type ResponseDiagnostic = ReturnType<typeof compareOpenApiSuccessResponses>['diagnostics'][number];
type MediaDiagnostic = ReturnType<typeof compareOpenApiResponseMedia>['diagnostics'][number];
type HeaderDiagnostic = ReturnType<typeof compareOpenApiResponseHeaders>['diagnostics'][number];
type Diagnostic = ResponseDiagnostic | MediaDiagnostic | HeaderDiagnostic;
type Check = 'responses' | 'media' | 'headers';
interface Case {
  id: string;
  classification: 'seeded' | 'corrected' | 'clean' | 'unknown';
  before: unknown;
  after: unknown;
  expected: Record<Check, Diagnostic[]>;
}
interface Corpus {
  version: number;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/success-response-corpus-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'seeded-whole-success-response-loss',
  'seeded-nested-media-and-one-method-header-loss',
  'corrected-restored-contract',
  'clean-additive-contract',
  'unknown-unresolved-response-reference',
];
const comparators = {
  responses: compareOpenApiSuccessResponses,
  media: compareOpenApiResponseMedia,
  headers: compareOpenApiResponseHeaders,
} satisfies Record<
  Check,
  (before: unknown, after: unknown) => { status: string; diagnostics: readonly Diagnostic[] }
>;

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
    actual: actual.length,
    expected: expected.length,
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

describe('APIShield success response corpus v1', () => {
  it('replays every comparator on the same decoded pairs and scores independent labels', () => {
    const corpus = loadCorpus();
    const totals = Object.fromEntries(
      (Object.keys(comparators) as Check[]).map((check) => [
        check,
        { truePositives: 0, extras: 0, misses: 0, actual: 0, expected: 0 },
      ]),
    ) as Record<
      Check,
      { truePositives: number; extras: number; misses: number; actual: number; expected: number }
    >;
    let unknownCases = 0;
    let cleanCases = 0;

    for (const item of corpus.cases) {
      if (item.classification === 'unknown') unknownCases++;
      else cleanCases++;
      for (const check of Object.keys(comparators) as Check[]) {
        const result = comparators[check](item.before, item.after);
        const isUnknown = item.classification === 'unknown';
        expect(result.status, `${item.id}/${check}: status`).toBe(
          isUnknown ? 'inconclusive' : 'complete',
        );
        expect(
          score(result.diagnostics, item.expected[check]),
          `${item.id}/${check}: exact labels`,
        ).toMatchObject({
          extras: 0,
          misses: 0,
        });
        if (!isUnknown) {
          const measured = score(result.diagnostics, item.expected[check]);
          const total = totals[check];
          total.truePositives += measured.truePositives;
          total.extras += measured.extras;
          total.misses += measured.misses;
          total.actual += measured.actual;
          total.expected += measured.expected;
        }
      }
    }

    const scores = Object.fromEntries(
      (Object.keys(totals) as Check[]).map((check) => {
        const total = totals[check];
        return [
          check,
          {
            ...total,
            precision: total.actual ? total.truePositives / total.actual : null,
            recall: total.expected ? total.truePositives / total.expected : null,
          },
        ];
      }),
    );
    console.info('APIShield success-response complete-case scores', {
      scores,
      cleanCases,
      unknownCases,
    });
    for (const measured of Object.values(scores)) {
      expect(measured).toMatchObject({
        truePositives: 1,
        extras: 0,
        misses: 0,
        actual: 1,
        expected: 1,
        precision: 1,
        recall: 1,
      });
    }
    expect(cleanCases).toBe(4);
    expect(unknownCases).toBe(1);
  });

  it('scores exact identities one to one and detects a perturbed label as an extra and a miss', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(
      ({ id }) => id === 'seeded-nested-media-and-one-method-header-loss',
    )!;
    const actual = compareOpenApiResponseMedia(item.before, item.after).diagnostics;
    const changed = [{ ...item.expected.media[0]!, method: 'post' } as Diagnostic];
    expect(score(actual, changed)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      actual: 1,
      expected: 1,
      precision: 0,
      recall: 0,
    });
  });
});
