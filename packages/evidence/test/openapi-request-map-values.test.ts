import { describe, expect, it } from 'vitest';
import { compareOpenApiRequestMapValues } from '../src/openapi-request-map-values.js';

const dictionary = (value: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  type: 'object',
  additionalProperties: value,
  ...extra,
});
const operation = (schema: unknown) => ({
  requestBody: { content: { 'application/json': { schema } } },
});
const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const compare = (before: unknown, after: unknown) => compareOpenApiRequestMapValues(before, after);

describe('offline OpenAPI request map value comparison', () => {
  it('reports new primitive constraints, number to integer narrowing, and enum reductions once per operation', () => {
    const before = doc({
      '/maps': {
        post: operation(dictionary({ type: 'string' })),
        put: operation(dictionary({ type: 'number' })),
      },
    });
    const after = doc({
      '/maps': {
        post: operation(dictionary({ type: 'string', minLength: 2, enum: ['a', 'b'] })),
        put: operation(dictionary({ type: 'integer', minimum: 0 })),
      },
    });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'narrowed-request-map-values',
          path: '/maps',
          method: 'post',
          evidenceLevel: 'static_tool',
          constraints: [
            { name: 'minLength', value: 2 },
            { name: 'enum', removedValues: [] },
          ],
        },
        {
          code: 'narrowed-request-map-values',
          path: '/maps',
          method: 'put',
          constraints: [
            { name: 'type', before: 'number', after: 'integer' },
            { name: 'minimum', value: 0 },
          ],
        },
      ],
    });
  });

  it('detects reduced string enums while ignoring enum reordering and widening', () => {
    const before = doc({
      '/a': { post: operation(dictionary({ type: 'string', enum: ['z', 'a', 'm'] })) },
      '/b': { post: operation(dictionary({ type: 'string', maxLength: 4 })) },
      '/c': { post: operation(dictionary({ type: 'integer' })) },
    });
    const after = doc({
      '/c': { post: operation(dictionary({ type: 'number' })) },
      '/b': { post: operation(dictionary({ type: 'string', maxLength: 8 })) },
      '/a': { post: operation(dictionary({ type: 'string', enum: ['m', 'z'] })) },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'narrowed-request-map-values',
        path: '/a',
        method: 'post',
        constraints: [{ name: 'enum', removedValues: ['a'] }],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports narrowed bounds and enums when integer values widen to number', () => {
    const before = doc({
      '/enum': { post: operation(dictionary({ type: 'integer', enum: [1, 2, 3] })) },
      '/bounds': { post: operation(dictionary({ type: 'integer', maximum: 10 })) },
    });
    const after = doc({
      '/enum': { post: operation(dictionary({ type: 'number', enum: [1, 2] })) },
      '/bounds': { post: operation(dictionary({ type: 'number', minimum: 0, maximum: 5 })) },
    });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          path: '/bounds',
          constraints: [
            { name: 'minimum', value: 0 },
            { name: 'maximum', value: 5 },
          ],
        },
        { path: '/enum', constraints: [{ name: 'enum', removedValues: [3] }] },
      ],
    });
  });

  it('matches path, method, and application/json independently', () => {
    const before = doc({
      '/same': {
        get: operation(dictionary({ type: 'string' })),
        post: operation(dictionary({ type: 'string' })),
      },
    });
    const after = doc({
      '/same': {
        get: {
          requestBody: {
            content: { 'text/plain': { schema: dictionary({ type: 'string', minLength: 4 }) } },
          },
        },
        post: operation(dictionary({ type: 'string', minLength: 3 })),
      },
      '/other': { post: operation(dictionary({ type: 'string', minLength: 2 })) },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { path: '/same', method: 'post', constraints: [{ name: 'minLength', value: 3 }] },
    ]);
  });

  it('ignores unchanged dictionaries, incompatible primitive types, and non-narrowing constraints', () => {
    const before = doc({
      '/a': { post: operation(dictionary({ type: 'string', minLength: 2, enum: ['a', 'b'] })) },
      '/b': { post: operation(dictionary({ type: 'boolean' })) },
      '/c': { post: operation(dictionary({ type: 'integer' })) },
    });
    const after = doc({
      '/a': { post: operation(dictionary({ enum: ['b', 'a'], minLength: 2, type: 'string' })) },
      '/b': { post: operation(dictionary({ type: 'number' })) },
      '/c': { post: operation(dictionary({ type: 'number' })) },
    });
    expect(compare(before, after)).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('is inconclusive for references, composition, patterns, mixed fixed fields, and malformed values', () => {
    const base = doc({ '/a': { post: operation(dictionary({ type: 'string' })) } });
    const invalid = [
      dictionary({ $ref: '#/components/schemas/String' }),
      dictionary({ type: 'string', allOf: [{ minLength: 2 }] }),
      dictionary({ type: 'string' }, { patternProperties: { '^x': { type: 'string' } } }),
      dictionary({ type: 'string' }, { properties: { fixed: { type: 'string' } } }),
      dictionary({ type: 'string', enum: ['x', 2] }),
      dictionary({ type: 'integer', enum: [1, 1.5] }),
      dictionary({ type: ['string'] }),
      dictionary({ type: ['number', 'null'] }),
      dictionary({ type: 'string', minLength: -1 }),
      dictionary({ type: 'string', minLength: 4, maxLength: 2 }),
    ];
    for (const schema of invalid) {
      expect(compare(base, doc({ '/a': { post: operation(schema) } }))).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(doc({ '/a': { post: operation(schema) } }), base)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('treats array types as inconclusive even when an enum is reduced', () => {
    const before = doc({
      '/a': { post: operation(dictionary({ type: ['string'], enum: ['a', 'b'] })) },
    });
    const after = doc({ '/a': { post: operation(dictionary({ type: ['string'], enum: ['a'] })) } });
    expect(compare(before, after)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('bounds input, rejects cycles, preserves inputs, and orders output deterministically', () => {
    const before = doc({
      '/z': { post: operation(dictionary({ type: 'string' })) },
      '/a': { post: operation(dictionary({ type: 'string' })) },
    });
    const after = doc({
      '/z': { post: operation(dictionary({ type: 'string', minLength: 1 })) },
      '/a': { post: operation(dictionary({ type: 'string', minLength: 1 })) },
    });
    const snapshot = structuredClone(before);
    expect(compare(before, after)).toEqual(compare(before, after));
    expect(
      compare(before, after).diagnostics.map((item) => ('path' in item ? item.path : '')),
    ).toEqual(['/a', '/z']);
    expect(before).toEqual(snapshot);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
    expect(() =>
      compare({ openapi: '3.1.0', paths: {}, oversized: 'x'.repeat(513) }, doc({})),
    ).toThrow('invalid or oversized input');
  });
});
