import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_PATTERNS_VERSION,
  compareOpenApiRequestPatterns,
} from '../src/openapi-request-patterns.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const field = (options: Record<string, unknown> = {}) => ({ type: 'string', ...options });
const body = (properties: Record<string, unknown>, required?: string[]) => ({
  content: {
    'application/json': {
      schema: { type: 'object', properties, ...(required === undefined ? {} : { required }) },
    },
  },
});
const compare = (before: unknown, after: unknown) => compareOpenApiRequestPatterns(before, after);

describe('offline OpenAPI request string patterns', () => {
  it('reports a newly declared nonempty pattern on a retained string property', () => {
    expect(
      compare(
        doc({
          '/items': {
            post: { requestBody: body({ code: field(), empty: field({ pattern: '' }) }) },
          },
        }),
        doc({
          '/items': {
            post: {
              requestBody: body({
                code: field({ pattern: '[A-Z]+' }),
                empty: field({ pattern: 'x' }),
              }),
            },
          },
        }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_REQUEST_PATTERNS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-request-string-pattern',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          property: 'code',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-request-string-pattern',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          property: 'empty',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('treats missing and empty patterns as unrestricted', () => {
    const before = doc({
      '/items': {
        post: { requestBody: body({ absent: field(), empty: field({ pattern: '' }) }) },
      },
    });
    const after = doc({
      '/items': {
        post: {
          requestBody: body({ absent: field({ pattern: '' }), empty: field({ pattern: '' }) }),
        },
      },
    });
    expect(compare(before, after)).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('reports replacement as unclassified without echoing either expression', () => {
    const result = compare(
      doc({ '/items': { post: { requestBody: body({ code: field({ pattern: '[A-Z]+' }) }) } } }),
      doc({ '/items': { post: { requestBody: body({ code: field({ pattern: '[0-9]+' }) }) } } }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-request-string-pattern',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        property: 'code',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/A-Z|0-9/);
  });

  it('ignores removed patterns, removed properties, new properties, widened operations and equal expressions', () => {
    const before = doc({
      '/items': {
        post: {
          requestBody: body({
            removed: field({ pattern: 'old' }),
            same: field({ pattern: 'same' }),
            gone: field({ pattern: 'gone' }),
          }),
        },
      },
    });
    const after = doc({
      '/items': {
        post: {
          requestBody: body({
            removed: field(),
            same: field({ pattern: 'same' }),
            added: field({ pattern: 'new' }),
          }),
        },
        put: { requestBody: body({ added: field({ pattern: 'new' }) }) },
      },
    });
    expect(compare(before, after)).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('compares only matching operations and application/json media types deterministically', () => {
    const make = (properties: Record<string, unknown>, mediaType = 'application/json') => ({
      content: { [mediaType]: { schema: { type: 'object', properties } } },
    });
    const before = doc({
      '/z': {
        post: { requestBody: make({ z: field(), a: field() }) },
        put: { requestBody: make({ put: field() }) },
      },
      '/a': { post: { requestBody: make({ ignored: field() }, 'text/plain') } },
    });
    const after = doc({
      '/z': {
        put: { requestBody: make({ put: field({ pattern: 'p' }) }) },
        post: { requestBody: make({ z: field({ pattern: 'z' }), a: field({ pattern: 'a' }) }) },
      },
      '/a': { post: { requestBody: make({ ignored: field({ pattern: 'x' }) }, 'text/plain') } },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { path: '/z', method: 'post', property: 'a' },
      { path: '/z', method: 'post', property: 'z' },
      { path: '/z', method: 'put', property: 'put' },
    ]);
  });

  it('ignores non-string properties', () => {
    const before = doc({
      '/items': { post: { requestBody: body({ value: { type: 'integer' } }) } },
    });
    const after = doc({
      '/items': {
        post: { requestBody: body({ value: { type: 'integer' }, text: field({ pattern: 'x' }) }) },
      },
    });
    expect(compare(before, after)).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('accepts and ignores top-level required names', () => {
    const before = doc({
      '/items': { post: { requestBody: body({ code: field() }, ['code']) } },
    });
    const after = doc({
      '/items': {
        post: { requestBody: body({ code: field({ pattern: 'x' }) }, ['code']) },
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { code: 'new-request-string-pattern', property: 'code' },
    ]);
  });

  it('makes compositions and malformed pattern declarations inconclusive', () => {
    const base = doc({ '/items': { post: { requestBody: body({ code: field() }) } } });
    for (const candidate of [
      doc({
        '/items': {
          post: {
            requestBody: {
              content: {
                'application/json': {
                  schema: { type: 'object', allOf: [{ properties: { code: field() } }] },
                },
              },
            },
          },
        },
      }),
      doc({ '/items': { post: { requestBody: body({ code: field({ pattern: 4 }) }) } } }),
      doc({ '/items': { post: { requestBody: body({ code: { pattern: 'x' } }) } } }),
    ]) {
      expect(compare(base, candidate)).toEqual({
        validatorVersion: OPENAPI_REQUEST_PATTERNS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(candidate, base).status).toBe('inconclusive');
    }
  });

  it('bounds input, rejects cycles and produces deterministic static evidence', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
    const before = doc({ '/a': { post: { requestBody: body({ value: field() }) } } });
    const after = doc({
      '/a': { post: { requestBody: body({ value: field({ pattern: 'x' }) }) } },
    });
    const result = compare(before, after);
    expect(compare(structuredClone(before), structuredClone(after))).toEqual(result);
    expect(
      result.diagnostics.every(
        (item) => !('evidenceLevel' in item) || item.evidenceLevel === 'static_tool',
      ),
    ).toBe(true);
  });
});
