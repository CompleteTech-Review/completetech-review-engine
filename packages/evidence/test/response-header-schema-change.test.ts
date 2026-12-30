import { describe, expect, it } from 'vitest';
import {
  RESPONSE_HEADER_SCHEMA_CHANGE_VERSION,
  compareResponseHeaderSchemaTypes,
} from '../src/response-header-schema-change.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const header = (type: unknown, extra: Record<string, unknown> = {}) => ({
  schema: { type },
  ...extra,
});

const resp = (headers?: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  description: 'OK',
  ...(headers !== undefined ? { headers } : {}),
  ...extra,
});

const compare = (before: unknown, after: unknown) =>
  compareResponseHeaderSchemaTypes(before, after);

const inconclusive = {
  validatorVersion: RESPONSE_HEADER_SCHEMA_CHANGE_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response header schema type changes', () => {
  it('returns complete with empty diagnostics for unchanged declarations, harmless capitalization, and added headers', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': resp({
              'X-Request-Id': header('string'),
              'X-Retry-After': header('integer'),
              'X-Sample-Rate': header('number'),
              'X-Cache-Hit': header('boolean'),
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
              'x-request-id': header('string', { description: 'Capitalization changed only' }),
              'x-retry-after': header('integer'),
              'X-Sample-Rate': header('number'),
              'X-Cache-Hit': header('boolean'),
              'X-New-Header': header('string'),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: RESPONSE_HEADER_SCHEMA_CHANGE_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports a type change isolated to one response and normalizes header casing', () => {
    const before = doc({
      '/items': {
        post: {
          responses: {
            '200': resp({ 'X-Total-Count': header('integer') }),
            '201': resp({ 'X-Total-Count': header('integer'), Location: header('string') }),
            '202': resp({ 'Retry-After': header('integer') }),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        post: {
          responses: {
            '200': resp({ 'x-total-count': header('integer') }),
            '201': resp({ 'x-total-count': header('string'), Location: header('string') }),
            '202': resp({ 'Retry-After': header('integer') }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: RESPONSE_HEADER_SCHEMA_CHANGE_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-response-header-schema-type',
          path: '/items',
          method: 'post',
          status: '201',
          header: 'x-total-count',
          beforeType: 'integer',
          afterType: 'string',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores removed headers, deleted operations, removed response codes and non-2xx responses', () => {
    const before = doc(
      {
        '/deleted': {
          delete: { responses: { '200': resp({ 'X-Gone': header('string') }) } },
        },
        '/kept': {
          get: {
            responses: {
              '200': resp(
                {
                  'X-Removed': header('integer'),
                  'X-Kept': header('boolean'),
                },
                { content: { 'application/json': { schema: { type: 'object' } } } },
              ),
              '204': resp({ 'X-Removed-Code': header('integer') }),
              '404': resp({ 'X-Error-Code': header('integer') }),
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
                { 'X-Kept': header('boolean') },
                { content: { 'text/plain': { schema: { type: 'string' } } } },
              ),
              '404': resp({ 'X-Error-Code': header('string') }),
            },
          },
        },
        '/added': {
          post: { responses: { '201': resp({ 'X-New': header('number') }) } },
        },
      },
      '3.1.0',
    );
    expect(compare(before, after)).toEqual({
      validatorVersion: RESPONSE_HEADER_SCHEMA_CHANGE_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('distinguishes identical header names across unrelated methods and paths', () => {
    const before = doc({
      '/a': {
        get: { responses: { '200': resp({ 'X-Rate-Limit': header('integer') }) } },
        post: { responses: { '200': resp({ 'X-Rate-Limit': header('integer') }) } },
      },
      '/b': {
        get: { responses: { '200': resp({ 'X-Rate-Limit': header('integer') }) } },
      },
    });
    const after = doc({
      '/a': {
        get: { responses: { '200': resp({ 'X-Rate-Limit': header('string') }) } },
        post: { responses: { '200': resp({ 'X-Rate-Limit': header('integer') }) } },
      },
      '/b': {
        get: { responses: { '200': resp({ 'X-Rate-Limit': header('integer') }) } },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: RESPONSE_HEADER_SCHEMA_CHANGE_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-response-header-schema-type',
          path: '/a',
          method: 'get',
          status: '200',
          header: 'x-rate-limit',
          beforeType: 'integer',
          afterType: 'string',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('emits deterministic ordering across reordered inputs without mutating them', () => {
    const beforeA = doc({
      '/z': {
        post: {
          responses: {
            '202': resp({ 'X-B': header('string'), 'X-A': header('integer') }),
            '201': resp({ 'X-Z': header('boolean'), 'X-C': header('number') }),
          },
        },
        get: { responses: { '200': resp({ 'X-G': header('string') }) } },
      },
      '/a': {
        get: {
          responses: { '200': resp({ 'X-Two': header('integer'), 'X-One': header('boolean') }) },
        },
      },
    });
    const beforeB = doc({
      '/a': {
        get: {
          responses: { '200': resp({ 'X-One': header('boolean'), 'X-Two': header('integer') }) },
        },
      },
      '/z': {
        get: { responses: { '200': resp({ 'X-G': header('string') }) } },
        post: {
          responses: {
            '201': resp({ 'X-C': header('number'), 'X-Z': header('boolean') }),
            '202': resp({ 'X-A': header('integer'), 'X-B': header('string') }),
          },
        },
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: { '200': resp({ 'X-One': header('string'), 'X-Two': header('string') }) },
        },
      },
      '/z': {
        get: { responses: { '200': resp({ 'X-G': header('integer') }) } },
        post: {
          responses: {
            '201': resp({ 'X-C': header('string'), 'X-Z': header('string') }),
            '202': resp({ 'X-A': header('string'), 'X-B': header('boolean') }),
          },
        },
      },
    });
    const snapshot = structuredClone(beforeA);
    const resultA = compare(beforeA, after);
    const resultB = compare(beforeB, after);
    expect(resultA).toEqual(resultB);
    expect(resultA.diagnostics).toEqual([
      {
        code: 'changed-response-header-schema-type',
        path: '/a',
        method: 'get',
        status: '200',
        header: 'x-one',
        beforeType: 'boolean',
        afterType: 'string',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-response-header-schema-type',
        path: '/a',
        method: 'get',
        status: '200',
        header: 'x-two',
        beforeType: 'integer',
        afterType: 'string',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-response-header-schema-type',
        path: '/z',
        method: 'get',
        status: '200',
        header: 'x-g',
        beforeType: 'string',
        afterType: 'integer',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-response-header-schema-type',
        path: '/z',
        method: 'post',
        status: '201',
        header: 'x-c',
        beforeType: 'number',
        afterType: 'string',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-response-header-schema-type',
        path: '/z',
        method: 'post',
        status: '201',
        header: 'x-z',
        beforeType: 'boolean',
        afterType: 'string',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-response-header-schema-type',
        path: '/z',
        method: 'post',
        status: '202',
        header: 'x-a',
        beforeType: 'integer',
        afterType: 'string',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-response-header-schema-type',
        path: '/z',
        method: 'post',
        status: '202',
        header: 'x-b',
        beforeType: 'string',
        afterType: 'boolean',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(beforeA).toEqual(snapshot);
  });

  it('returns inconclusive for ambiguous casing, references, composite schemas, and unsupported shapes', () => {
    const valid = doc({
      '/a': { get: { responses: { '200': resp({ 'X-Ok': header('string') }) } } },
    });
    const inconclusiveCases = [
      // Ambiguous case variants on the same response
      doc({
        '/a': {
          get: {
            responses: {
              '200': resp({ 'X-Rate-Limit': header('integer'), 'x-rate-limit': header('integer') }),
            },
          },
        },
      }),
      // Unsupported references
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
            responses: {
              '200': resp({ 'X-Ok': { schema: { $ref: '#/components/schemas/Ok' } } }),
            },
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
      // Composite schemas
      doc({
        '/a': {
          get: {
            responses: {
              '200': resp({ 'X-Ok': { schema: { allOf: [{ type: 'string' }] } } }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': resp({
                'X-Ok': { schema: { oneOf: [{ type: 'string' }, { type: 'integer' }] } },
              }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': resp({
                'X-Ok': { schema: { anyOf: [{ type: 'string' }, { type: 'boolean' }] } },
              }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': resp({ 'X-Ok': { schema: { not: { type: 'string' } } } }),
            },
          },
        },
      }),
      // Missing or non-primitive schemas on 2xx response headers
      doc({ '/a': { get: { responses: { '200': resp({ 'X-Ok': {} }) } } } }),
      doc({ '/a': { get: { responses: { '200': resp({ 'X-Ok': { schema: {} } }) } } } }),
      doc({ '/a': { get: { responses: { '200': resp({ 'X-Ok': header('object') }) } } } }),
      doc({ '/a': { get: { responses: { '200': resp({ 'X-Ok': header('array') }) } } } }),
      doc({ '/a': { get: { responses: { '200': resp({ 'X-Ok': header('null') }) } } } }),
      doc(
        { '/a': { get: { responses: { '200': resp({ 'X-Ok': header(['string', 'null']) }) } } } },
        '3.1.0',
      ),
      // Invalid header names, status codes, paths, and document version
      doc({ '/a': { get: { responses: { '200': resp({ ' X-Bad': header('string') }) } } } }),
      doc({ '/a': { get: { responses: { '200': resp({ '': header('string') }) } } } }),
      doc({ '/a': { get: { responses: { default: resp() } } } }),
      doc({ '/a': { get: { responses: { '2XX': resp() } } } }),
      doc({ '/a': { get: { responses: { '404': resp({ 'X-Err': { $ref: '#/h' } }) } } } }),
      doc({ '/bad path': { get: { responses: { '200': resp() } } } }),
      { openapi: '2.0', paths: {} },
    ];
    for (const candidate of inconclusiveCases) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('bounds inputs, rejects invalid graphs, and never echoes sensitive examples', () => {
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
              responses: {
                '200': resp({ 'X-Long': header('string', { description: 'a'.repeat(513) }) }),
              },
            },
          },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');
    const result = compare(
      doc({
        '/a': {
          get: {
            responses: {
              '200': resp({
                'X-Secret': header('integer', {
                  example: 'sensitive-example-value',
                  examples: { sample: { value: 'another-secret-example' } },
                }),
              }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': resp({ 'X-Secret': header('string') }),
            },
          },
        },
      }),
    );
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('sensitive-example-value');
    expect(serialized).not.toContain('another-secret-example');
  });
});
