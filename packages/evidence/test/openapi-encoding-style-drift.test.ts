import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compareOpenApiEncodingStyleDrift as compare } from '../src/openapi-encoding-style-drift.js';

const arr = { type: 'array', items: { type: 'string' } };
const body = (properties: Record<string, unknown>, encoding?: Record<string, unknown>) => ({
  requestBody: {
    content: {
      'application/x-www-form-urlencoded': {
        schema: { type: 'object', properties },
        ...(encoding ? { encoding } : {}),
      },
    },
  },
});
const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/openapi-encoding-style-drift-v1/corpus.json',
    import.meta.url,
  ),
);
type CorpusCase = {
  id: string;
  label: 'defect' | 'clean' | 'unknown';
  before: unknown;
  after: unknown;
  expected: unknown[];
};
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

describe('OpenAPI form array encoding drift', () => {
  it('compares effective defaults and reports repeated to joined with coordinates and settings', () => {
    expect(
      compare(
        doc({ '/items': { post: body({ tags: arr }) } }),
        doc({ '/items': { post: body({ tags: arr }, { tags: { explode: false } }) } }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'form-array-serialization-changed',
        path: '/items',
        method: 'post',
        property: 'tags',
        previous: { style: 'form', explode: true, mode: 'repeated' },
        current: { style: 'form', explode: false, mode: 'joined' },
        evidenceLevel: 'static_tool',
      },
    ]);
  });
  it('treats omitted and explicit defaults equally and ignores unrelated multipart, added fields, and operations', () => {
    const before = doc({
      '/x': {
        post: {
          ...body({ tags: arr }),
          requestBody: {
            content: {
              ...body({ tags: arr }).requestBody.content,
              'multipart/form-data': { encoding: { tags: { explode: false } } },
            },
          },
        },
      },
    });
    const after = doc({
      '/x': {
        post: body({ tags: arr, extra: arr }, { tags: { style: 'form', explode: true } }),
        put: body({ tags: arr }, { tags: { explode: false } }),
      },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });
  it('keys same property names by path and method and resolves style defaults', () => {
    const before = doc({
      '/a': { post: body({ tags: arr }), put: body({ tags: arr }) },
      '/b': { post: body({ tags: arr }) },
    });
    const after = doc({
      '/a': {
        post: body({ tags: arr }, { tags: { style: 'form', explode: false } }),
        put: body({ tags: arr }, { tags: { explode: false } }),
      },
      '/b': { post: body({ tags: arr }) },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { path: '/a', method: 'put', property: 'tags' },
      { path: '/a', method: 'post', property: 'tags' },
    ]);
  });
  it('returns inconclusive for non-form styles, unresolved references, and incompatible schemas', () => {
    const base = doc({ '/x': { post: body({ tags: arr }) } });
    expect(
      compare(
        base,
        doc({ '/x': { post: body({ tags: arr }, { tags: { style: 'pipeDelimited' } }) } }),
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
    for (const schema of [
      { $ref: '#/components/schemas/Tags' },
      { type: 'string' },
      { type: 'array', items: { $ref: '#/components/schemas/Tag' } },
    ]) {
      expect(compare(base, doc({ '/x': { post: body({ tags: schema }) } }))).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });
  it('bounds inputs, rejects cycles, and does not mutate documents', () => {
    const before = doc({ '/x': { post: body({ tags: arr }) } });
    const after = doc({ '/x': { post: body({ tags: arr }, { tags: { explode: false } }) } });
    const snapshot = structuredClone(before);
    expect(compare(before, after)).toEqual(compare(before, after));
    expect(before).toEqual(snapshot);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
  });
  it('replays independently labeled clean, defect, and unknown cases with exact-witness scores', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'independent-clean-revision',
      'seeded-array-switch',
      'unresolved-array-reference',
    ]);
    let tp = 0;
    let fp = 0;
    let fn = 0;
    let unknown = 0;
    for (const item of corpus.cases) {
      const result = compare(item.before, item.after);
      if (item.label === 'unknown') {
        expect(result.status, item.id).toBe('inconclusive');
        unknown++;
        continue;
      }
      expect(result.status, item.id).toBe('complete');
      const remaining = [...item.expected];
      for (const diagnostic of result.diagnostics) {
        const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
        if (index >= 0) {
          tp++;
          remaining.splice(index, 1);
        } else fp++;
      }
      fn += remaining.length;
    }
    const precision = tp / (tp + fp);
    const recall = tp / (tp + fn);
    console.info('OpenAPI encoding style drift local replay', {
      tp,
      fp,
      fn,
      precision,
      recall,
      unknown,
    });
    expect({ tp, fp, fn, unknown, precision, recall }).toEqual({
      tp: 1,
      fp: 0,
      fn: 0,
      unknown: 1,
      precision: 1,
      recall: 1,
    });
  });
});
