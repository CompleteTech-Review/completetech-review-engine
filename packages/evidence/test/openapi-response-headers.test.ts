import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_HEADERS_VERSION,
  compareOpenApiResponseHeaders,
} from '../src/openapi-response-headers.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const header = (extra: Record<string, unknown> = {}) => ({
  schema: { type: 'string' },
  ...extra,
});

const resp = (headers?: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  description: 'OK',
  ...(headers !== undefined ? { headers } : {}),
  ...extra,
});

const compare = (before: unknown, after: unknown) => compareOpenApiResponseHeaders(before, after);

describe('offline OpenAPI response header removals', () => {
  it('returns complete with no diagnostics for stable, added and case-only renamed headers', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': resp({
              'X-Request-Id': header(),
              ETag: header({ description: 'Entity tag' }),
            }),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': resp({
              'x-request-id': header({ description: 'Renamed casing only' }),
              etag: header(),
              'X-RateLimit-Remaining': header({ schema: { type: 'integer' } }),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADERS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports a removed header on just one status code', () => {
    const before = doc({
      '/items': {
        post: {
          responses: {
            '200': resp({ 'X-Total-Count': header() }),
            '201': resp({ 'X-Total-Count': header(), Location: header() }),
            '202': resp({ 'Retry-After': header() }),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        post: {
          responses: {
            '200': resp({ 'x-total-count': header() }),
            '201': resp({ Location: header() }),
            '202': resp({ 'Retry-After': header() }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADERS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-response-header',
          path: '/items',
          method: 'post',
          status: '201',
          header: 'x-total-count',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('distinguishes identical header names across different paths and methods', () => {
    const before = doc({
      '/a': {
        get: { responses: { '200': resp({ 'X-Trace-Id': header() }) } },
        post: { responses: { '200': resp({ 'X-Trace-Id': header() }) } },
      },
      '/b': {
        get: { responses: { '200': resp({ 'X-Trace-Id': header() }) } },
      },
    });
    const after = doc({
      '/a': {
        get: { responses: { '200': resp({}) } },
        post: { responses: { '200': resp({ 'X-Trace-Id': header() }) } },
      },
      '/b': {
        get: { responses: { '200': resp({ 'X-Trace-Id': header() }) } },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADERS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-response-header',
          path: '/a',
          method: 'get',
          status: '200',
          header: 'x-trace-id',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('leaves deleted operations, removed response codes, non-2xx headers and media-type changes alone', () => {
    const before = doc(
      {
        '/deleted': {
          delete: { responses: { '200': resp({ 'X-Gone': header() }) } },
        },
        '/kept': {
          get: {
            responses: {
              '200': resp(
                { 'X-Kept': header() },
                { content: { 'application/json': { schema: { type: 'object' } } } },
              ),
              '204': resp({ 'X-Removed-Code': header() }),
              '404': resp({ 'X-Error-Code': header() }),
            },
          },
        },
      },
      '3.1.0',
    );
    const after = doc(
      {
        '/kept': {
          get: {
            responses: {
              '200': resp(
                { 'X-Kept': header() },
                { content: { 'text/plain': { schema: { type: 'string' } } } },
              ),
              '404': resp({}),
            },
          },
        },
        '/added': {
          post: { responses: { '201': resp({ 'X-New': header() }) } },
        },
      },
      '3.1.0',
    );
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADERS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('accepts header examples and metadata without retaining payloads or examples in diagnostics', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': resp({
              'X-Secret-Header': header({
                required: true,
                deprecated: false,
                allowEmptyValue: false,
                style: 'simple',
                explode: false,
                allowReserved: false,
                example: 'sensitive-example-value',
                examples: { sample: { value: 'another-secret-example' } },
                content: { 'text/plain': { schema: { type: 'string' } } },
              }),
            }),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: { responses: { '200': resp() } },
      },
    });
    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADERS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-response-header',
          path: '/items',
          method: 'get',
          status: '200',
          header: 'x-secret-header',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('sensitive-example-value');
    expect(serialized).not.toContain('another-secret-example');
  });

  it('is deterministic across reordered paths, methods, statuses and headers without mutating inputs', () => {
    const beforeA = doc({
      '/z': {
        post: {
          responses: {
            '202': resp({ 'X-B': header(), 'X-A': header() }),
            '201': resp({ 'X-Z': header(), 'X-C': header() }),
          },
        },
        get: { responses: { '200': resp({ 'X-G': header() }) } },
      },
      '/a': {
        get: { responses: { '200': resp({ 'X-Two': header(), 'X-One': header() }) } },
      },
    });
    const beforeB = doc({
      '/a': {
        get: { responses: { '200': resp({ 'X-One': header(), 'X-Two': header() }) } },
      },
      '/z': {
        get: { responses: { '200': resp({ 'X-G': header() }) } },
        post: {
          responses: {
            '201': resp({ 'X-C': header(), 'X-Z': header() }),
            '202': resp({ 'X-A': header(), 'X-B': header() }),
          },
        },
      },
    });
    const after = doc({
      '/a': { get: { responses: { '200': resp() } } },
      '/z': {
        get: { responses: { '200': resp() } },
        post: { responses: { '201': resp(), '202': resp() } },
      },
    });
    const snapshot = structuredClone(beforeA);
    const resultA = compare(beforeA, after);
    const resultB = compare(beforeB, after);
    expect(resultA).toEqual(resultB);
    expect(resultA.diagnostics).toEqual([
      {
        code: 'removed-response-header',
        path: '/a',
        method: 'get',
        status: '200',
        header: 'x-one',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-response-header',
        path: '/a',
        method: 'get',
        status: '200',
        header: 'x-two',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-response-header',
        path: '/z',
        method: 'get',
        status: '200',
        header: 'x-g',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-response-header',
        path: '/z',
        method: 'post',
        status: '201',
        header: 'x-c',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-response-header',
        path: '/z',
        method: 'post',
        status: '201',
        header: 'x-z',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-response-header',
        path: '/z',
        method: 'post',
        status: '202',
        header: 'x-a',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-response-header',
        path: '/z',
        method: 'post',
        status: '202',
        header: 'x-b',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(beforeA).toEqual(snapshot);
  });

  it('marks unresolved references, ambiguous case variants and unsupported structures inconclusive', () => {
    const valid = doc({ '/a': { get: { responses: { '200': resp({ 'X-Ok': header() }) } } } });
    const inconclusiveCases = [
      // Ambiguous case variants in the same response
      doc({
        '/a': {
          get: {
            responses: {
              '200': resp({ 'X-Rate-Limit': header(), 'x-rate-limit': header() }),
            },
          },
        },
      }),
      // Unresolved references
      doc({
        '/a': {
          get: {
            responses: { '200': resp({ 'X-Ok': { $ref: '#/components/headers/Ok' } }) },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: { '200': resp({ $ref: '#/components/headers/All' }) },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: { '200': { $ref: '#/components/responses/Ok' } },
          },
        },
      }),
      doc({ '/a': { $ref: '#/paths/other' } }),
      // Invalid header names and shapes
      doc({ '/a': { get: { responses: { '200': resp({ ' X-Bad': header() }) } } } }),
      doc({ '/a': { get: { responses: { '200': resp({ '': header() }) } } } }),
      doc({ '/a': { get: { responses: { '200': resp({ 'X-Bad': null }) } } } }),
      doc({ '/a': { get: { responses: { '200': resp({ 'X-Bad': 'string' }) } } } }),
      doc({ '/a': { get: { responses: { '200': resp({ 'X-Bad': { 'x-ext': true } }) } } } }),
      doc({ '/a': { get: { responses: { '200': resp({ 'X-Bad': { required: 'yes' } }) } } } }),
      doc({ '/a': { get: { responses: { '200': resp({ 'X-Bad': { schema: [] } }) } } } }),
      doc({ '/a': { get: { responses: { '200': { description: 'OK', headers: [] } } } } }),
      doc({ '/a': { get: { responses: { '200': { description: 'OK', headers: null } } } } }),
      // Unsupported response keys / document shapes
      doc({ '/a': { get: { responses: { default: resp() } } } }),
      doc({ '/a': { get: { responses: { '2XX': resp() } } } }),
      doc({ '/a': { get: { responses: { '404': resp({ 'X-Err': { $ref: '#/h' } }) } } } }),
      { openapi: '2.0', paths: {} },
    ];
    for (const candidate of inconclusiveCases) {
      expect(compare(valid, candidate)).toEqual({
        validatorVersion: OPENAPI_RESPONSE_HEADERS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(candidate, valid)).toEqual({
        validatorVersion: OPENAPI_RESPONSE_HEADERS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('bounds input, rejects invalid/cyclic/non-JSON graphs, and never echoes sensitive data', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
    expect(() =>
      compare(
        doc(Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`/p${i}`, {}]))),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');
    expect(() =>
      compare(doc({ '/a': { get: { responses: { '200': resp() } } } }), Number.NaN),
    ).toThrow('invalid or oversized input');
    expect(() =>
      compare(
        doc({
          '/a': {
            get: {
              responses: { '200': resp({ 'X-Long': header({ description: 'a'.repeat(513) }) }) },
            },
          },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');
    expect(
      JSON.stringify(
        compare(doc({ '/a': { get: { responses: { '200': resp() } } } }), {
          openapi: '3.0.3',
          paths: {},
          secret: 'sensitive data',
        }),
      ),
    ).not.toContain('sensitive data');
  });
});
