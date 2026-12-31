import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { compareOpenApiRequestHeaderCaseCollisions } from '../src/openapi-request-header-case-collision.js';

type Diagnostic = ReturnType<
  typeof compareOpenApiRequestHeaderCaseCollisions
>['diagnostics'][number];

interface Case {
  id: string;
  head: 'seeded' | 'seeded-corrected' | 'clean' | 'unsupported';
  before: unknown;
  after: unknown;
  expected: Diagnostic[];
}

const file = new URL(
  '../../../fixtures/evaluation/header-spelling-collisions-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(file, 'utf8')) as { version: number; cases: Case[] };

function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  for (const finding of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(finding, label));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

describe('APIShield request header spelling collisions corpus v1', () => {
  it('scores complete comparisons one to one and counts unsupported inputs separately', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'different-pairs-per-method',
      'exact-override-and-query',
      'new-get-retained-post',
      'remove-get-spelling',
      'unsupported-reference',
    ]);

    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    let inconclusive = 0;
    for (const { id, head, before, after, expected } of corpus.cases) {
      const result = compareOpenApiRequestHeaderCaseCollisions(before, after);
      if (head === 'unsupported') {
        expect(result.status, id).toBe('inconclusive');
        expect(expected, id).toEqual([{ code: 'inconclusive' }]);
        expect(result.diagnostics, id).toEqual(expected);
        inconclusive++;
        continue;
      }

      expect(result.status, id).toBe('complete');
      if (head === 'seeded') expect(expected.length, id).toBeGreaterThan(0);
      else expect(expected, id).toEqual([]);
      const counts = score(result.diagnostics, expected);
      expect(counts, id).toEqual({ truePositives: expected.length, extras: 0, misses: 0 });
      truePositives += counts.truePositives;
      extras += counts.extras;
      misses += counts.misses;
    }

    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    const results = { truePositives, extras, misses, precision, recall, inconclusive };
    console.info('APIShield local request header collision scores', results);
    expect(results).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
      inconclusive: 1,
    });
  });

  it('restores just the seeded GET collision when the repair is reversed', () => {
    const seed = corpus.cases.find(({ id }) => id === 'new-get-retained-post')!;
    const repair = corpus.cases.find(({ id }) => id === 'remove-get-spelling')!;
    expect(repair.before).toEqual(seed.after);
    const reversed = compareOpenApiRequestHeaderCaseCollisions(repair.after, repair.before);
    expect(reversed.status).toBe('complete');
    expect(reversed.diagnostics).toEqual(seed.expected);
  });

  it('rejects a changed method or spelling even when the normalized name matches', () => {
    const item = corpus.cases.find(({ id }) => id === 'different-pairs-per-method')!;
    const actual = compareOpenApiRequestHeaderCaseCollisions(item.before, item.after).diagnostics;
    const labels = item.expected.filter(
      (label) => label.code === 'new-request-header-case-collision',
    );
    const get = labels.find(({ method }) => method === 'get')!;
    const post = labels.find(({ method }) => method === 'post')!;
    const mismatch = { truePositives: 1, extras: 1, misses: 1 };
    expect(score(actual, [{ ...get, method: 'post' }, post])).toEqual(mismatch);
    const headers = get.headers.map((header) =>
      header.name === 'x-bin' ? { ...header, name: 'x-Bin' } : header,
    );
    expect(score(actual, [{ ...get, headers }, post])).toEqual(mismatch);
  });

  it('consumes each label and finding at most once', () => {
    const item = corpus.cases.find(({ id }) => id === 'new-get-retained-post')!;
    const actual = compareOpenApiRequestHeaderCaseCollisions(item.before, item.after).diagnostics;
    expect(score([...actual, ...actual], item.expected)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
    });
    expect(score(actual, [...item.expected, ...item.expected])).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 1,
    });
  });
});
