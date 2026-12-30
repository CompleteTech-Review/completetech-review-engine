import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_UNIQUE_ITEMS_VERSION,
  compareOpenApiRequestUniqueItems,
} from '../src/openapi-request-unique-items.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const array = (options: Record<string, unknown> = {}) => ({ type: 'array', ...options });
const object = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const body = (schema: unknown, mediaType = 'application/json') => ({
  content: { [mediaType]: { schema } },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestUniqueItems(before, after);

describe('offline OpenAPI request unique items', () => {
  it('reports newly enabled uniqueness for root and matching direct property arrays', () => {
    expect(
      compare(
        doc({
          '/items': {
            post: {
              requestBody: body(object({ tags: array(), numbers: array({ uniqueItems: false }) })),
            },
            put: { requestBody: body(array(), 'application/vnd.example+json') },
          },
        }),
        doc({
          '/items': {
            post: {
              requestBody: body(
                object({
                  tags: array({ uniqueItems: true }),
                  numbers: array({ uniqueItems: true }),
                }),
              ),
            },
            put: {
              requestBody: body(array({ uniqueItems: true }), 'application/vnd.example+json'),
            },
          },
        }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_REQUEST_UNIQUE_ITEMS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-unique-request-items',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          property: 'numbers',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-unique-request-items',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          property: 'tags',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-unique-request-items',
          path: '/items',
          method: 'put',
          mediaType: 'application/vnd.example+json',
          property: null,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('uses false as the omitted default and ignores unchanged, relaxed, and impossible duplicates', () => {
    const before = doc({
      '/items': {
        post: {
          requestBody: body(
            object({
              omitted: array(),
              explicitFalse: array({ uniqueItems: false }),
              alreadyUnique: array({ uniqueItems: true }),
              oneOnly: array({ maxItems: 1 }),
              zeroOnly: array({ maxItems: 0 }),
            }),
          ),
        },
      },
    });
    const after = doc({
      '/items': {
        post: {
          requestBody: body(
            object({
              omitted: array(),
              explicitFalse: array({ uniqueItems: true }),
              alreadyUnique: array({ uniqueItems: false }),
              oneOnly: array({ uniqueItems: true, maxItems: 1 }),
              zeroOnly: array({ uniqueItems: true, maxItems: 0 }),
            }),
          ),
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'new-unique-request-items',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        property: 'explicitFalse',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('matches exact path, method, media type and property, and skips absent matches', () => {
    const before = doc({
      '/a': {
        post: { requestBody: body(object({ value: array() })) },
        put: { requestBody: body(object({ value: array() })) },
      },
      '/b': { post: { requestBody: body(object({ value: array() })) } },
    });
    const after = doc({
      '/a': {
        post: {
          requestBody: {
            content: {
              'application/json': { schema: object({ value: array() }) },
              'text/plain': { schema: object({ value: array({ uniqueItems: true }) }) },
            },
          },
        },
        put: { requestBody: body(object({ other: array({ uniqueItems: true }) })) },
        delete: { requestBody: body(object({ value: array({ uniqueItems: true }) })) },
      },
      '/c': { post: { requestBody: body(object({ value: array({ uniqueItems: true }) })) } },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('makes invalid types, compositions, references and invalid bounds inconclusive', () => {
    const valid = doc({ '/a': { post: { requestBody: body(array()) } } });
    const invalid = [
      doc({ '/a': { post: { requestBody: body(array({ uniqueItems: 'true' })) } } }),
      doc({ '/a': { post: { requestBody: body(array({ maxItems: -1 })) } } }),
      doc({ '/a': { post: { requestBody: body({ $ref: '#/components/schemas/Items' }) } } }),
      doc({ '/a': { post: { requestBody: body({ allOf: [array()] }) } } }),
      doc({
        '/a': { post: { requestBody: body(object({ values: { type: 'array', anyOf: [] } })) } },
      }),
    ];
    for (const candidate of invalid) {
      expect(compare(valid, candidate)).toEqual({
        validatorVersion: OPENAPI_REQUEST_UNIQUE_ITEMS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(candidate, valid).status).toBe('inconclusive');
    }
  });

  it('bounds decoded inputs, rejects cycles, and is deterministic without mutation', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
    expect(() =>
      compare(
        doc(Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`/p${i}`, {}]))),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');
    const before = doc({
      '/items': { post: { requestBody: body(object({ z: array(), a: array() })) } },
    });
    const after = doc({
      '/items': {
        post: {
          requestBody: body(
            object({ z: array({ uniqueItems: true }), a: array({ uniqueItems: true }) }),
          ),
        },
      },
    });
    const snapshot = structuredClone(before);
    const result = compare(before, after);
    expect(compare(structuredClone(before), structuredClone(after))).toEqual(result);
    expect(before).toEqual(snapshot);
    expect(result.diagnostics.map((item) => 'property' in item && item.property)).toEqual([
      'a',
      'z',
    ]);
  });
});
