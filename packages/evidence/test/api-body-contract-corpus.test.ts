import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiRequestMediaLoss } from '../src/openapi-request-media-loss.js';
import { compareOpenApiRequestProperties } from '../src/openapi-request-properties.js';
import { compareOpenApiResponseMedia } from '../src/openapi-response-media-delta.js';

type Diagnostic = { code: string; [key: string]: unknown };
type Comparator = 'requestMedia' | 'requestProperties' | 'responseMedia';
type Comparison = { status: 'complete' | 'inconclusive'; diagnostics: readonly Diagnostic[] };
interface Case {
  id: string;
  head: 'seeded' | 'seeded-corrected' | 'clean';
  comparisons: Record<Comparator, { before: unknown; after: unknown }>;
  expected: Record<Comparator, Diagnostic[]>;
}
interface Corpus {
  version: number;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/api-body-contract-corpus-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'seeded-post-loses-json-request-media',
  'seeded-post-adds-required-and-optional-properties',
  'seeded-response-media-removed-on-one-status',
  'corrected-seeded-revision',
  'clean-head',
  'unsupported-request-body-reference',
];
const comparators: Record<Comparator, (before: unknown, after: unknown) => Comparison> = {
  requestMedia: compareOpenApiRequestMediaLoss,
  requestProperties: compareOpenApiRequestProperties,
  responseMedia: compareOpenApiResponseMedia,
};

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
  for (const item of corpus.cases)
    expect(Object.keys(item.expected).sort()).toEqual(Object.keys(comparators).sort());
  return corpus;
}

function evaluate(item: Case, comparator: Comparator): Comparison {
  const pair = item.comparisons[comparator];
  return comparators[comparator](pair.before, pair.after);
}

describe('APIShield body contract corpus v1', () => {
  it('runs every labeled case and reports exact scores per comparator', () => {
    const corpus = loadCorpus();
    const totals = Object.fromEntries(
      Object.keys(comparators).map((key) => [key, { truePositives: 0, extras: 0, misses: 0 }]),
    ) as Record<Comparator, { truePositives: number; extras: number; misses: number }>;
    const unavailable = Object.fromEntries(
      Object.keys(comparators).map((key) => [key, 0]),
    ) as Record<Comparator, number>;

    for (const item of corpus.cases) {
      for (const comparator of Object.keys(comparators) as Comparator[]) {
        const result = evaluate(item, comparator);
        const expected = item.expected[comparator];
        const expectedStatus = expected.some(({ code }) => code === 'inconclusive')
          ? 'inconclusive'
          : 'complete';
        expect(result.status, `${item.id}/${comparator}: comparison status`).toBe(expectedStatus);
        const measured = score(result.diagnostics, expected);
        expect(measured.extras, `${item.id}/${comparator}: extra diagnostics`).toBe(0);
        expect(measured.misses, `${item.id}/${comparator}: missing diagnostics`).toBe(0);
        if (expectedStatus === 'inconclusive') {
          unavailable[comparator]++;
        } else {
          totals[comparator] = {
            truePositives: totals[comparator].truePositives + measured.truePositives,
            extras: totals[comparator].extras + measured.extras,
            misses: totals[comparator].misses + measured.misses,
          };
        }
      }
    }

    for (const comparator of Object.keys(comparators) as Comparator[]) {
      const total = totals[comparator];
      const precision = total.truePositives / (total.truePositives + total.extras);
      const recall = total.truePositives / (total.truePositives + total.misses);
      console.info(`APIShield ${comparator} complete-comparison scores`, {
        ...total,
        precision,
        recall,
        unavailableCases: unavailable[comparator],
      });
      expect(total).toEqual({ truePositives: 1, extras: 0, misses: 0 });
      expect(unavailable[comparator]).toBe(1);
      expect(precision).toBe(1);
      expect(recall).toBe(1);
    }
  });

  it('keeps the optional property addition outside the required-property labels', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(
      ({ id }) => id === 'seeded-post-adds-required-and-optional-properties',
    )!;
    type Schema = { properties: Record<string, unknown>; required: string[] };
    type Document = {
      paths: Record<
        string,
        {
          post: {
            requestBody: { content: Record<string, { schema: Schema }> };
          };
        }
      >;
    };
    const before = seeded.comparisons.requestProperties.before as Document;
    const after = seeded.comparisons.requestProperties.after as Document;
    const beforeSchema =
      before.paths['/orders']!.post.requestBody.content['application/json']!.schema;
    const afterSchema =
      after.paths['/orders']!.post.requestBody.content['application/json']!.schema;

    expect(beforeSchema.properties).not.toHaveProperty('context');
    expect(afterSchema.properties).toHaveProperty('context');
    expect(afterSchema.required).not.toContain('context');
    expect(evaluate(seeded, 'requestProperties').diagnostics).toEqual(
      seeded.expected.requestProperties,
    );
  });

  it('requires exact labels and gives no clean score to unsupported references', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(({ id }) => id === 'seeded-post-loses-json-request-media')!;
    const actual = evaluate(seeded, 'requestMedia').diagnostics;
    const changed = [{ ...seeded.expected.requestMedia[0]!, method: 'get' }];
    expect(score(actual, changed)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });

    const unsupported = corpus.cases.find(({ id }) => id === 'unsupported-request-body-reference')!;
    for (const comparator of Object.keys(comparators) as Comparator[]) {
      const result = evaluate(unsupported, comparator);
      expect(result.status, comparator).toBe('inconclusive');
      expect(result.diagnostics).toEqual([{ code: 'inconclusive' }]);
      expect(score(result.diagnostics, unsupported.expected[comparator])).toMatchObject({
        truePositives: 1,
        extras: 0,
        misses: 0,
      });
    }
  });
});
