import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_ENUM_EXPANSION_VERSION,
  compareOpenApiResponseEnumExpansions,
} from '../src/openapi-response-enum-expansion.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });
const jsonResponse = (properties: Record<string, unknown>, extra?: Record<string, unknown>) => ({
  description: 'Response',
  content: {
    'application/json': {
      schema: {
        type: 'object',
        properties,
        ...extra,
      },
    },
  },
});
const strEnum = (...values: string[]) => ({ type: 'string', enum: values });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseEnumExpansions(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_ENUM_EXPANSION_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response enum expansion', () => {
  it('reports expanded inline string enums with sorted additions and counts', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({ status: strEnum('open', 'closed') }),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({ status: strEnum('open', 'pending', 'closed', 'archived') }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_ENUM_EXPANSION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'expanded-response-enum',
          path: '/orders',
          method: 'get',
          status: '200',
          property: 'status',
          addedValues: ['archived', 'pending'],
          addedCount: 2,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores narrowed sets, unchanged sets and pure order changes', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              narrowed: strEnum('a', 'b', 'c'),
              reordered: strEnum('z', 'a', 'm'),
              same: strEnum('ok'),
            }),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              narrowed: strEnum('a', 'c'),
              reordered: strEnum('m', 'z', 'a'),
              same: strEnum('ok'),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_ENUM_EXPANSION_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports only additions when an enum both drops and adds values', () => {
    const before = doc({
      '/orders': {
        post: {
          responses: {
            '201': jsonResponse({ state: strEnum('draft', 'submitted') }),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          responses: {
            '201': jsonResponse({ state: strEnum('draft', 'queued') }),
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'expanded-response-enum',
        path: '/orders',
        method: 'post',
        status: '201',
        property: 'state',
        addedValues: ['queued'],
        addedCount: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('compares equal property names independently across exact status codes', () => {
    const before = doc({
      '/orders': {
        post: {
          responses: {
            '200': jsonResponse({ status: strEnum('ok') }),
            '400': jsonResponse({ status: strEnum('bad_input') }),
            '409': jsonResponse({ status: strEnum('conflict') }),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          responses: {
            '200': jsonResponse({ status: strEnum('ok', 'partial') }),
            '400': jsonResponse({ status: strEnum('bad_input', 'missing_field') }),
            '409': jsonResponse({ status: strEnum('conflict') }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_ENUM_EXPANSION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'expanded-response-enum',
          path: '/orders',
          method: 'post',
          status: '200',
          property: 'status',
          addedValues: ['partial'],
          addedCount: 1,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'expanded-response-enum',
          path: '/orders',
          method: 'post',
          status: '400',
          property: 'status',
          addedValues: ['missing_field'],
          addedCount: 1,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('matches application/json case-insensitively and rejects duplicate spellings', () => {
    const before = doc({
      '/a': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              content: {
                'Application/JSON': {
                  schema: { type: 'object', properties: { kind: strEnum('x') } },
                },
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ kind: strEnum('x', 'y') }),
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'expanded-response-enum',
        path: '/a',
        method: 'get',
        status: '200',
        property: 'kind',
        addedValues: ['y'],
        addedCount: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
    const duplicate = doc({
      '/a': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { kind: strEnum('x') } },
                },
                'APPLICATION/JSON': {
                  schema: { type: 'object', properties: { kind: strEnum('x') } },
                },
              },
            },
          },
        },
      },
    });
    expect(compare(duplicate, after)).toEqual(inconclusive);
    expect(compare(after, duplicate)).toEqual(inconclusive);
  });

  it('ignores removed operations, removed statuses, removed properties and added properties', () => {
    const before = doc({
      '/gone': { get: { responses: { '200': jsonResponse({ s: strEnum('a') }) } } },
      '/kept': {
        get: {
          responses: {
            '200': jsonResponse({ dropped: strEnum('a'), retained: strEnum('a') }),
            '201': jsonResponse({ s: strEnum('a') }),
          },
        },
      },
    });
    const after = doc({
      '/kept': {
        get: {
          responses: {
            '200': jsonResponse({ retained: strEnum('a'), added: strEnum('x', 'y') }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_ENUM_EXPANSION_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('ignores responses without application/json content', () => {
    const before = doc({
      '/items': {
        delete: {
          responses: {
            '204': { description: 'No content' },
            '200': { description: 'OK', content: { 'text/plain': { schema: { type: 'string' } } } },
          },
        },
      },
    });
    const after = doc({
      '/items': {
        delete: {
          responses: {
            '204': { description: 'No content' },
            '200': { description: 'OK', content: { 'text/plain': { schema: { type: 'string' } } } },
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_ENUM_EXPANSION_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('returns inconclusive for duplicated enum choices', () => {
    const valid = doc({
      '/a': { get: { responses: { '200': jsonResponse({ s: strEnum('a') }) } } },
    });
    const duplicated = doc({
      '/a': { get: { responses: { '200': jsonResponse({ s: strEnum('a', 'b', 'a') }) } } },
    });
    expect(compare(valid, duplicated)).toEqual(inconclusive);
    expect(compare(duplicated, valid)).toEqual(inconclusive);
  });

  it('returns inconclusive for unsupported references and ambiguous shapes', () => {
    const valid = doc({
      '/a': { get: { responses: { '200': jsonResponse({ status: strEnum('a') }) } } },
    });
    for (const candidate of [
      // $ref at response, schema, and property levels
      doc({
        '/a': { get: { responses: { '200': { $ref: '#/components/responses/Ok' } } } },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: { 'application/json': { schema: { $ref: '#/components/schemas/Body' } } },
              },
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ status: { $ref: '#/components/schemas/Status' } }),
            },
          },
        },
      }),
      // Absent enum metadata on a retained property
      doc({
        '/a': { get: { responses: { '200': jsonResponse({ status: { type: 'string' } }) } } },
      }),
      // Empty enum, non-string enum, missing type, extra keyword on enum schema
      doc({ '/a': { get: { responses: { '200': jsonResponse({ status: strEnum() }) } } } }),
      doc({
        '/a': {
          get: {
            responses: { '200': jsonResponse({ status: { type: 'string', enum: ['a', 1] } }) },
          },
        },
      }),
      doc({ '/a': { get: { responses: { '200': jsonResponse({ status: { enum: ['a'] } }) } } } }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ status: { type: 'string', enum: ['a'], nullable: true } }),
            },
          },
        },
      }),
      // Composition schemas and non-object top-level schemas
      doc({
        '/a': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: { 'application/json': { schema: { oneOf: [] } } },
              },
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: { 'application/json': { schema: { type: 'array', items: {} } } },
              },
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ status: strEnum('a') }, { allOf: [] }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ status: strEnum('a') }, { additionalProperties: {} }),
            },
          },
        },
      }),
      // Missing schema on application/json
      doc({
        '/a': {
          get: {
            responses: { '200': { description: 'OK', content: { 'application/json': {} } } },
          },
        },
      }),
      // Non-exact status keys
      doc({
        '/a': { get: { responses: { default: jsonResponse({ status: strEnum('a') }) } } },
      }),
      doc({
        '/a': { get: { responses: { '2XX': jsonResponse({ status: strEnum('a') }) } } },
      }),
    ]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('produces deterministic output across reordered maps and does not mutate inputs', () => {
    const beforeA = doc({
      '/z': {
        post: {
          responses: {
            '201': jsonResponse({ b: strEnum('1'), a: strEnum('x') }),
            '200': jsonResponse({ a: strEnum('m') }),
          },
        },
      },
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ state: strEnum('open') }),
          },
        },
      },
    });
    const beforeB = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ state: strEnum('open') }),
          },
        },
      },
      '/z': {
        post: {
          responses: {
            '200': jsonResponse({ a: strEnum('m') }),
            '201': jsonResponse({ a: strEnum('x'), b: strEnum('1') }),
          },
        },
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ state: strEnum('closed', 'open') }),
          },
        },
      },
      '/z': {
        post: {
          responses: {
            '200': jsonResponse({ a: strEnum('n', 'm') }),
            '201': jsonResponse({ b: strEnum('2', '1'), a: strEnum('y', 'x') }),
          },
        },
      },
    });
    const snapshot = structuredClone(beforeA);
    const resultA = compare(beforeA, after);
    const resultB = compare(beforeB, after);
    expect(resultA).toEqual(resultB);
    expect(beforeA).toEqual(snapshot);
    expect(resultA.diagnostics).toMatchObject([
      {
        path: '/a',
        method: 'get',
        status: '200',
        property: 'state',
        addedValues: ['closed'],
        addedCount: 1,
      },
      {
        path: '/z',
        method: 'post',
        status: '200',
        property: 'a',
        addedValues: ['n'],
        addedCount: 1,
      },
      {
        path: '/z',
        method: 'post',
        status: '201',
        property: 'a',
        addedValues: ['y'],
        addedCount: 1,
      },
      {
        path: '/z',
        method: 'post',
        status: '201',
        property: 'b',
        addedValues: ['2'],
        addedCount: 1,
      },
    ]);
  });

  it('allows required string arrays and boolean additionalProperties on object schemas', () => {
    const before = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse(
              { status: strEnum('a') },
              { required: ['status'], additionalProperties: false },
            ),
          },
        },
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse(
              { status: strEnum('a', 'b') },
              { required: ['status'], additionalProperties: false },
            ),
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'expanded-response-enum',
        path: '/a',
        method: 'get',
        status: '200',
        property: 'status',
        addedValues: ['b'],
        addedCount: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not echo examples or unsupported data and bounds input graphs', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    const tooLong = 'x'.repeat(513);
    expect(() =>
      compare(
        doc({
          '/a': { get: { responses: { '200': jsonResponse({ status: strEnum(tooLong) }) } } },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');

    const result = compare(
      doc({
        '/a': {
          get: {
            responses: {
              '200': {
                description: 'private desc',
                content: {
                  'application/json': {
                    example: 'private sample',
                    schema: { type: 'object', properties: { status: strEnum('a') } },
                  },
                },
              },
            },
          },
        },
      }),
      doc({
        '/a': { get: { responses: { '200': jsonResponse({ status: strEnum('a', 'b') }) } } },
      }),
    );
    expect(JSON.stringify(result)).not.toContain('private desc');
    expect(JSON.stringify(result)).not.toContain('private sample');
  });

  it('accepts OpenAPI 3.1.x documents and depth 12 inline enums', () => {
    const before = doc(
      { '/a': { get: { responses: { '200': jsonResponse({ s: strEnum('one') }) } } } },
      '3.1.0',
    );
    const after = doc(
      { '/a': { get: { responses: { '200': jsonResponse({ s: strEnum('one', 'two') }) } } } },
      '3.1.0',
    );
    expect(compare(before, after).status).toBe('complete');
    expect(compare(before, after).diagnostics).toHaveLength(1);
  });
});
