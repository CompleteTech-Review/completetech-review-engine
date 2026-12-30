import { describe, expect, it } from 'vitest';
import { compareOpenApiRequestMultiples } from '../src/openapi-request-multiples.js';

const operation = (properties: Record<string, unknown>) => ({
  requestBody: {
    content: { 'application/json': { schema: { type: 'object', properties } } },
  },
});
const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const compare = (before: unknown, after: unknown) => compareOpenApiRequestMultiples(before, after);

describe('offline OpenAPI request integer multiples', () => {
  it('reports introduced divisibility and tightening with an old valid witness', () => {
    const before = doc({
      '/x': {
        post: operation({
          added: { type: 'integer' },
          two: { type: 'integer', multipleOf: 2 },
          four: { type: 'integer', multipleOf: 4 },
          changed: { type: 'integer', multipleOf: 4 },
        }),
      },
    });
    const after = doc({
      '/x': {
        post: operation({
          added: { type: 'integer', multipleOf: 2 },
          two: { type: 'integer', multipleOf: 4 },
          four: { type: 'integer', multipleOf: 2 },
          changed: { type: 'integer', multipleOf: 6 },
        }),
      },
    });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'tightened-request-multiple-of',
          property: 'added',
          beforeMultipleOf: 1,
          afterMultipleOf: 2,
          witness: 1,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'tightened-request-multiple-of',
          property: 'changed',
          beforeMultipleOf: 4,
          afterMultipleOf: 6,
          witness: 4,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'tightened-request-multiple-of',
          property: 'two',
          beforeMultipleOf: 2,
          afterMultipleOf: 4,
          witness: 2,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('treats absent divisibility as one and ignores removals and relaxed or equivalent steps', () => {
    const before = doc({
      '/x': {
        post: operation({
          omitted: { type: 'integer' },
          remove: { type: 'integer', multipleOf: 4 },
          relax: { type: 'integer', multipleOf: 4 },
          same: { type: 'integer', multipleOf: 2 },
        }),
      },
    });
    const after = doc({
      '/x': {
        post: operation({
          omitted: { type: 'integer', multipleOf: 1 },
          remove: { type: 'integer' },
          relax: { type: 'integer', multipleOf: 2 },
          same: { type: 'integer', multipleOf: 2 },
        }),
      },
    });
    expect(compare(before, after)).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('isolates paths, methods, types and only compares retained properties', () => {
    const before = doc({
      '/a': {
        post: operation({ n: { type: 'integer' } }),
        get: operation({ n: { type: 'integer' } }),
      },
      '/b': { post: operation({ n: { type: 'integer' } }) },
    });
    const after = doc({
      '/a': {
        get: operation({ n: { type: 'integer', multipleOf: 2 } }),
        post: operation({
          n: { type: 'number', multipleOf: 2 },
          added: { type: 'integer', multipleOf: 2 },
        }),
      },
      '/b': { post: operation({ n: { type: 'integer' } }) },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'tightened-request-multiple-of',
        path: '/a',
        method: 'get',
        property: 'n',
        beforeMultipleOf: 1,
        afterMultipleOf: 2,
        witness: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns inconclusive for fractions, constrained integers, references and ambiguous operation IDs', () => {
    const base = doc({
      '/x': { post: { ...operation({ n: { type: 'integer' } }), operationId: 'same' } },
    });
    for (const schema of [
      { type: 'integer', multipleOf: 0.5 },
      { type: 'integer', multipleOf: 0 },
      { type: 'integer', minimum: 0, multipleOf: 2 },
      { type: 'integer', maximum: 10 },
      { $ref: '#/components/schemas/Count' },
    ]) {
      expect(compare(base, doc({ '/x': { post: operation({ n: schema }) } }))).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
    expect(
      compare(
        base,
        doc({
          '/x': { post: { ...operation({ n: { type: 'integer' } }), operationId: 'same' } },
          '/y': { post: { ...operation({ n: { type: 'integer' } }), operationId: 'same' } },
        }),
      ),
    ).toMatchObject({ status: 'inconclusive' });
  });

  it('is stable when object keys are reordered and bounds the output', () => {
    const before = doc({
      '/z': { post: operation({ z: { type: 'integer', multipleOf: 4 }, a: { type: 'integer' } }) },
      '/a': { put: operation({ b: { type: 'integer' } }) },
    });
    const after = doc({
      '/a': { put: operation({ b: { type: 'integer', multipleOf: 3 } }) },
      '/z': {
        post: operation({
          a: { type: 'integer', multipleOf: 2 },
          z: { type: 'integer', multipleOf: 6 },
        }),
      },
    });
    expect(compare(before, after)).toEqual(
      compare(JSON.parse(JSON.stringify(before)), JSON.parse(JSON.stringify(after))),
    );
    expect(compare(before, after).diagnostics).toHaveLength(3);
  });

  it('returns inconclusive rather than emitting more than 1,000 findings', () => {
    const properties = (prefix: string) =>
      Object.fromEntries(
        Array.from({ length: 600 }, (_, index) => [`${prefix}${index}`, { type: 'integer' }]),
      );
    const paths = {
      '/a': { post: operation(properties('a')) },
      '/b': { post: operation(properties('b')) },
    };
    const changed = {
      '/a': {
        post: operation(
          Object.fromEntries(
            Object.keys(properties('a')).map((name) => [name, { type: 'integer', multipleOf: 2 }]),
          ),
        ),
      },
      '/b': {
        post: operation(
          Object.fromEntries(
            Object.keys(properties('b')).map((name) => [name, { type: 'integer', multipleOf: 2 }]),
          ),
        ),
      },
    };
    expect(compare(doc(paths), doc(changed))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
