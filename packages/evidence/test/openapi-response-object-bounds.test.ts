import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_OBJECT_BOUNDS_VERSION,
  compareOpenApiResponseObjectBounds,
} from '../src/openapi-response-object-bounds.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });

const response = (content: Record<string, unknown>, description = 'Response') => ({
  description,
  content,
});

const jsonResponse = (schema: Record<string, unknown>, mediaType = 'application/json') =>
  response({ [mediaType]: { schema } });

const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseObjectBounds(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_OBJECT_BOUNDS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response object bounds', () => {
  it('reports lowered minProperties including lowering to implicit default zero', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              minProperties: 2,
              maxProperties: 5,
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
              type: 'object',
              maxProperties: 5,
            }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_OBJECT_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'relaxed-response-object-bounds',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          objectPath: [],
          reasons: ['lowered-min-properties'],
          before: { minProperties: 2, maxProperties: 5 },
          after: { minProperties: 0, maxProperties: 5 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports raised and removed maxProperties and distinguishes absent from zero', () => {
    const before = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              maxProperties: 0,
            }),
          },
        },
      },
      '/b': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              minProperties: 1,
              maxProperties: 3,
            }),
          },
        },
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
            }),
          },
        },
      },
      '/b': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              minProperties: 1,
              maxProperties: 4,
            }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_OBJECT_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'relaxed-response-object-bounds',
          path: '/a',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          objectPath: [],
          reasons: ['removed-max-properties'],
          before: { minProperties: 0, maxProperties: 0 },
          after: { minProperties: 0, maxProperties: null },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'relaxed-response-object-bounds',
          path: '/b',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          objectPath: [],
          reasons: ['raised-max-properties'],
          before: { minProperties: 1, maxProperties: 3 },
          after: { minProperties: 1, maxProperties: 4 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports both reasons when minProperties is lowered and maxProperties is raised', () => {
    const before = doc({
      '/items': {
        post: {
          responses: {
            '201': jsonResponse({
              type: 'object',
              minProperties: 2,
              maxProperties: 4,
            }),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        post: {
          responses: {
            '201': jsonResponse({
              type: 'object',
              minProperties: 1,
              maxProperties: 8,
            }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_OBJECT_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'relaxed-response-object-bounds',
          path: '/items',
          method: 'post',
          status: '201',
          mediaType: 'application/json',
          objectPath: [],
          reasons: ['lowered-min-properties', 'raised-max-properties'],
          before: { minProperties: 2, maxProperties: 4 },
          after: { minProperties: 1, maxProperties: 8 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores narrowing only, unchanged bounds, and absent-to-zero tightening', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              minProperties: 1,
              properties: {
                tightened: {
                  type: 'object',
                  minProperties: 0,
                  maxProperties: 5,
                },
                cappedZero: {
                  type: 'object',
                },
                same: {
                  type: 'object',
                  minProperties: 2,
                  maxProperties: 2,
                },
              },
            }),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              minProperties: 2,
              maxProperties: 10,
              properties: {
                tightened: {
                  type: 'object',
                  minProperties: 2,
                  maxProperties: 3,
                },
                cappedZero: {
                  type: 'object',
                  maxProperties: 0,
                },
                same: {
                  type: 'object',
                  minProperties: 2,
                  maxProperties: 2,
                },
              },
            }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_OBJECT_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('compares nested explicit object paths accurately', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              properties: {
                meta: {
                  type: 'object',
                  minProperties: 1,
                  maxProperties: 2,
                },
                note: { type: 'string' },
              },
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
              type: 'object',
              properties: {
                meta: {
                  type: 'object',
                  minProperties: 1,
                  maxProperties: 3,
                },
                note: { type: 'string' },
              },
            }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_OBJECT_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'relaxed-response-object-bounds',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          objectPath: ['meta'],
          reasons: ['raised-max-properties'],
          before: { minProperties: 1, maxProperties: 2 },
          after: { minProperties: 1, maxProperties: 3 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('matches multiple exact response codes independently and skips removed operations, statuses, and media types', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({ type: 'object', maxProperties: 2 }),
            '400': jsonResponse({ type: 'object', minProperties: 2 }),
            '404': jsonResponse({ type: 'object', maxProperties: 1 }),
          },
        },
        delete: {
          responses: {
            '204': response({}),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({ type: 'object', maxProperties: 2 }),
            '400': jsonResponse({ type: 'object', minProperties: 1 }),
            '500': jsonResponse({ type: 'object', maxProperties: 10 }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_OBJECT_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'relaxed-response-object-bounds',
          path: '/orders',
          method: 'get',
          status: '400',
          mediaType: 'application/json',
          objectPath: [],
          reasons: ['lowered-min-properties'],
          before: { minProperties: 2, maxProperties: null },
          after: { minProperties: 1, maxProperties: null },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores non-JSON response bodies and matches JSON media types case-insensitively including +json', () => {
    const before = doc({
      '/export': {
        get: {
          responses: {
            '200': response({
              'text/plain': { schema: { type: 'string' } },
              'application/xml': { schema: { type: 'object', maxProperties: 1 } },
              'Application/JSON': { schema: { type: 'object', maxProperties: 2 } },
              'application/problem+json': { schema: { type: 'object', minProperties: 2 } },
            }),
          },
        },
      },
    });
    const after = doc({
      '/export': {
        get: {
          responses: {
            '200': response({
              'text/plain': { schema: { type: 'string' } },
              'application/xml': { schema: { type: 'object', maxProperties: 99 } },
              'application/json': { schema: { type: 'object', maxProperties: 4 } },
              'APPLICATION/PROBLEM+JSON': { schema: { type: 'object', minProperties: 1 } },
            }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_OBJECT_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'relaxed-response-object-bounds',
          path: '/export',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          objectPath: [],
          reasons: ['raised-max-properties'],
          before: { minProperties: 0, maxProperties: 2 },
          after: { minProperties: 0, maxProperties: 4 },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'relaxed-response-object-bounds',
          path: '/export',
          method: 'get',
          status: '200',
          mediaType: 'application/problem+json',
          objectPath: [],
          reasons: ['lowered-min-properties'],
          before: { minProperties: 2, maxProperties: null },
          after: { minProperties: 1, maxProperties: null },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('returns inconclusive for conflicting bounds where minProperties exceeds maxProperties', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              minProperties: 3,
              maxProperties: 2,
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
              type: 'object',
              minProperties: 1,
              maxProperties: 5,
            }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual(inconclusive);
  });

  it('returns inconclusive for unsupported $ref, composition keywords, missing schema, or invalid bounds', () => {
    const refDoc = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ $ref: '#/components/schemas/Order' }),
          },
        },
      },
    });
    const valid = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ type: 'object', maxProperties: 1 }),
          },
        },
      },
    });
    const nestedRef = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              properties: { child: { $ref: '#/components/schemas/Child' } },
            }),
          },
        },
      },
    });
    const allOfDoc = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              allOf: [{ type: 'object' }],
            }),
          },
        },
      },
    });
    const missingSchema = doc({
      '/a': {
        get: {
          responses: {
            '200': response({ 'application/json': {} }),
          },
        },
      },
    });
    const negativeMin = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ type: 'object', minProperties: -1 }),
          },
        },
      },
    });
    const fractionalMax = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ type: 'object', maxProperties: 1.5 }),
          },
        },
      },
    });

    expect(compare(refDoc, valid)).toEqual(inconclusive);
    expect(compare(valid, nestedRef)).toEqual(inconclusive);
    expect(compare(allOfDoc, valid)).toEqual(inconclusive);
    expect(compare(missingSchema, valid)).toEqual(inconclusive);
    expect(compare(negativeMin, valid)).toEqual(inconclusive);
    expect(compare(fractionalMax, valid)).toEqual(inconclusive);
  });

  it('produces identical deterministic output for shuffled input key orders', () => {
    const beforeA = doc({
      '/z': {
        post: {
          responses: {
            '400': jsonResponse({ type: 'object', maxProperties: 1 }),
            '200': jsonResponse({
              type: 'object',
              maxProperties: 2,
              properties: {
                b: { type: 'object', minProperties: 2 },
                a: { type: 'object', maxProperties: 1 },
              },
            }),
          },
        },
      },
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ type: 'object', minProperties: 3 }),
          },
        },
      },
    });
    const beforeB = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ type: 'object', minProperties: 3 }),
          },
        },
      },
      '/z': {
        post: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              properties: {
                a: { type: 'object', maxProperties: 1 },
                b: { type: 'object', minProperties: 2 },
              },
              maxProperties: 2,
            }),
            '400': jsonResponse({ type: 'object', maxProperties: 1 }),
          },
        },
      },
    });
    const afterA = doc({
      '/z': {
        post: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              maxProperties: 5,
              properties: {
                a: { type: 'object', maxProperties: 2 },
                b: { type: 'object', minProperties: 1 },
              },
            }),
            '400': jsonResponse({ type: 'object' }),
          },
        },
      },
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ type: 'object', minProperties: 1 }),
          },
        },
      },
    });
    const afterB = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ type: 'object', minProperties: 1 }),
          },
        },
      },
      '/z': {
        post: {
          responses: {
            '400': jsonResponse({ type: 'object' }),
            '200': jsonResponse({
              type: 'object',
              properties: {
                b: { type: 'object', minProperties: 1 },
                a: { type: 'object', maxProperties: 2 },
              },
              maxProperties: 5,
            }),
          },
        },
      },
    });

    const first = compare(beforeA, afterA);
    const second = compare(beforeB, afterB);
    expect(first).toEqual(second);
    expect(first.status).toBe('complete');
    expect(first.diagnostics).toHaveLength(5);
  });

  it('throws invalid or oversized input when exceeding the depth limit', () => {
    const deep = doc({
      '/deep': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              properties: {
                l1: {
                  type: 'object',
                  properties: {
                    l2: {
                      type: 'object',
                      properties: {
                        l3: { type: 'object' },
                      },
                    },
                  },
                },
              },
            }),
          },
        },
      },
    });

    expect(() => compare(deep, deep)).toThrow('invalid or oversized input');
  });

  it('throws invalid or oversized input for cyclic or non-JSON graphs', () => {
    const cyclic: Record<string, unknown> = { openapi: '3.0.3', paths: {} };
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
    expect(() => compare(doc({}), { openapi: '3.0.3', paths: { bad: Number.NaN } })).toThrow(
      'invalid or oversized input',
    );
  });
});
