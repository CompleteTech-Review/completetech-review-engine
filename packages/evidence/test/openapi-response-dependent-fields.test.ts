import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_DEPENDENT_FIELDS_VERSION,
  compareOpenApiResponseDependentFields,
} from '../src/openapi-response-dependent-fields.js';

const doc = (paths: unknown, openapi = '3.1.0') => ({ openapi, paths });
const schema = (
  properties: Record<string, unknown>,
  options: { required?: string[]; dependentRequired?: Record<string, unknown> } = {},
) => ({
  type: 'object',
  properties,
  ...(options.required === undefined ? {} : { required: options.required }),
  ...(options.dependentRequired === undefined
    ? {}
    : { dependentRequired: options.dependentRequired }),
});
const response = (
  properties: Record<string, unknown>,
  options: { required?: string[]; dependentRequired?: Record<string, unknown> } = {},
) => ({
  description: 'OK',
  content: { 'application/json': { schema: schema(properties, options) } },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseDependentFields(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_DEPENDENT_FIELDS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI 3.1 response dependentRequired comparison', () => {
  it('reports lost trigger and companion pairs for retained object properties', () => {
    const before = doc({
      '/payments': {
        post: {
          responses: {
            '200': response(
              {
                card: { type: 'string' },
                expiry: { type: 'string' },
                cvv: { type: 'string' },
              },
              { dependentRequired: { card: ['cvv', 'expiry'] } },
            ),
          },
        },
      },
    });
    const after = doc({
      '/payments': {
        post: {
          responses: {
            '200': response(
              {
                card: { type: 'string' },
                expiry: { type: 'string' },
                cvv: { type: 'string' },
              },
              { dependentRequired: { card: ['expiry'] } },
            ),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_DEPENDENT_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-dependent-required-response-property',
          path: '/payments',
          method: 'post',
          status: '200',
          trigger: 'card',
          field: 'cvv',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports all pairs when the entire dependentRequired keyword is deleted', () => {
    const before = doc({
      '/payments': {
        post: {
          responses: {
            '200': response(
              { a: { type: 'string' }, b: { type: 'string' }, c: { type: 'string' } },
              { dependentRequired: { a: ['c', 'b'] } },
            ),
          },
        },
      },
    });
    const after = doc({
      '/payments': {
        post: {
          responses: {
            '200': response({
              a: { type: 'string' },
              b: { type: 'string' },
              c: { type: 'string' },
            }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_DEPENDENT_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-dependent-required-response-property',
          path: '/payments',
          method: 'post',
          status: '200',
          trigger: 'a',
          field: 'b',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-dependent-required-response-property',
          path: '/payments',
          method: 'post',
          status: '200',
          trigger: 'a',
          field: 'c',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports lost pairs when a trigger list is emptied to an empty array', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response(
              { a: { type: 'string' }, b: { type: 'string' } },
              { dependentRequired: { a: ['b'] } },
            ),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': response(
              { a: { type: 'string' }, b: { type: 'string' } },
              { dependentRequired: { a: [] } },
            ),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'removed-dependent-required-response-property',
        path: '/items',
        method: 'get',
        status: '200',
        trigger: 'a',
        field: 'b',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('excludes companions that became unconditionally required', () => {
    const before = doc({
      '/orders': {
        post: {
          responses: {
            '201': response(
              {
                discount: { type: 'string' },
                reason: { type: 'string' },
                approvedBy: { type: 'string' },
              },
              { dependentRequired: { discount: ['reason', 'approvedBy'] } },
            ),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          responses: {
            '201': response(
              {
                discount: { type: 'string' },
                reason: { type: 'string' },
                approvedBy: { type: 'string' },
              },
              { required: ['reason'] },
            ),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_DEPENDENT_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-dependent-required-response-property',
          path: '/orders',
          method: 'post',
          status: '201',
          trigger: 'discount',
          field: 'approvedBy',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores reordered lists and stronger requirements', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response(
              {
                a: { type: 'string' },
                b: { type: 'string' },
                c: { type: 'string' },
                d: { type: 'string' },
              },
              { dependentRequired: { a: ['c', 'b'] } },
            ),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': response(
              {
                a: { type: 'string' },
                b: { type: 'string' },
                c: { type: 'string' },
                d: { type: 'string' },
              },
              { required: ['d'], dependentRequired: { a: ['b', 'c', 'd'] } },
            ),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_DEPENDENT_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('ignores identical schemas moved under a different status code', () => {
    const payload = response(
      { a: { type: 'string' }, b: { type: 'string' } },
      { dependentRequired: { a: ['b'] } },
    );
    const before = doc({ '/items': { get: { responses: { '200': payload } } } });
    const after = doc({ '/items': { get: { responses: { '201': payload } } } });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_DEPENDENT_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('handles changed triggers both when the old trigger is retained and when removed', () => {
    const beforeRetained = doc({
      '/items': {
        get: {
          responses: {
            '200': response(
              { old: { type: 'string' }, next: { type: 'string' }, pair: { type: 'string' } },
              { dependentRequired: { old: ['pair'] } },
            ),
          },
        },
      },
    });
    const afterRetained = doc({
      '/items': {
        get: {
          responses: {
            '200': response(
              { old: { type: 'string' }, next: { type: 'string' }, pair: { type: 'string' } },
              { dependentRequired: { next: ['pair'] } },
            ),
          },
        },
      },
    });
    expect(compare(beforeRetained, afterRetained).diagnostics).toEqual([
      {
        code: 'removed-dependent-required-response-property',
        path: '/items',
        method: 'get',
        status: '200',
        trigger: 'old',
        field: 'pair',
        evidenceLevel: 'static_tool',
      },
    ]);

    const afterRemoved = doc({
      '/items': {
        get: {
          responses: {
            '200': response(
              { next: { type: 'string' }, pair: { type: 'string' } },
              { dependentRequired: { next: ['pair'] } },
            ),
          },
        },
      },
    });
    expect(compare(beforeRetained, afterRemoved)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_DEPENDENT_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('is deterministic when paths, methods, statuses, triggers and companions are reordered', () => {
    const beforeA = doc({
      '/z': {
        post: {
          responses: {
            '201': response(
              { x: {}, y: {}, z: {} },
              { dependentRequired: { z: ['y', 'x'], x: ['z'] } },
            ),
          },
        },
      },
      '/a': {
        get: {
          responses: {
            '200': response(
              { a: {}, b: {}, c: {} },
              { dependentRequired: { b: ['c', 'a'], a: ['b'] } },
            ),
          },
        },
      },
    });
    const beforeB = doc({
      '/a': {
        get: {
          responses: {
            '200': response(
              { c: {}, b: {}, a: {} },
              { dependentRequired: { a: ['b'], b: ['a', 'c'] } },
            ),
          },
        },
      },
      '/z': {
        post: {
          responses: {
            '201': response(
              { z: {}, y: {}, x: {} },
              { dependentRequired: { x: ['z'], z: ['x', 'y'] } },
            ),
          },
        },
      },
    });
    const after = doc({
      '/z': { post: { responses: { '201': response({ x: {}, y: {}, z: {} }) } } },
      '/a': { get: { responses: { '200': response({ a: {}, b: {}, c: {} }) } } },
    });

    const first = compare(beforeA, after);
    const second = compare(beforeB, after);
    expect(first).toEqual(second);
    expect(first.diagnostics).toMatchObject([
      { path: '/a', method: 'get', status: '200', trigger: 'a', field: 'b' },
      { path: '/a', method: 'get', status: '200', trigger: 'b', field: 'a' },
      { path: '/a', method: 'get', status: '200', trigger: 'b', field: 'c' },
      { path: '/z', method: 'post', status: '201', trigger: 'x', field: 'z' },
      { path: '/z', method: 'post', status: '201', trigger: 'z', field: 'x' },
      { path: '/z', method: 'post', status: '201', trigger: 'z', field: 'y' },
    ]);
  });

  it('marks non-3.1 OpenAPI versions inconclusive', () => {
    const valid = doc({ '/a': { get: { responses: { '200': response({ a: {} }) } } } });
    const oldVersion = doc(
      { '/a': { get: { responses: { '200': response({ a: {} }) } } } },
      '3.0.3',
    );

    expect(compare(valid, oldVersion)).toEqual(inconclusive);
    expect(compare(oldVersion, valid)).toEqual(inconclusive);
  });

  it('marks malformed lists, composition, unresolved references and ambiguous removals inconclusive', () => {
    const valid = doc({
      '/a': {
        get: {
          responses: {
            '200': response(
              { a: { type: 'string' }, b: { type: 'string' } },
              { dependentRequired: { a: ['b'] } },
            ),
          },
        },
      },
    });
    const cases = [
      // Malformed dependentRequired container or list
      doc({
        '/a': {
          get: {
            responses: {
              '200': response({ a: {}, b: {} }, { dependentRequired: ['a'] as never }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': response({ a: {}, b: {} }, { dependentRequired: { a: 'b' } }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': response({ a: {}, b: {} }, { dependentRequired: { a: [1] } }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': response({ a: {}, b: {} }, { dependentRequired: { a: ['b', 'b'] } }),
            },
          },
        },
      }),
      // Trigger or companion absent from properties
      doc({
        '/a': {
          get: {
            responses: {
              '200': response({ a: {}, b: {} }, { dependentRequired: { missing: ['b'] } }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': response({ a: {}, b: {} }, { dependentRequired: { a: ['missing'] } }),
            },
          },
        },
      }),
      // Composition keywords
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
      // Unresolved references
      doc({
        '/a': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: { 'application/json': { schema: { $ref: '#/components/schemas/Item' } } },
              },
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': response({ a: { $ref: '#/x' }, b: {} }, { dependentRequired: { a: ['b'] } }),
            },
          },
        },
      }),
      // Duplicate case-insensitive JSON media types
      doc({
        '/a': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': { schema: schema({ a: {} }) },
                  'APPLICATION/JSON': { schema: schema({ b: {} }) },
                },
              },
            },
          },
        },
      }),
    ];

    for (const candidate of cases) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }

    // Ambiguous removal: retained JSON media entry drops its schema
    const missingSchema = doc({
      '/a': {
        get: {
          responses: {
            '200': { description: 'OK', content: { 'application/json': {} } },
          },
        },
      },
    });
    expect(compare(valid, missingSchema)).toEqual(inconclusive);
  });

  it('rejects cyclic and oversized inputs without mutating or leaking examples', () => {
    const before = doc({
      '/a': {
        get: {
          responses: {
            '200': response({ a: {}, b: {} }, { dependentRequired: { a: ['b'] } }),
          },
        },
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: schema({ a: {}, b: {} }),
                  example: 'private sample',
                },
              },
            },
          },
        },
      },
    });
    const result = compare(before, after);
    expect(result.status).toBe('complete');
    expect(JSON.stringify(result)).not.toContain('private sample');

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
  });

  it('marks output inconclusive when diagnostics exceed the output bound', () => {
    const properties: Record<string, unknown> = {};
    const dependentRequired: Record<string, string[]> = {};
    for (let i = 0; i < 33; i++) {
      properties[`p${i}`] = { type: 'string' };
    }
    for (let i = 0; i < 32; i++) {
      dependentRequired[`p${i}`] = Array.from({ length: 32 }, (_, j) => `p${j}`);
    }
    const before = doc({
      '/big': {
        get: {
          responses: {
            '200': response(properties, { dependentRequired }),
          },
        },
      },
    });
    const after = doc({
      '/big': {
        get: {
          responses: {
            '200': response(properties),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual(inconclusive);
  });
});
