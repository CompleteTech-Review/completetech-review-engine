import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_ARRAY_BOUNDS_VERSION,
  compareOpenApiResponseArrayBounds,
} from '../src/openapi-response-array-bounds.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const response = (schema: unknown) => ({
  description: 'OK',
  content: { 'application/json': { schema } },
});
const array = (bounds: Record<string, unknown> = {}) => ({
  type: 'array',
  items: { type: 'string' },
  ...bounds,
});
const objectArray = (bounds: Record<string, unknown>) => ({
  type: 'object',
  properties: { rows: array(bounds) },
});
const spec = (schema: unknown, status = '200', method = 'get', path = '/items') =>
  doc({ [path]: { [method]: { responses: { [status]: response(schema) } } } });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseArrayBounds(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_ARRAY_BOUNDS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response array bounds', () => {
  it('reports a lower minimum and higher maximum, preserving zero and omitted limits', () => {
    expect(
      compare(
        spec(objectArray({ minItems: 2, maxItems: 8 })),
        spec(objectArray({ minItems: 0, maxItems: 12 })),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_RESPONSE_ARRAY_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'response-array-length-expanded',
          path: '/items',
          method: 'get',
          status: '200',
          property: 'rows',
          before: { minItems: 2, maxItems: 8 },
          after: { minItems: 0, maxItems: 12 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(
      compare(spec(objectArray({ minItems: 1, maxItems: 5 })), spec(objectArray({ minItems: 1 })))
        .diagnostics,
    ).toMatchObject([
      { before: { minItems: 1, maxItems: 5 }, after: { minItems: 1, maxItems: null } },
    ]);
  });

  it('uses omitted minimum as zero and omitted maximum as unbounded', () => {
    expect(
      compare(spec(objectArray({ minItems: 0 })), spec(objectArray({ minItems: 0, maxItems: 4 })))
        .diagnostics,
    ).toEqual([]);
    expect(
      compare(spec(objectArray({ minItems: 0, maxItems: 5 })), spec(objectArray({}))).diagnostics,
    ).toMatchObject([
      { before: { minItems: 0, maxItems: 5 }, after: { minItems: 0, maxItems: null } },
    ]);
  });

  it('ignores tightening, unchanged arrays, added properties, and other response statuses', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              type: 'object',
              properties: { rows: array({ minItems: 1, maxItems: 9 }), same: array() },
            }),
            '404': response({
              type: 'object',
              properties: { rows: array({ minItems: 2, maxItems: 4 }) },
            }),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              type: 'object',
              properties: {
                rows: array({ minItems: 3, maxItems: 6 }),
                same: array(),
                extra: array(),
              },
            }),
            '404': response({ type: 'object', properties: { rows: array() } }),
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('matches inline properties by exact property, method, status, and endpoint', () => {
    const before = doc({
      '/a': {
        get: {
          responses: {
            '200': response({ type: 'object', properties: { rows: array({ maxItems: 3 }) } }),
          },
        },
      },
      '/b': {
        post: {
          responses: {
            '201': response({ type: 'object', properties: { rows: array({ maxItems: 3 }) } }),
          },
        },
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': response({ type: 'object', properties: { rows: array() } }),
          },
        },
      },
      '/b': {
        post: {
          responses: {
            '201': response({ type: 'object', properties: { rows: array() } }),
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { path: '/a', method: 'get', status: '200', property: 'rows' },
      { path: '/b', method: 'post', status: '201', property: 'rows' },
    ]);
  });

  it('treats malformed ranges and unsupported references or composition as inconclusive', () => {
    const baseline = spec(objectArray({ maxItems: 8 }));
    for (const candidate of [
      spec(objectArray({ minItems: -1 })),
      spec(objectArray({ maxItems: 1.5 })),
      spec(objectArray({ maxItems: null })),
      spec(objectArray({ minItems: 5, maxItems: 4 })),
      spec({ $ref: '#/components/schemas/Rows' }),
      spec({ anyOf: [{ type: 'array', minItems: 0 }] }),
      spec({ oneOf: [{ type: 'object' }] }),
      doc({
        '/items': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: { 'application/*': { schema: objectArray({ maxItems: 8 }) } },
              },
            },
          },
        },
      }),
    ]) {
      expect(compare(baseline, candidate)).toEqual(inconclusive);
      expect(compare(candidate, baseline)).toEqual(inconclusive);
    }
  });

  it('does not inspect request bodies and orders findings deterministically', () => {
    const before = doc({
      '/z': {
        post: {
          requestBody: { content: {} },
          responses: {
            '201': response({
              type: 'object',
              properties: { z: array({ maxItems: 2 }), a: array({ maxItems: 2 }) },
            }),
          },
        },
      },
      '/a': {
        get: {
          responses: {
            '200': response({ type: 'object', properties: { rows: array({ maxItems: 2 }) } }),
          },
        },
      },
    });
    const after = doc({
      '/z': {
        post: {
          requestBody: { content: {} },
          responses: {
            '201': response({ type: 'object', properties: { z: array(), a: array() } }),
          },
        },
      },
      '/a': {
        get: { responses: { '200': response({ type: 'object', properties: { rows: array() } }) } },
      },
    });
    const findings = compare(before, after).diagnostics;
    expect(findings).toMatchObject([
      { path: '/a', property: 'rows' },
      { path: '/z', property: 'a' },
      { path: '/z', property: 'z' },
    ]);
  });
});
