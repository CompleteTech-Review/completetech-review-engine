import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { compareOpenApiCookieContract } from '../src/openapi-cookie-contract.js';

type Comparison = ReturnType<typeof compareOpenApiCookieContract>;
interface CorpusCase {
  id: string;
  before: unknown;
  after: unknown;
  status: Comparison['status'];
  expected: Comparison['diagnostics'];
}

const fixture = new URL(
  '../../../fixtures/evaluation/cookie-override-contract-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};
const requiredIds = [
  'opposite-sibling-overrides',
  'corrected-sibling-overrides',
  'local-strengthening-with-renamed-operation',
  'removed-optional-override',
  'case-sensitive-override',
  'same-name-query-does-not-mask-cookie',
  'query-only-strengthening',
  'operation-id-only-change',
  'new-path-and-method',
  'duplicate-path-cookies-before',
  'duplicate-operation-cookies-after',
  'unsupported-reference',
];

function score(actual: Comparison['diagnostics'], expected: Comparison['diagnostics']) {
  // Consume each label once, even if two observations are identical.
  const remaining = [...expected];
  for (const finding of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, finding));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

describe('APIShield cookie override contract corpus v1', () => {
  it('replays the complete case inventory and scores only supported comparisons', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(requiredIds.toSorted());

    let clean = 0;
    let seeded = 0;
    let inconclusive = 0;
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    for (const item of corpus.cases) {
      const result = compareOpenApiCookieContract(item.before, item.after);
      expect(result.status, item.id).toBe(item.status);
      if (item.status === 'inconclusive') {
        expect(item.expected, item.id).toStrictEqual([{ code: 'inconclusive' }]);
        expect(result.diagnostics, item.id).toStrictEqual(item.expected);
        inconclusive++;
        continue;
      }
      if (item.expected.length === 0) clean++;
      else seeded++;
      const measured = score(result.diagnostics, item.expected);
      expect(measured, item.id).toEqual({
        truePositives: item.expected.length,
        extras: 0,
        misses: 0,
      });
      truePositives += measured.truePositives;
      extras += measured.extras;
      misses += measured.misses;
    }

    const predictions = truePositives + extras;
    const labels = truePositives + misses;
    const precision = truePositives / predictions;
    const recall = truePositives / labels;
    console.info('Cookie contract replay', {
      seeded,
      clean,
      inconclusive,
      truePositives,
      extras,
      misses,
      predictions,
      labels,
      precision,
      recall,
    });
    expect({ seeded, clean, inconclusive }).toEqual({ seeded: 5, clean: 4, inconclusive: 3 });
    expect({ truePositives, extras, misses, precision, recall }).toEqual({
      truePositives: 7,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it.each(['post', 'patch'] as const)(
    'counts an extra and a miss when the GET finding moves to %s',
    (method) => {
      const item = corpus.cases.find(({ id }) => id === 'opposite-sibling-overrides')!;
      const { diagnostics } = compareOpenApiCookieContract(item.before, item.after);
      const transferred = diagnostics.map((finding) =>
        finding.code === 'new-required-cookie' && finding.method === 'get'
          ? { ...finding, method }
          : finding,
      );
      expect(transferred).toHaveLength(item.expected.length);
      expect(score(transferred, item.expected)).toEqual({ truePositives: 1, extras: 1, misses: 1 });
    },
  );
});
