import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_PROPERTIES_VERSION,
  compareOpenApiResponseProperties,
} from '../src/openapi-response-properties.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const schema = (properties: Record<string, unknown>, required: string[]) => ({
  type: 'object',
  properties,
  required,
});
const response = (properties: Record<string, unknown>, required: string[]) => ({
  description: 'OK',
  content: { 'application/json': { schema: schema(properties, required) } },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseProperties(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_PROPERTIES_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI required response properties', () => {
  it('reports removed or optional required fields per surviving success status', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response({ id: { type: 'string' }, name: { type: 'string' } }, ['id', 'name']),
            '201': response({ id: { type: 'string' }, token: { type: 'string' } }, ['id', 'token']),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': response({ extra: { type: 'boolean' }, name: { type: 'string' } }, [
              'name',
              'extra',
            ]),
            '201': response({ id: { type: 'string' } }, ['id']),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_PROPERTIES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-required-response-property',
          path: '/items',
          method: 'get',
          status: '200',
          field: 'id',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-required-response-property',
          path: '/items',
          method: 'get',
          status: '201',
          field: 'token',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores added properties, stable fields and statuses or media types absent on either side', () => {
    const before = doc({
      '/a': {
        get: { responses: { '200': response({ id: {} }, ['id']), '201': response({}, []) } },
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': response({ id: {}, added: {} }, ['id', 'added']),
            '202': response({}, []),
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('reports old required fields when a retained JSON response loses its schema', () => {
    const before = doc({
      '/items': { get: { responses: { '200': response({ id: { type: 'string' } }, ['id']) } } },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': { description: 'OK', content: { 'application/json': {} } },
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_PROPERTIES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-required-response-property',
          path: '/items',
          method: 'get',
          status: '200',
          field: 'id',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('makes duplicate case-insensitive JSON media types inconclusive on either side', () => {
    const single = doc({
      '/items': { get: { responses: { '200': response({ id: {} }, ['id']) } } },
    });
    const duplicateMediaResponse = (reverse: boolean) => {
      const entries = [
        ['application/json', { schema: schema({ id: {} }, ['id']) }],
        ['APPLICATION/JSON', { schema: schema({ name: {} }, ['name']) }],
      ] as const;
      return {
        '/items': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: Object.fromEntries(reverse ? [...entries].reverse() : entries),
              },
            },
          },
        },
      };
    };

    for (const reverse of [false, true]) {
      const ambiguous = doc(duplicateMediaResponse(reverse));
      expect(compare(single, ambiguous)).toEqual(inconclusive);
      expect(compare(ambiguous, single)).toEqual(inconclusive);
    }
  });

  it('is deterministic when paths, methods, statuses and properties are reordered', () => {
    const beforeA = doc({
      '/z': { post: { responses: { '201': response({ z: {}, a: {} }, ['z', 'a']) } } },
      '/a': { get: { responses: { '200': response({ b: {}, a: {} }, ['b', 'a']) } } },
    });
    const beforeB = doc({
      '/a': { get: { responses: { '200': response({ a: {}, b: {} }, ['a', 'b']) } } },
      '/z': { post: { responses: { '201': response({ a: {}, z: {} }, ['a', 'z']) } } },
    });
    const after = doc({
      '/z': { post: { responses: { '201': response({}, []) } } },
      '/a': { get: { responses: { '200': response({}, []) } } },
    });
    expect(compare(beforeA, after)).toEqual(compare(beforeB, after));
    expect(compare(beforeA, after).diagnostics).toMatchObject([
      { path: '/a', status: '200', field: 'a' },
      { path: '/a', status: '200', field: 'b' },
      { path: '/z', status: '201', field: 'a' },
      { path: '/z', status: '201', field: 'z' },
    ]);
  });

  it('makes the whole comparison inconclusive for malformed later operations or ambiguous schemas', () => {
    const valid = doc({ '/a': { get: { responses: { '200': response({ id: {} }, ['id']) } } } });
    const cases = [
      doc({
        '/a': { get: { responses: { '200': response({ id: {} }, ['id']) } } },
        '/z': { post: { responses: { '200': response({ id: {} }, ['missing']) } } },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: { 'application/json': { schema: { allOf: [] } } },
              },
            },
          },
        },
      }),
      doc({ '/a': { get: { responses: { '200': response({ id: { $ref: '#/x' } }, ['id']) } } } }),
      doc({ '/a': { get: { responses: { '200': response({ id: {} }, ['id', 'id']) } } } }),
      doc({ '/a': { get: { responses: { '200': response({ id: {} }, ['unknown']) } } } }),
    ];
    for (const candidate of cases) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('accepts bounded primitive examples and never returns them', () => {
    const before = doc({
      '/a': {
        get: { responses: { '200': response({ id: {} }, ['id']) } },
      },
    });
    for (const example of ['private sample', null, 3, true]) {
      const after = doc({
        '/a': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: { 'application/json': { schema: schema({}, []), example } },
              },
            },
          },
        },
      });
      const result = compare(before, after);
      expect(result).toMatchObject({
        status: 'complete',
        diagnostics: [
          {
            code: 'removed-required-response-property',
            path: '/a',
            method: 'get',
            status: '200',
            field: 'id',
            evidenceLevel: 'static_tool',
          },
        ],
      });
      expect(JSON.stringify(result)).not.toContain('private sample');
    }
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
  });
});
