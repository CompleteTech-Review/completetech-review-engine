import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { assert, describe, expect, it } from 'vitest';
import { compareOpenApiRequestPatterns } from '../src/openapi-request-patterns.js';
import { compareOpenApiResponsePatternLoss } from '../src/openapi-response-pattern-loss.js';

type Contract = {
  openapi: string;
  paths: Record<string, Record<string, { requestBody?: unknown; responses: unknown }>>;
};
type Side = 'request' | 'response';
type Diagnostic = { code: string; [key: string]: unknown };
type CorpusCase = {
  id: string;
  before: string;
  after: string;
  expected: Record<Side, Diagnostic[] | 'inconclusive'>;
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/api-pattern-direction-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; revisions: Record<string, Contract>; cases: CorpusCase[] };

// The response comparator rejects requestBody, even on an otherwise supported operation.
function responseView(contract: Contract) {
  const copy = structuredClone(contract);
  for (const path of Object.values(copy.paths)) {
    for (const operation of Object.values(path)) delete operation.requestBody;
  }
  return copy;
}

function replay(item: CorpusCase) {
  const before = corpus.revisions[item.before]!;
  const after = corpus.revisions[item.after]!;
  return {
    request: compareOpenApiRequestPatterns(before, after),
    response: compareOpenApiResponsePatternLoss(responseView(before), responseView(after)),
  };
}

// Match only within a single case and side. Each label can be consumed once.
function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, diagnostic));
    if (index >= 0) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

describe('APIShield pattern direction corpus v1', () => {
  it('reverses the same paired edits and retains all six cases', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'restrict-request-lose-response',
      'reverse-both-edits',
      'replace-pattern-text',
      'empty-declarations',
      'restrict-empty-request',
      'unchanged',
    ]);
    const forward = corpus.cases[0]!;
    expect(corpus.cases[1]).toMatchObject({
      before: forward.after,
      after: forward.before,
      expected: { request: [], response: [] },
    });
  });

  it('keeps explicit empty declarations on both sides of the same property', () => {
    const post = corpus.revisions.empty!.paths['/parcels']!.post!;
    const pattern = ['content', 'application/json', 'schema', 'properties', 'code', 'pattern'];
    expect(post.requestBody).toHaveProperty(pattern, '');
    expect(post.responses).toHaveProperty(['201', ...pattern], '');
  });

  it('scores full diagnostics per operation, side, property and change category', () => {
    const totals = {
      request: { truePositives: 0, extras: 0, misses: 0, inconclusive: 0 },
      response: { truePositives: 0, extras: 0, misses: 0, inconclusive: 0 },
    };
    for (const item of corpus.cases) {
      expect(Object.keys(item.expected).sort(), item.id).toEqual(['request', 'response']);
      const results = replay(item);
      for (const side of ['request', 'response'] as const) {
        const context = `${item.id}/${side}`;
        const result = results[side];
        const expected = item.expected[side];
        const total = totals[side];
        if (expected === 'inconclusive') {
          expect(result.status, context).toBe('inconclusive');
          expect(result.diagnostics, context).toEqual([{ code: 'inconclusive' }]);
          total.inconclusive++;
          continue;
        }
        expect(result.status, context).toBe('complete');
        const measured = score(result.diagnostics, expected);
        expect(measured, context).toEqual({ truePositives: expected.length, extras: 0, misses: 0 });
        total.truePositives += measured.truePositives;
        total.extras += measured.extras;
        total.misses += measured.misses;
      }
    }

    for (const [side, total] of Object.entries(totals)) {
      const { truePositives, extras, misses } = total;
      const precision = truePositives / (truePositives + extras);
      const recall = truePositives / (truePositives + misses);
      console.info(`APIShield pattern direction v1 ${side}`, { ...total, precision, recall });
      expect({ ...total, precision, recall }).toEqual({
        truePositives: side === 'request' ? 4 : 3,
        extras: 0,
        misses: 0,
        inconclusive: side === 'request' ? 0 : 2,
        precision: 1,
        recall: 1,
      });
    }
  });

  it('charges one miss and one extra for a substituted label and counts duplicates once', () => {
    const item = corpus.cases[0]!;
    const actual = replay(item).response.diagnostics;
    const expected = item.expected.response;
    assert(expected !== 'inconclusive' && expected.length === 1);
    const label = expected[0]!;
    for (const substitution of [
      { method: 'put' },
      { path: '/returns' },
      { property: 'zone' },
      { code: 'changed-response-pattern' },
      { status: '200' },
      { mediaType: 'application/problem+json' },
      { beforePattern: '^Q[0-9]+$' },
    ]) {
      expect(score(actual, [{ ...label, ...substitution }])).toEqual({
        truePositives: 0,
        extras: 1,
        misses: 1,
      });
    }
    expect(score([...actual, ...actual], expected)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
    });
    expect(score(actual, [...expected, ...expected])).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 1,
    });
  });
});
