import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_STRING_LIMITS_VERSION,
  compareOpenApiRequestStringLimits,
} from '../src/openapi-request-string-limits.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const field = (limits: Record<string, unknown> = {}) => ({ type: 'string', ...limits });
const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const body = (content: Record<string, unknown>) => ({ content });
const media = (properties: Record<string, unknown>) => ({ schema: schema(properties) });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestStringLimits(before, after);

describe('offline OpenAPI request string length limits', () => {
  it('reports independent increases to minimum and decreases to maximum on two properties', () => {
    expect(
      compare(
        doc({
          '/items': {
            post: {
              requestBody: body({
                'application/json': media({ a: field(), b: field({ maxLength: 20 }) }),
              }),
            },
          },
        }),
        doc({
          '/items': {
            post: {
              requestBody: body({
                'application/json': media({
                  a: field({ minLength: 2 }),
                  b: field({ maxLength: 12 }),
                }),
              }),
            },
          },
        }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_REQUEST_STRING_LIMITS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'increased-min-length',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          property: 'a',
          beforeLimit: 0,
          afterLimit: 2,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'decreased-max-length',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          property: 'b',
          beforeLimit: 20,
          afterLimit: 12,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('treats omitted minima as zero and reports an introduced finite maximum of zero', () => {
    const before = doc({
      '/items': { post: { requestBody: body({ 'application/json': media({ value: field() }) }) } },
    });
    const after = doc({
      '/items': {
        post: {
          requestBody: body({ 'application/json': media({ value: field({ maxLength: 0 }) }) }),
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'decreased-max-length',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        property: 'value',
        beforeLimit: null,
        afterLimit: 0,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores widening, new or removed properties, absent media types and new operations', () => {
    const before = doc({
      '/items': {
        post: {
          requestBody: body({
            'application/json': media({
              value: field({ minLength: 3, maxLength: 5 }),
              removed: field(),
            }),
            'text/plain': media({ value: field() }),
          }),
        },
      },
    });
    const after = doc({
      '/items': {
        post: {
          requestBody: body({
            'application/json': media({
              value: field({ minLength: 1, maxLength: 9 }),
              added: field(),
            }),
          }),
        },
        put: {
          requestBody: body({ 'application/json': media({ value: field({ minLength: 4 }) }) }),
        },
      },
    });
    expect(compare(before, after)).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('matches exact path, method, media type and property despite declaration reordering', () => {
    const before = doc({
      '/same': {
        post: { requestBody: body({ 'application/json': media({ value: field() }) }) },
        put: { requestBody: body({ 'application/json': media({ value: field() }) }) },
      },
      '/other': { post: { requestBody: body({ 'application/json': media({ value: field() }) }) } },
    });
    const after = doc({
      '/other': {
        post: {
          requestBody: body({ 'application/json': media({ value: field({ minLength: 3 }) }) }),
        },
      },
      '/same': {
        put: {
          requestBody: body({ 'application/json': media({ value: field({ minLength: 2 }) }) }),
        },
        post: {
          requestBody: body({ 'application/json': media({ value: field({ minLength: 1 }) }) }),
        },
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { path: '/other', method: 'post', property: 'value', afterLimit: 3 },
      { path: '/same', method: 'post', property: 'value', afterLimit: 1 },
      { path: '/same', method: 'put', property: 'value', afterLimit: 2 },
    ]);
  });

  it('makes references, compositions, and contradictory bounds wholly inconclusive', () => {
    const valid = doc({
      '/items': { post: { requestBody: body({ 'application/json': media({ value: field() }) }) } },
    });
    const invalid = [
      doc({ '/items': { post: { requestBody: { $ref: '#/components/requestBodies/Body' } } } }),
      doc({
        '/items': {
          post: {
            requestBody: body({
              'application/json': { schema: { allOf: [schema({ value: field() })] } },
            }),
          },
        },
      }),
      doc({
        '/items': {
          post: {
            requestBody: body({
              'application/json': media({ value: field({ minLength: 8, maxLength: 7 }) }),
            }),
          },
        },
      }),
    ];
    for (const candidate of invalid) {
      expect(compare(valid, candidate)).toEqual({
        validatorVersion: OPENAPI_REQUEST_STRING_LIMITS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(candidate, valid).status).toBe('inconclusive');
    }
  });

  it('bounds inputs, rejects cycles and emits deterministic static evidence only', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
    const before = doc({
      '/z': {
        post: { requestBody: body({ 'application/json': media({ z: field(), a: field() }) }) },
      },
    });
    const after = doc({
      '/z': {
        post: {
          requestBody: body({
            'application/json': media({ z: field({ minLength: 1 }), a: field({ minLength: 2 }) }),
          }),
        },
      },
    });
    const result = compare(before, after);
    expect(result.diagnostics.map((item) => 'property' in item && item.property)).toEqual([
      'a',
      'z',
    ]);
    expect(
      result.diagnostics.every(
        (item) => !('evidenceLevel' in item) || item.evidenceLevel === 'static_tool',
      ),
    ).toBe(true);
    expect(compare(structuredClone(before), structuredClone(after))).toEqual(result);
  });
});
