import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_MEDIA_SCHEMA_VERSION,
  compareOpenApiResponseMediaSchemas,
} from '../src/openapi-response-media-schema.js';

const doc = (paths: unknown, openapi = '3.1.0') => ({ openapi, paths });
const response = (content: Record<string, unknown>, description = 'OK') => ({
  description,
  content,
});
const jsonMedia = (schema: unknown, extra: Record<string, unknown> = {}) => ({
  'application/json': { schema, ...extra },
});
const obj = (properties: Record<string, unknown> = {}) => ({ type: 'object', properties });
const arr = (items: unknown, extra: Record<string, unknown> = {}) => ({
  type: 'array',
  items,
  ...extra,
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseMediaSchemas(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_MEDIA_SCHEMA_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI 3.1 response media schema shape comparison', () => {
  it('detects object-to-array and array-to-object changes on retained JSON media types', () => {
    const before = doc({
      '/items': {
        get: { responses: { '200': response(jsonMedia(obj({ id: { type: 'string' } }))) } },
        post: { responses: { '201': response(jsonMedia(arr({ type: 'string' }))) } },
      },
    });
    const after = doc({
      '/items': {
        get: { responses: { '200': response(jsonMedia(arr({ type: 'string' }))) } },
        post: { responses: { '201': response(jsonMedia(obj({ id: { type: 'string' } }))) } },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_MEDIA_SCHEMA_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-response-media-shape',
          path: '/items',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          beforeShape: 'object',
          afterShape: 'array',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-response-media-shape',
          path: '/items',
          method: 'post',
          status: '201',
          mediaType: 'application/json',
          beforeShape: 'array',
          afterShape: 'object',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('detects homogeneous array item primitive type changes and ignores constraint-only changes', () => {
    const before = doc({
      '/tags': {
        get: {
          responses: {
            '200': response(jsonMedia(arr({ type: 'string', minLength: 1, maxLength: 32 }))),
          },
        },
      },
      '/scores': {
        get: {
          responses: {
            '200': response(jsonMedia(arr({ type: 'integer', minimum: 0, maximum: 100 }))),
          },
        },
      },
    });
    const after = doc({
      '/tags': {
        get: {
          responses: {
            '200': response(jsonMedia(arr({ type: 'string', minLength: 2, pattern: '^[a-z]+$' }))),
          },
        },
      },
      '/scores': {
        get: {
          responses: {
            '200': response(jsonMedia(arr({ type: 'number', minimum: 0 }))),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_MEDIA_SCHEMA_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-response-array-item-type',
          path: '/scores',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          beforeItemType: 'integer',
          afterItemType: 'number',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports no diagnostic for an unchanged top-level object with changed child fields', () => {
    const before = doc({
      '/users': {
        get: {
          responses: {
            '200': response(
              jsonMedia({
                type: 'object',
                required: ['id', 'email'],
                properties: {
                  id: { type: 'string' },
                  email: { type: 'string' },
                },
              }),
            ),
          },
        },
      },
    });
    const after = doc({
      '/users': {
        get: {
          responses: {
            '200': response(
              jsonMedia({
                type: 'object',
                required: ['id'],
                properties: {
                  id: { type: 'integer' },
                  displayName: { type: 'string' },
                },
              }),
            ),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_MEDIA_SCHEMA_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('preserves status identity when shapes are swapped across two success statuses', () => {
    const before = doc({
      '/orders': {
        post: {
          responses: {
            '200': response(jsonMedia(obj({ id: { type: 'string' } }))),
            '201': response(jsonMedia(arr({ type: 'integer' }))),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          responses: {
            '200': response(jsonMedia(arr({ type: 'integer' }))),
            '201': response(jsonMedia(obj({ id: { type: 'string' } }))),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_MEDIA_SCHEMA_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-response-media-shape',
          path: '/orders',
          method: 'post',
          status: '200',
          mediaType: 'application/json',
          beforeShape: 'object',
          afterShape: 'array',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-response-media-shape',
          path: '/orders',
          method: 'post',
          status: '201',
          mediaType: 'application/json',
          beforeShape: 'array',
          afterShape: 'object',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('compares error responses and +json media types while preserving exact media identity', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'application/json': { schema: obj({ id: { type: 'string' } }) },
              'text/plain': { schema: { type: 'string' } },
            }),
            '400': response(
              { 'application/problem+json': { schema: obj({ title: { type: 'string' } }) } },
              'Bad Request',
            ),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'application/json': { schema: obj({ id: { type: 'string' } }) },
              'text/plain': { schema: { type: 'integer' } },
            }),
            '400': response(
              { 'application/problem+json': { schema: arr({ type: 'string' }) } },
              'Bad Request',
            ),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_MEDIA_SCHEMA_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-response-media-shape',
          path: '/items',
          method: 'get',
          status: '400',
          mediaType: 'application/problem+json',
          beforeShape: 'object',
          afterShape: 'array',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('does not duplicate removed operations, statuses or media types', () => {
    const before = doc({
      '/removed': {
        get: { responses: { '200': response(jsonMedia(obj())) } },
      },
      '/kept': {
        get: {
          responses: {
            '200': response({
              'application/json': { schema: obj() },
              'application/vnd.api+json': { schema: arr({ type: 'boolean' }) },
            }),
            '204': response(jsonMedia(obj())),
          },
        },
      },
    });
    const after = doc({
      '/kept': {
        get: {
          responses: {
            '200': response({
              'application/json': { schema: obj() },
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_MEDIA_SCHEMA_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('is inconclusive for missing schemas, ambiguous unions, unresolved references and non-3.1 specs', () => {
    const valid = doc({
      '/items': { get: { responses: { '200': response(jsonMedia(obj())) } } },
    });
    for (const candidate of [
      doc({ '/items': { get: { responses: { '200': response(jsonMedia(obj())) } } } }, '3.0.3'),
      doc({ '/items': { get: { responses: { '200': response({ 'application/json': {} }) } } } }),
      doc({
        '/items': {
          get: {
            responses: {
              '200': response(jsonMedia({ $ref: '#/components/schemas/Item' })),
            },
          },
        },
      }),
      doc({
        '/items': {
          get: {
            responses: {
              '200': response(jsonMedia({ oneOf: [obj(), arr({ type: 'string' })] })),
            },
          },
        },
      }),
      doc({
        '/items': {
          get: {
            responses: {
              '200': response(jsonMedia({ anyOf: [obj(), arr({ type: 'string' })] })),
            },
          },
        },
      }),
      doc({
        '/items': {
          get: {
            responses: {
              '200': response(jsonMedia({ allOf: [obj()] })),
            },
          },
        },
      }),
      doc({
        '/items': {
          get: {
            responses: {
              '200': response(jsonMedia({ type: ['object', 'null'] })),
            },
          },
        },
      }),
      doc({
        '/items': {
          get: {
            responses: {
              '200': response(jsonMedia(arr({ oneOf: [{ type: 'string' }, { type: 'number' }] }))),
            },
          },
        },
      }),
      doc({
        '/items': {
          get: {
            responses: {
              '200': response(jsonMedia(arr({ $ref: '#/components/schemas/Tag' }))),
            },
          },
        },
      }),
      doc({
        '/items': {
          get: {
            responses: {
              '200': response(jsonMedia({ type: 'array', prefixItems: [{ type: 'string' }] })),
            },
          },
        },
      }),
      doc({
        '/items': {
          get: {
            responses: {
              '200': response(jsonMedia(arr({ type: 'object' }))),
            },
          },
        },
      }),
    ]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('rejects ambiguous media identities and preserves exact path/method casing', () => {
    const valid = doc({
      '/items': { get: { responses: { '200': response(jsonMedia(obj())) } } },
    });
    const upperMedia = doc({
      '/items': {
        get: {
          responses: {
            '200': response({ 'Application/JSON': { schema: arr({ type: 'string' }) } }),
          },
        },
      },
    });
    expect(compare(valid, upperMedia).diagnostics).toEqual([
      {
        code: 'changed-response-media-shape',
        path: '/items',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        beforeShape: 'object',
        afterShape: 'array',
        evidenceLevel: 'static_tool',
      },
    ]);

    for (const types of [
      {
        'application/json': { schema: obj() },
        'APPLICATION/JSON': { schema: obj() },
      },
      { 'application/*': { schema: obj() } },
      { '*/*': { schema: obj() } },
      { 'application/json; charset=utf-8': { schema: obj() } },
    ]) {
      expect(
        compare(doc({ '/items': { get: { responses: { '200': response(types) } } } }), valid),
      ).toEqual(inconclusive);
    }
  });

  it('is deterministic across reordered paths, methods, statuses and media maps', () => {
    const beforeA = doc({
      '/z': {
        post: {
          responses: {
            '400': response({
              'application/problem+json': { schema: obj() },
              'application/json': { schema: arr({ type: 'string' }) },
            }),
            '201': response(jsonMedia(obj())),
          },
        },
      },
      '/a': {
        get: {
          responses: {
            '200': response(jsonMedia(arr({ type: 'boolean' }))),
          },
        },
      },
    });
    const beforeB = doc({
      '/a': {
        get: {
          responses: {
            '200': response(jsonMedia(arr({ type: 'boolean' }))),
          },
        },
      },
      '/z': {
        post: {
          responses: {
            '201': response(jsonMedia(obj())),
            '400': response({
              'application/json': { schema: arr({ type: 'string' }) },
              'application/problem+json': { schema: obj() },
            }),
          },
        },
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': response(jsonMedia(arr({ type: 'string' }))),
          },
        },
      },
      '/z': {
        post: {
          responses: {
            '201': response(jsonMedia(arr({ type: 'integer' }))),
            '400': response({
              'application/json': { schema: obj() },
              'application/problem+json': { schema: arr({ type: 'number' }) },
            }),
          },
        },
      },
    });
    expect(compare(beforeA, after)).toEqual(compare(beforeB, after));
    expect(compare(beforeA, after).diagnostics).toMatchObject([
      { path: '/a', method: 'get', status: '200', mediaType: 'application/json' },
      { path: '/z', method: 'post', status: '201', mediaType: 'application/json' },
      { path: '/z', method: 'post', status: '400', mediaType: 'application/json' },
      { path: '/z', method: 'post', status: '400', mediaType: 'application/problem+json' },
    ]);
  });

  it('bounds decoded inputs, rejects cycles and oversized strings, and does not echo examples', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    const longString = 'a'.repeat(513);
    expect(() =>
      compare(
        doc({
          '/a': {
            get: {
              responses: {
                '200': response(jsonMedia(obj(), { example: longString })),
              },
            },
          },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');

    const tooManyKeys: Record<string, unknown> = {};
    for (let i = 0; i < 1001; i += 1) tooManyKeys[`k${i}`] = { type: 'string' };
    expect(() =>
      compare(
        doc({
          '/a': { get: { responses: { '200': response(jsonMedia(obj(tooManyKeys))) } } },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');

    const result = compare(
      doc({
        '/a': {
          get: {
            responses: {
              '200': response(jsonMedia(obj(), { example: 'synthetic-private-marker' })),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: { '200': response(jsonMedia(arr({ type: 'string' }))) },
          },
        },
      }),
    );
    expect(JSON.stringify(result)).not.toContain('synthetic-private-marker');
  });
});
