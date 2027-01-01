import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_STRING_BOUNDS_VERSION,
  compareOpenApiResponseStringBounds,
} from '../src/openapi-response-string-bounds.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const media = (schema: unknown) => ({
  description: 'OK',
  content: { 'application/json': { schema } },
});
const response = (schema: unknown) => ({ responses: { '200': media(schema) } });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseStringBounds(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_STRING_BOUNDS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response string bounds', () => {
  it('reports lowered and removed minimums and raised and removed maximums', () => {
    const beforeSchema = {
      type: 'object',
      properties: {
        lower: { type: 'string', minLength: 4 },
        removeMin: { type: 'string', minLength: 2 },
        raiseMax: { type: 'string', maxLength: 5 },
        removeMax: { type: 'string', maxLength: 8 },
      },
    };
    const afterSchema = {
      type: 'object',
      properties: {
        lower: { type: 'string', minLength: 3 },
        removeMin: { type: 'string' },
        raiseMax: { type: 'string', maxLength: 6 },
        removeMax: { type: 'string' },
      },
    };
    expect(
      compare(
        doc({ '/items': { get: response(beforeSchema) } }),
        doc({ '/items': { get: response(afterSchema) } }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'weakened-response-string-bounds',
        path: '/items',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        property: 'lower',
        weakened: ['minLength'],
        evidenceLevel: 'static_tool',
      },
      {
        code: 'weakened-response-string-bounds',
        path: '/items',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        property: 'raiseMax',
        weakened: ['maxLength'],
        evidenceLevel: 'static_tool',
      },
      {
        code: 'weakened-response-string-bounds',
        path: '/items',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        property: 'removeMax',
        weakened: ['maxLength'],
        evidenceLevel: 'static_tool',
      },
      {
        code: 'weakened-response-string-bounds',
        path: '/items',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        property: 'removeMin',
        weakened: ['minLength'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('accepts exact zero limits and ignores tightened, equal, added or newly explicit bounds', () => {
    const before = {
      type: 'object',
      properties: {
        zeroMin: { type: 'string', minLength: 0 },
        zeroMax: { type: 'string', maxLength: 0 },
        tightened: { type: 'string', minLength: 2, maxLength: 9 },
        equal: { type: 'string', minLength: 3 },
      },
    };
    const after = {
      type: 'object',
      properties: {
        zeroMin: { type: 'string', minLength: 0 },
        zeroMax: { type: 'string', maxLength: 0 },
        tightened: { type: 'string', minLength: 4, maxLength: 7 },
        equal: { type: 'string', minLength: 3 },
        added: { type: 'string', minLength: 9 },
      },
    };
    expect(
      compare(doc({ '/a': { get: response(before) } }), doc({ '/a': { get: response(after) } }))
        .diagnostics,
    ).toEqual([]);
  });

  it('is invariant to property, response, media, path and method ordering', () => {
    const a = doc({
      '/z': {
        post: {
          responses: {
            '201': media({
              type: 'object',
              properties: {
                b: { type: 'string', maxLength: 9 },
                a: { type: 'string', minLength: 3 },
              },
            }),
          },
        },
      },
      '/a': {
        get: response({ type: 'object', properties: { x: { type: 'string', minLength: 1 } } }),
      },
    });
    const b = doc({
      '/a': {
        get: response({ properties: { x: { minLength: 1, type: 'string' } }, type: 'object' }),
      },
      '/z': {
        post: {
          responses: {
            '201': media({
              properties: {
                a: { minLength: 3, type: 'string' },
                b: { maxLength: 9, type: 'string' },
              },
              type: 'object',
            }),
          },
        },
      },
    });
    const after = doc({
      '/z': {
        post: {
          responses: {
            '201': media({
              type: 'object',
              properties: { a: { type: 'string' }, b: { type: 'string' } },
            }),
          },
        },
      },
      '/a': { get: response({ type: 'object', properties: { x: { type: 'string' } } }) },
    });
    expect(compare(a, after)).toEqual(compare(b, after));
  });

  it('scopes comparisons by method, status and media type, and skips removed operation/status/media', () => {
    const before = doc({
      '/a': {
        get: {
          responses: {
            '200': {
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { x: { type: 'string', minLength: 3 } } },
                },
                'text/plain': {
                  schema: { type: 'object', properties: { x: { type: 'string', maxLength: 4 } } },
                },
              },
            },
            '201': media({ type: 'object', properties: { x: { type: 'string', minLength: 3 } } }),
          },
        },
        post: response({ type: 'object', properties: { x: { type: 'string', minLength: 3 } } }),
      },
      '/gone': {
        get: response({ type: 'object', properties: { x: { type: 'string', minLength: 3 } } }),
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': media({ type: 'object', properties: { x: { type: 'string' } } }),
            '201': media({ type: 'object', properties: { x: { type: 'string' } } }),
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { method: 'get', status: '200', mediaType: 'application/json', property: 'x' },
      { method: 'get', status: '201', mediaType: 'application/json', property: 'x' },
    ]);
  });

  it('is directional and does not report reverse tightening', () => {
    const loose = doc({
      '/a': { get: response({ type: 'object', properties: { x: { type: 'string' } } }) },
    });
    const strict = doc({
      '/a': {
        get: response({
          type: 'object',
          properties: { x: { type: 'string', minLength: 2, maxLength: 8 } },
        }),
      },
    });
    expect(compare(loose, strict).diagnostics).toEqual([]);
    expect(compare(strict, loose).diagnostics).toHaveLength(1);
  });

  it('compares JSON media types and ignores other successful response media', () => {
    const document = (minimum: number) =>
      doc({
        '/a': {
          get: {
            responses: {
              '200': {
                content: {
                  'application/vnd.example+json': {
                    schema: {
                      type: 'object',
                      properties: { x: { type: 'string', minLength: minimum } },
                    },
                  },
                  'text/plain': {
                    schema: {
                      type: 'object',
                      properties: { x: { type: 'string', minLength: minimum } },
                    },
                  },
                },
              },
            },
          },
        },
      });
    expect(compare(document(4), document(2)).diagnostics).toEqual([
      expect.objectContaining({ mediaType: 'application/vnd.example+json', property: 'x' }),
    ]);
  });

  it('returns one inconclusive result for unsupported references, composition and invalid ranges anywhere', () => {
    const valid = doc({
      '/a': {
        get: response({ type: 'object', properties: { x: { type: 'string', minLength: 3 } } }),
      },
    });
    const malformedLater = doc({
      '/a': {
        get: response({ type: 'object', properties: { x: { type: 'string', minLength: 3 } } }),
      },
      '/z': {
        get: response({ type: 'object', properties: { y: { type: 'string', minLength: -1 } } }),
      },
    });
    for (const bad of [
      doc({ '/a': { get: response({ $ref: '#/components/schemas/X' }) } }),
      doc({ '/a': { get: response({ allOf: [] }) } }),
      doc({
        '/a': {
          get: response({ type: 'object', properties: { x: { type: 'string', maxLength: 2.5 } } }),
        },
      }),
      malformedLater,
    ])
      expect(compare(valid, bad)).toEqual(inconclusive);
  });
});
