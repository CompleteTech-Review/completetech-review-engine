import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_ENUM_MEMBERS_VERSION,
  compareOpenApiRequestEnumMembers,
} from '../src/openapi-request-enum-members.js';

const doc = (paths: unknown, openapi = '3.1.0') => ({ openapi, paths });
const jsonBody = (
  properties: Record<string, unknown>,
  extra?: Record<string, unknown>,
  mediaName = 'application/json',
) => ({
  content: {
    [mediaName]: {
      schema: {
        type: 'object',
        properties,
        ...extra,
      },
    },
  },
});
const strArray = (items: unknown, extra?: Record<string, unknown>) => ({
  type: 'array',
  items,
  ...extra,
});
const strEnum = (...values: string[]) => ({ type: 'string', enum: values });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestEnumMembers(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_REQUEST_ENUM_MEMBERS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request array item enum narrowing', () => {
  it('reports narrowed finite item enum sets with sorted removed values', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({
            tags: strArray(strEnum('urgent', 'beta', 'alpha', 'archived')),
          }),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({
            tags: strArray(strEnum('beta', 'alpha')),
          }),
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_ENUM_MEMBERS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'narrowed-request-array-item-enum',
          path: '/orders',
          method: 'post',
          property: 'tags',
          removedValues: ['archived', 'urgent'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports when an unrestricted string item domain becomes finite', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({
            labels: strArray({ type: 'string' }),
          }),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({
            labels: strArray(strEnum('fast', 'standard')),
          }),
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_ENUM_MEMBERS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'restricted-request-array-item-enum',
          path: '/orders',
          method: 'post',
          property: 'labels',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores reordered sets, expanded sets, unchanged sets and finite-to-unrestricted widening', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({
            reordered: strArray(strEnum('z', 'a', 'm')),
            expanded: strArray(strEnum('a', 'b')),
            same: strArray(strEnum('ok')),
            widened: strArray(strEnum('a', 'b')),
            stillOpen: strArray({ type: 'string' }),
          }),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({
            reordered: strArray(strEnum('m', 'z', 'a')),
            expanded: strArray(strEnum('a', 'b', 'c')),
            same: strArray(strEnum('ok')),
            widened: strArray({ type: 'string' }),
            stillOpen: strArray({ type: 'string' }),
          }),
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_ENUM_MEMBERS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('treats item enum values case-sensitively and reports only removals when both removing and adding', () => {
    const before = doc({
      '/orders': {
        patch: {
          requestBody: jsonBody({
            flags: strArray(strEnum('Open', 'open', 'legacy')),
          }),
        },
      },
    });
    const after = doc({
      '/orders': {
        patch: {
          requestBody: jsonBody({
            flags: strArray(strEnum('open', 'modern')),
          }),
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'narrowed-request-array-item-enum',
        path: '/orders',
        method: 'patch',
        property: 'flags',
        removedValues: ['Open', 'legacy'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('compares matching property names on different verbs independently', () => {
    const before = doc({
      '/orders': {
        post: {
          operationId: 'sameId',
          requestBody: jsonBody({ tags: strArray(strEnum('a', 'b')) }),
        },
        put: {
          operationId: 'sameId',
          requestBody: jsonBody({ tags: strArray(strEnum('a', 'b', 'c')) }),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          operationId: 'sameId',
          requestBody: jsonBody({ tags: strArray(strEnum('a', 'b')) }),
        },
        put: {
          operationId: 'sameId',
          requestBody: jsonBody({ tags: strArray(strEnum('b')) }),
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_ENUM_MEMBERS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'narrowed-request-array-item-enum',
          path: '/orders',
          method: 'put',
          property: 'tags',
          removedValues: ['a', 'c'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores changed scalar sibling enums and array length checks', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({
            status: strEnum('draft', 'open', 'closed'),
            count: { type: 'integer' },
            tags: strArray(strEnum('a', 'b'), { minItems: 1, maxItems: 10, uniqueItems: false }),
          }),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({
            status: strEnum('open'),
            count: { type: 'number' },
            tags: strArray(strEnum('a', 'b'), { minItems: 2, maxItems: 5, uniqueItems: true }),
          }),
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_ENUM_MEMBERS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('matches application/json case-insensitively and rejects ambiguous duplicate spellings', () => {
    const before = doc({
      '/a': {
        post: {
          requestBody: jsonBody(
            { kinds: strArray(strEnum('x', 'y')) },
            undefined,
            'Application/JSON',
          ),
        },
      },
    });
    const after = doc({
      '/a': {
        post: {
          requestBody: jsonBody({ kinds: strArray(strEnum('x')) }),
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'narrowed-request-array-item-enum',
        path: '/a',
        method: 'post',
        property: 'kinds',
        removedValues: ['y'],
        evidenceLevel: 'static_tool',
      },
    ]);
    const duplicate = doc({
      '/a': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: { type: 'object', properties: { kinds: strArray(strEnum('x')) } },
              },
              'APPLICATION/JSON': {
                schema: { type: 'object', properties: { kinds: strArray(strEnum('x')) } },
              },
            },
          },
        },
      },
    });
    expect(compare(duplicate, after)).toEqual(inconclusive);
    expect(compare(after, duplicate)).toEqual(inconclusive);
  });

  it('returns inconclusive for tuple schemas, unresolved references, composition, non-3.1 and unsupported items', () => {
    const valid = doc({
      '/a': { post: { requestBody: jsonBody({ tags: strArray(strEnum('a', 'b')) }) } },
    });
    for (const candidate of [
      // Tuple schemas
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({
              tags: { type: 'array', prefixItems: [{ type: 'string' }] },
            }),
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({
              tags: { type: 'array', items: [{ type: 'string' }, { type: 'string' }] },
            }),
          },
        },
      }),
      // Unresolved references at requestBody, schema, property and items levels
      doc({
        '/a': { post: { requestBody: { $ref: '#/components/requestBodies/Order' } } },
      }),
      doc({
        '/a': {
          post: {
            requestBody: {
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } },
            },
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ tags: { $ref: '#/components/schemas/Tags' } }),
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ tags: strArray({ $ref: '#/components/schemas/Tag' }) }),
          },
        },
      }),
      // Composition keywords
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ tags: { anyOf: [] } }),
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ tags: strArray({ oneOf: [] }) }),
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ tags: strArray({ not: { type: 'string' } }) }),
          },
        },
      }),
      // Non-string, multi-type, duplicate, empty and constrained items
      doc({
        '/a': { post: { requestBody: jsonBody({ tags: strArray({ type: 'integer' }) }) } },
      }),
      doc({
        '/a': {
          post: { requestBody: jsonBody({ tags: strArray({ type: ['string', 'null'] }) }) },
        },
      }),
      doc({
        '/a': { post: { requestBody: jsonBody({ tags: strArray(strEnum('a', 'b', 'a')) }) } },
      }),
      doc({
        '/a': { post: { requestBody: jsonBody({ tags: strArray(strEnum()) }) } },
      }),
      doc({
        '/a': {
          post: { requestBody: jsonBody({ tags: strArray({ type: 'string', format: 'uuid' }) }) },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({
              tags: strArray({ type: 'string', enum: ['a'], pattern: '^a$' }),
            }),
          },
        },
      }),
      doc({
        '/a': { post: { requestBody: jsonBody({ tags: { type: 'array' } }) } },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ tags: { type: ['array', 'null'], items: { type: 'string' } } }),
          },
        },
      }),
      // Non-3.1 OpenAPI versions
      doc({ '/a': { post: { requestBody: jsonBody({ tags: strArray(strEnum('a')) }) } } }, '3.0.3'),
      doc({ '/a': { post: { requestBody: jsonBody({ tags: strArray(strEnum('a')) }) } } }, '2.0'),
      // Invalid array length bounds
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ tags: strArray(strEnum('a'), { minItems: -1 }) }),
          },
        },
      }),
    ]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('produces deterministic output across reordered input and does not mutate inputs', () => {
    const beforeA = doc({
      '/z': {
        post: {
          requestBody: jsonBody({
            b: strArray(strEnum('2', '1')),
            a: strArray(strEnum('y', 'x')),
          }),
        },
        put: { requestBody: jsonBody({ c: strArray(strEnum('n', 'm')) }) },
      },
      '/a': {
        post: { requestBody: jsonBody({ state: strArray(strEnum('closed', 'open')) }) },
      },
    });
    const beforeB = doc({
      '/a': {
        post: { requestBody: jsonBody({ state: strArray(strEnum('open', 'closed')) }) },
      },
      '/z': {
        put: { requestBody: jsonBody({ c: strArray(strEnum('m', 'n')) }) },
        post: {
          requestBody: jsonBody({
            a: strArray(strEnum('x', 'y')),
            b: strArray(strEnum('1', '2')),
          }),
        },
      },
    });
    const after = doc({
      '/a': { post: { requestBody: jsonBody({ state: strArray(strEnum('open')) }) } },
      '/z': {
        post: {
          requestBody: jsonBody({ a: strArray(strEnum('x')), b: strArray(strEnum('1')) }),
        },
        put: { requestBody: jsonBody({ c: strArray(strEnum('m')) }) },
      },
    });
    const snapshot = structuredClone(beforeA);
    const resultA = compare(beforeA, after);
    const resultB = compare(beforeB, after);
    expect(resultA).toEqual(resultB);
    expect(beforeA).toEqual(snapshot);
    expect(resultA.diagnostics).toMatchObject([
      { path: '/a', method: 'post', property: 'state', removedValues: ['closed'] },
      { path: '/z', method: 'put', property: 'c', removedValues: ['n'] },
      { path: '/z', method: 'post', property: 'a', removedValues: ['y'] },
      { path: '/z', method: 'post', property: 'b', removedValues: ['2'] },
    ]);
  });

  it('ignores non-JSON bodies, missing bodies, removed operations and dropped/added properties', () => {
    const before = doc({
      '/gone': { post: { requestBody: jsonBody({ tags: strArray(strEnum('a', 'b')) }) } },
      '/kept': {
        post: {
          requestBody: jsonBody({
            dropped: strArray(strEnum('a', 'b')),
            retained: strArray(strEnum('a')),
          }),
        },
        put: {
          requestBody: { content: { 'text/plain': { schema: { type: 'string' } } } },
        },
        patch: {},
      },
    });
    const after = doc({
      '/kept': {
        post: {
          requestBody: jsonBody({
            retained: strArray(strEnum('a')),
            added: strArray(strEnum('x')),
          }),
        },
        put: {
          requestBody: { content: { 'text/plain': { schema: { type: 'string' } } } },
        },
        patch: { requestBody: jsonBody({ tags: strArray(strEnum('x')) }) },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_ENUM_MEMBERS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('enforces size limits, rejects cycles and does not echo descriptions or examples', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    const tooLong = 'x'.repeat(513);
    expect(() =>
      compare(
        doc({ '/a': { post: { requestBody: jsonBody({ tags: strArray(strEnum(tooLong)) }) } } }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');

    const tooManyItems = Array.from({ length: 1001 }, (_, i) => `v${i}`);
    expect(() =>
      compare(
        doc({
          '/a': {
            post: {
              requestBody: jsonBody({ tags: strArray({ type: 'string', enum: tooManyItems }) }),
            },
          },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');

    let deep: unknown = 'leaf';
    for (let i = 0; i < 13; i++) deep = { nested: deep };
    expect(() => compare(deep, doc({}))).toThrow('invalid or oversized input');

    const result = compare(
      doc({
        '/a': {
          post: {
            requestBody: {
              description: 'private desc',
              content: {
                'application/json': {
                  example: 'private sample',
                  schema: { type: 'object', properties: { tags: strArray(strEnum('a', 'b')) } },
                },
              },
            },
          },
        },
      }),
      doc({ '/a': { post: { requestBody: jsonBody({ tags: strArray(strEnum('a')) }) } } }),
    );
    expect(JSON.stringify(result)).not.toContain('private desc');
    expect(JSON.stringify(result)).not.toContain('private sample');
  });
});
