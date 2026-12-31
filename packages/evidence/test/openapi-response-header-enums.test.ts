import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_HEADER_ENUMS_VERSION,
  compareOpenApiResponseHeaderEnums,
} from '../src/openapi-response-header-enums.js';

const doc = (paths: unknown, openapi = '3.1.0') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const enumHeader = (values: readonly string[], extra: Record<string, unknown> = {}) => ({
  schema: { type: 'string', enum: [...values] },
  ...extra,
});

const openStringHeader = (extra: Record<string, unknown> = {}) => ({
  schema: { type: 'string' },
  ...extra,
});

const resp = (headers?: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  description: 'OK',
  ...(headers !== undefined ? { headers } : {}),
  ...extra,
});

const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseHeaderEnums(before, after);

describe('offline OpenAPI 3.1 response header enum expansion and removal', () => {
  it('returns complete with no diagnostics for stable, reordered, narrowed, newly restricted and case-only renamed headers', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': resp({
              'X-Cache-Status': enumHeader(['HIT', 'MISS', 'BYPASS']),
              'X-Tier': enumHeader(['Free', 'Pro']),
              'X-Mode': openStringHeader(),
              'X-Open': openStringHeader(),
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
              'x-cache-status': enumHeader(['BYPASS', 'HIT', 'MISS']),
              'x-tier': enumHeader(['Free']),
              'x-mode': enumHeader(['fast', 'slow']),
              'x-open': openStringHeader(),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports added enum values with folded header names and case-preserved sorted values', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': resp({
              'X-Cache-Status': enumHeader(['hit', 'miss']),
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
              'x-cache-status': enumHeader(['miss', 'stale', 'HIT', 'bypass']),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'expanded-response-header-enum',
          path: '/items',
          method: 'get',
          status: '200',
          header: 'x-cache-status',
          addedValues: ['HIT', 'bypass', 'stale'],
          addedCount: 3,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports removal of the enum restriction when the header stays type string', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': resp({
              'X-Region': enumHeader(['us-east', 'eu-west']),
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
              'x-region': openStringHeader({ description: 'Any region string' }),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-response-header-enum',
          path: '/items',
          method: 'get',
          status: '200',
          header: 'x-region',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('distinguishes status codes, paths and methods', () => {
    const before = doc({
      '/a': {
        get: {
          responses: {
            '200': resp({ 'X-State': enumHeader(['open']) }),
            '201': resp({ 'X-State': enumHeader(['open']) }),
            '202': resp({ 'X-State': enumHeader(['open']) }),
          },
        },
        post: {
          responses: {
            '200': resp({ 'X-State': enumHeader(['open']) }),
          },
        },
      },
      '/b': {
        get: {
          responses: {
            '200': resp({ 'X-State': enumHeader(['open']) }),
          },
        },
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': resp({ 'X-State': enumHeader(['open']) }),
            '201': resp({ 'X-State': enumHeader(['open', 'queued']) }),
            '202': resp({ 'X-State': openStringHeader() }),
          },
        },
        post: {
          responses: {
            '200': resp({ 'X-State': enumHeader(['open', 'pending']) }),
          },
        },
      },
      '/b': {
        get: {
          responses: {
            '200': resp({ 'X-State': enumHeader(['open']) }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'expanded-response-header-enum',
          path: '/a',
          method: 'get',
          status: '201',
          header: 'x-state',
          addedValues: ['queued'],
          addedCount: 1,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-response-header-enum',
          path: '/a',
          method: 'get',
          status: '202',
          header: 'x-state',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'expanded-response-header-enum',
          path: '/a',
          method: 'post',
          status: '200',
          header: 'x-state',
          addedValues: ['pending'],
          addedCount: 1,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores absent headers, deleted operations, removed response codes, non-2xx headers and body schemas', () => {
    const before = doc({
      '/deleted': {
        delete: { responses: { '200': resp({ 'X-Gone': enumHeader(['a']) }) } },
      },
      '/kept': {
        get: {
          responses: {
            '200': resp(
              {
                'X-Removed': enumHeader(['a']),
                'X-Kept': enumHeader(['ok']),
              },
              {
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: { status: { type: 'string', enum: ['old'] } },
                    },
                  },
                },
              },
            ),
            '204': resp({ 'X-Dropped-Code': enumHeader(['a']) }),
            '404': resp({ 'X-Error-Code': enumHeader(['NOT_FOUND']) }),
          },
        },
      },
    });
    const after = doc({
      '/kept': {
        get: {
          responses: {
            '200': resp(
              {
                'X-Added': enumHeader(['new']),
                'X-Kept': enumHeader(['ok']),
              },
              {
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: { status: { type: 'string', enum: ['old', 'new'] } },
                    },
                  },
                },
              },
            ),
            '404': resp({ 'X-Error-Code': enumHeader(['NOT_FOUND', 'GONE']) }),
          },
        },
      },
      '/added': {
        post: { responses: { '201': resp({ 'X-New': enumHeader(['x']) }) } },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('accepts header examples and metadata without leaking them into diagnostics', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': resp({
              'X-Mode': enumHeader(['a'], {
                required: true,
                deprecated: false,
                allowEmptyValue: false,
                style: 'simple',
                explode: false,
                allowReserved: false,
                example: 'secret-example-value',
                examples: { sample: { value: 'another-secret-example' } },
              }),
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
              'X-Mode': openStringHeader(),
            }),
          },
        },
      },
    });
    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-response-header-enum',
          path: '/items',
          method: 'get',
          status: '200',
          header: 'x-mode',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('secret-example-value');
    expect(serialized).not.toContain('another-secret-example');
  });

  it('is deterministic across reordered paths, methods, statuses, headers and enum values without mutating inputs', () => {
    const beforeA = doc({
      '/z': {
        post: {
          responses: {
            '202': resp({ 'X-B': enumHeader(['b']), 'X-A': enumHeader(['a']) }),
            '201': resp({ 'X-C': enumHeader(['c']) }),
          },
        },
        get: { responses: { '200': resp({ 'X-G': enumHeader(['g']) }) } },
      },
      '/a': {
        get: {
          responses: { '200': resp({ 'X-Two': enumHeader(['2']), 'X-One': enumHeader(['1']) }) },
        },
      },
    });
    const beforeB = doc({
      '/a': {
        get: {
          responses: { '200': resp({ 'X-One': enumHeader(['1']), 'X-Two': enumHeader(['2']) }) },
        },
      },
      '/z': {
        get: { responses: { '200': resp({ 'X-G': enumHeader(['g']) }) } },
        post: {
          responses: {
            '201': resp({ 'X-C': enumHeader(['c']) }),
            '202': resp({ 'X-A': enumHeader(['a']), 'X-B': enumHeader(['b']) }),
          },
        },
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': resp({
              'X-One': enumHeader(['z', '1', 'a']),
              'X-Two': openStringHeader(),
            }),
          },
        },
      },
      '/z': {
        get: { responses: { '200': resp({ 'X-G': enumHeader(['g', 'h']) }) } },
        post: {
          responses: {
            '201': resp({ 'X-C': openStringHeader() }),
            '202': resp({ 'X-A': enumHeader(['a', 'aa']), 'X-B': enumHeader(['b', 'bb']) }),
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
        code: 'expanded-response-header-enum',
        path: '/a',
        method: 'get',
        status: '200',
        header: 'x-one',
        addedValues: ['a', 'z'],
        addedCount: 2,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-response-header-enum',
        path: '/a',
        method: 'get',
        status: '200',
        header: 'x-two',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'expanded-response-header-enum',
        path: '/z',
        method: 'get',
        status: '200',
        header: 'x-g',
        addedValues: ['h'],
        addedCount: 1,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-response-header-enum',
        path: '/z',
        method: 'post',
        status: '201',
        header: 'x-c',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'expanded-response-header-enum',
        path: '/z',
        method: 'post',
        status: '202',
        header: 'x-a',
        addedValues: ['aa'],
        addedCount: 1,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'expanded-response-header-enum',
        path: '/z',
        method: 'post',
        status: '202',
        header: 'x-b',
        addedValues: ['bb'],
        addedCount: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(beforeA).toEqual(snapshot);
  });

  it('marks duplicate identities, unresolved references and mixed valid and unsupported documents inconclusive', () => {
    const valid = doc({
      '/a': { get: { responses: { '200': resp({ 'X-Ok': enumHeader(['ok']) }) } } },
    });
    const inconclusiveCases = [
      // Duplicate case-variant header names
      doc({
        '/a': {
          get: {
            responses: {
              '200': resp({ 'X-Rate-Limit': enumHeader(['a']), 'x-rate-limit': enumHeader(['b']) }),
            },
          },
        },
      }),
      // Duplicate enum values (exact)
      doc({
        '/a': {
          get: {
            responses: { '200': resp({ 'X-Dup': enumHeader(['ok', 'ok']) }) },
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
      doc({
        '/a': {
          get: {
            responses: { '404': resp({ 'X-Err': { $ref: '#/components/headers/Err' } }) },
          },
        },
      }),
      // Unsupported OpenAPI versions
      doc(
        { '/a': { get: { responses: { '200': resp({ 'X-Ok': enumHeader(['ok']) }) } } } },
        '3.0.3',
      ),
      { openapi: '2.0', paths: {} },
      // Unsupported header schemas
      doc({
        '/a': {
          get: {
            responses: { '200': resp({ 'X-Missing-Schema': {} }) },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': resp({
                'X-Content-Header': { content: { 'text/plain': { schema: { type: 'string' } } } },
              }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: { '200': resp({ 'X-Int': { schema: { type: 'integer', enum: [1, 2] } } }) },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: { '200': resp({ 'X-TypeArray': { schema: { type: ['string', 'null'] } } }) },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: { '200': resp({ 'X-Empty': { schema: { type: 'string', enum: [] } } }) },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': resp({ 'X-MixedEnum': { schema: { type: 'string', enum: ['ok', 1] } } }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': resp({ 'X-ExtraKey': { schema: { type: 'string', pattern: '^[a-z]+$' } } }),
            },
          },
        },
      }),
      // Invalid header names and shapes
      doc({ '/a': { get: { responses: { '200': resp({ ' X-Bad': enumHeader(['a']) }) } } } }),
      doc({ '/a': { get: { responses: { '200': resp({ '': enumHeader(['a']) }) } } } }),
      doc({ '/a': { get: { responses: { '200': resp({ 'X-Bad': null }) } } } }),
      doc({ '/a': { get: { responses: { '200': resp({ 'X-Bad': { 'x-ext': true } }) } } } }),
      // Unsupported response keys
      doc({ '/a': { get: { responses: { default: resp() } } } }),
      doc({ '/a': { get: { responses: { '2XX': resp() } } } }),
    ];
    for (const candidate of inconclusiveCases) {
      expect(compare(valid, candidate)).toEqual({
        validatorVersion: OPENAPI_RESPONSE_HEADER_ENUMS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(candidate, valid)).toEqual({
        validatorVersion: OPENAPI_RESPONSE_HEADER_ENUMS_VERSION,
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
              responses: {
                '200': resp({ 'X-Long': openStringHeader({ description: 'a'.repeat(513) }) }),
              },
            },
          },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');
    expect(
      JSON.stringify(
        compare(doc({ '/a': { get: { responses: { '200': resp() } } } }), {
          openapi: '3.1.0',
          paths: {},
          secret: 'sensitive data',
        }),
      ),
    ).not.toContain('sensitive data');
  });
});
