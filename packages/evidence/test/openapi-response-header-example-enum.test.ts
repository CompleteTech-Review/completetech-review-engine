import { describe, expect, it, vi } from 'vitest';
import {
  OPENAPI_RESPONSE_HEADER_EXAMPLE_ENUM_VERSION,
  compareOpenApiResponseHeaderExampleEnum,
} from '../src/openapi-response-header-example-enum.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const response = (headers?: Record<string, unknown>, extra?: Record<string, unknown>) => ({
  description: 'Response',
  ...(headers === undefined ? {} : { headers }),
  ...extra,
});

const scalarEnum = (type: string, values: unknown[]) => ({ type, enum: values });

const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseHeaderExampleEnum(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_HEADER_EXAMPLE_ENUM_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response header example enum fit', () => {
  it('reports a newly inconsistent singular header example when the enum narrows', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'X-Cache-Mode': {
                schema: scalarEnum('string', ['hit', 'miss']),
                example: 'miss',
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
            '200': response({
              'X-Cache-Mode': {
                schema: scalarEnum('string', ['hit']),
                example: 'miss',
              },
            }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_EXAMPLE_ENUM_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-response-header-example-enum',
          path: '/items',
          method: 'get',
          status: '200',
          header: 'x-cache-mode',
          exampleLocation: 'example',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports newly inconsistent retained named examples on a header', () => {
    const before = doc(
      {
        '/orders': {
          post: {
            responses: {
              '201': response({
                'X-Tier': {
                  schema: scalarEnum('string', ['standard', 'priority']),
                  examples: {
                    keptValid: { summary: 'Standard tier', value: 'standard' },
                    nowBroken: { description: 'Priority tier', value: 'priority' },
                  },
                },
              }),
            },
          },
        },
      },
      '3.1.0',
    );
    const after = doc(
      {
        '/orders': {
          post: {
            responses: {
              '201': response({
                'X-Tier': {
                  schema: scalarEnum('string', ['standard']),
                  examples: {
                    keptValid: { summary: 'Standard tier', value: 'standard' },
                    nowBroken: { description: 'Priority tier', value: 'priority' },
                  },
                },
              }),
            },
          },
        },
      },
      '3.1.0',
    );

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_EXAMPLE_ENUM_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-response-header-example-enum',
          path: '/orders',
          method: 'post',
          status: '201',
          header: 'x-tier',
          exampleLocation: 'examples',
          exampleName: 'nowBroken',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('matches case-only header renames case-insensitively and still detects newly inconsistent examples', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'X-Cache-Mode': {
                schema: scalarEnum('string', ['hit', 'miss']),
                example: 'miss',
              },
              'X-Region-Code': {
                schema: scalarEnum('string', ['us', 'eu']),
                examples: { primary: { value: 'eu' } },
              },
            }),
          },
        },
      },
    });
    const afterValid = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'x-cache-mode': {
                schema: scalarEnum('string', ['hit', 'miss']),
                example: 'miss',
              },
              'x-region-code': {
                schema: scalarEnum('string', ['us', 'eu']),
                examples: { primary: { value: 'eu' } },
              },
            }),
          },
        },
      },
    });
    expect(compare(before, afterValid)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_EXAMPLE_ENUM_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    const afterNarrowed = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'x-cache-mode': {
                schema: scalarEnum('string', ['hit']),
                example: 'miss',
              },
              'x-region-code': {
                schema: scalarEnum('string', ['us']),
                examples: { primary: { value: 'eu' } },
              },
            }),
          },
        },
      },
    });
    expect(compare(before, afterNarrowed)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_EXAMPLE_ENUM_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-response-header-example-enum',
          path: '/items',
          method: 'get',
          status: '200',
          header: 'x-cache-mode',
          exampleLocation: 'example',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'invalid-response-header-example-enum',
          path: '/items',
          method: 'get',
          status: '200',
          header: 'x-region-code',
          exampleLocation: 'examples',
          exampleName: 'primary',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('keeps distinct response status codes independent including non-2xx explicit codes', () => {
    const before = doc({
      '/jobs': {
        post: {
          responses: {
            '200': response({
              'X-Mode': { schema: scalarEnum('string', ['sync', 'async']), example: 'sync' },
            }),
            '201': response({
              'X-Mode': { schema: scalarEnum('string', ['sync', 'async']), example: 'async' },
            }),
            '429': response({
              'X-Retry-Reason': {
                schema: scalarEnum('string', ['burst', 'quota']),
                example: 'quota',
              },
            }),
          },
        },
      },
    });
    const after = doc({
      '/jobs': {
        post: {
          responses: {
            '200': response({
              'X-Mode': { schema: scalarEnum('string', ['sync']), example: 'sync' },
            }),
            '201': response({
              'X-Mode': { schema: scalarEnum('string', ['sync']), example: 'async' },
            }),
            '429': response({
              'X-Retry-Reason': {
                schema: scalarEnum('string', ['burst']),
                example: 'quota',
              },
            }),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-header-example-enum',
        path: '/jobs',
        method: 'post',
        status: '201',
        header: 'x-mode',
        exampleLocation: 'example',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-response-header-example-enum',
        path: '/jobs',
        method: 'post',
        status: '429',
        header: 'x-retry-reason',
        exampleLocation: 'example',
        evidenceLevel: 'static_tool',
      },
    ]);

    const statusChangedBefore = doc({
      '/jobs': {
        get: {
          responses: {
            '200': response({
              'X-Mode': { schema: scalarEnum('string', ['a', 'b']), example: 'b' },
            }),
          },
        },
      },
    });
    const statusChangedAfter = doc({
      '/jobs': {
        get: {
          responses: {
            '201': response({
              'X-Mode': { schema: scalarEnum('string', ['a']), example: 'b' },
            }),
          },
        },
      },
    });
    expect(compare(statusChangedBefore, statusChangedAfter).diagnostics).toEqual([]);
  });

  it('produces no diagnostic when an example edit restores compatibility with the updated enum', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'X-Version': {
                schema: scalarEnum('string', ['v1', 'v2']),
                example: 'v1',
              },
              'X-Policy': {
                schema: scalarEnum('string', ['strict', 'legacy']),
                examples: {
                  defaultPolicy: { value: 'legacy' },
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
            '200': response({
              'X-Version': {
                schema: scalarEnum('string', ['v2']),
                example: 'v2',
              },
              'X-Policy': {
                schema: scalarEnum('string', ['strict']),
                examples: {
                  defaultPolicy: { value: 'strict' },
                },
              },
            }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_EXAMPLE_ENUM_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports newly introduced enums on scalar schemas and newly invalid example edits, while ignoring preexisting mismatches', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'X-Added-Enum': {
                schema: { type: 'string' },
                example: 'legacy',
              },
              'X-Edited-Bad': {
                schema: scalarEnum('string', ['open', 'closed']),
                example: 'open',
              },
              'X-Preexisting-Bad': {
                schema: scalarEnum('string', ['open']),
                example: 'already-bad',
              },
              'X-Preexisting-Wrong-Type': {
                schema: { type: 'string' },
                example: 42,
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
            '200': response({
              'X-Added-Enum': {
                schema: scalarEnum('string', ['current']),
                example: 'legacy',
              },
              'X-Edited-Bad': {
                schema: scalarEnum('string', ['open', 'closed']),
                example: 'secret-bad-example',
              },
              'X-Preexisting-Bad': {
                schema: scalarEnum('string', ['open']),
                example: 'still-bad',
              },
              'X-Preexisting-Wrong-Type': {
                schema: scalarEnum('string', ['42']),
                example: 42,
              },
            }),
          },
        },
      },
    });

    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_EXAMPLE_ENUM_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-response-header-example-enum',
          path: '/items',
          method: 'get',
          status: '200',
          header: 'x-added-enum',
          exampleLocation: 'example',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'invalid-response-header-example-enum',
          path: '/items',
          method: 'get',
          status: '200',
          header: 'x-edited-bad',
          exampleLocation: 'example',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('secret-bad-example');
  });

  it('enforces type-sensitive equality including falsy scalars, negative zero, and integer vs number', () => {
    const before = doc({
      '/typed': {
        get: {
          responses: {
            '200': response({
              'X-Flag': { schema: scalarEnum('boolean', [false, true]), example: false },
              'X-Count': { schema: scalarEnum('integer', [0, 1]), example: 0 },
              'X-Ratio': { schema: scalarEnum('number', [0, 0.5]), example: -0 },
              'X-Null': { schema: scalarEnum('null', [null]), example: null },
              'X-Label': { schema: scalarEnum('string', ['0', 'false', 'null']), example: '0' },
              'X-Fraction': { schema: scalarEnum('number', [1, 1.5]), example: 1.5 },
            }),
          },
        },
      },
    });
    expect(compare(before, before)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_EXAMPLE_ENUM_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    const after = doc({
      '/typed': {
        get: {
          responses: {
            '200': response({
              'X-Flag': { schema: scalarEnum('boolean', [false, true]), example: 'false' },
              'X-Count': { schema: scalarEnum('integer', [0, 1]), example: '0' },
              'X-Ratio': { schema: scalarEnum('number', [0, 0.5]), example: false },
              'X-Null': { schema: scalarEnum('null', [null]), example: 'null' },
              'X-Label': { schema: scalarEnum('string', ['0', 'false', 'null']), example: 0 },
              'X-Fraction': { schema: scalarEnum('integer', [1, 2]), example: 1.5 },
            }),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-header-example-enum',
        path: '/typed',
        method: 'get',
        status: '200',
        header: 'x-count',
        exampleLocation: 'example',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-response-header-example-enum',
        path: '/typed',
        method: 'get',
        status: '200',
        header: 'x-flag',
        exampleLocation: 'example',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-response-header-example-enum',
        path: '/typed',
        method: 'get',
        status: '200',
        header: 'x-fraction',
        exampleLocation: 'example',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-response-header-example-enum',
        path: '/typed',
        method: 'get',
        status: '200',
        header: 'x-label',
        exampleLocation: 'example',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-response-header-example-enum',
        path: '/typed',
        method: 'get',
        status: '200',
        header: 'x-null',
        exampleLocation: 'example',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-response-header-example-enum',
        path: '/typed',
        method: 'get',
        status: '200',
        header: 'x-ratio',
        exampleLocation: 'example',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('handles absent, removed, added, renamed, and valueless examples without false positives', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'X-No-Example': { schema: scalarEnum('string', ['a', 'b']) },
              'X-Empty-Examples': { schema: scalarEnum('string', ['a', 'b']), examples: {} },
              'X-Valueless': {
                schema: scalarEnum('string', ['a', 'b']),
                examples: { draft: { summary: 'No value yet' } },
              },
              'X-Removed-Example': {
                schema: scalarEnum('string', ['a', 'b']),
                example: 'b',
              },
              'X-Added-Example': {
                schema: scalarEnum('string', ['a', 'b']),
              },
              'X-Renamed-Example': {
                schema: scalarEnum('string', ['a', 'b']),
                examples: { oldName: { value: 'b' } },
              },
            }),
            '204': response(),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'X-No-Example': { schema: scalarEnum('string', ['a']) },
              'X-Empty-Examples': { schema: scalarEnum('string', ['a']), examples: {} },
              'X-Valueless': {
                schema: scalarEnum('string', ['a']),
                examples: { draft: { summary: 'Still no value' } },
              },
              'X-Removed-Example': {
                schema: scalarEnum('string', ['a']),
              },
              'X-Added-Example': {
                schema: scalarEnum('string', ['a']),
                example: 'b',
              },
              'X-Renamed-Example': {
                schema: scalarEnum('string', ['a']),
                examples: { newName: { value: 'b' } },
              },
            }),
            '204': response({}),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_EXAMPLE_ENUM_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('returns inconclusive for duplicate folded headers on either document', () => {
    const clean = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'X-Mode': { schema: scalarEnum('string', ['a']), example: 'a' },
            }),
          },
        },
      },
    });
    const duplicated = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'X-Mode': { schema: scalarEnum('string', ['a']), example: 'a' },
              'x-mode': { schema: scalarEnum('string', ['a']), example: 'a' },
            }),
          },
        },
      },
    });

    expect(compare(clean, duplicated)).toEqual(inconclusive);
    expect(compare(duplicated, clean)).toEqual(inconclusive);
  });

  it('returns inconclusive for unsupported content-based header serialization', () => {
    const schemaBased = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'X-Meta': { schema: scalarEnum('string', ['a']), example: 'a' },
            }),
          },
        },
      },
    });
    const contentBased = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'X-Meta': {
                content: {
                  'application/json': {
                    schema: scalarEnum('string', ['a']),
                    example: 'a',
                  },
                },
              },
            }),
          },
        },
      },
    });
    const bothSchemaAndContent = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'X-Meta': {
                schema: scalarEnum('string', ['a']),
                content: {
                  'application/json': { schema: scalarEnum('string', ['a']) },
                },
              },
            }),
          },
        },
      },
    });

    expect(compare(schemaBased, contentBased)).toEqual(inconclusive);
    expect(compare(contentBased, schemaBased)).toEqual(inconclusive);
    expect(compare(schemaBased, bothSchemaAndContent)).toEqual(inconclusive);
  });

  it('returns inconclusive for unresolved references, schema composition, and externalValue without HTTP calls', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      const valid = doc({
        '/items': {
          get: {
            responses: {
              '200': response({
                'X-Mode': { schema: scalarEnum('string', ['a']), example: 'a' },
              }),
            },
          },
        },
      });

      const unsupportedDocs = [
        // Response $ref
        doc({ '/items': { get: { responses: { '200': { $ref: '#/components/responses/Ok' } } } } }),
        // Header $ref
        doc({
          '/items': {
            get: {
              responses: { '200': response({ 'X-Mode': { $ref: '#/components/headers/Mode' } }) },
            },
          },
        }),
        // Schema $ref (top-level and nested)
        doc({
          '/items': {
            get: {
              responses: {
                '200': response({
                  'X-Mode': { schema: { $ref: '#/components/schemas/Mode' }, example: 'a' },
                }),
              },
            },
          },
        }),
        doc({
          '/items': {
            get: {
              responses: {
                '200': response({
                  'X-Mode': {
                    schema: { type: 'array', items: { $ref: '#/components/schemas/Mode' } },
                  },
                }),
              },
            },
          },
        }),
        // Example $ref
        doc({
          '/items': {
            get: {
              responses: {
                '200': response({
                  'X-Mode': {
                    schema: scalarEnum('string', ['a']),
                    examples: { sample: { $ref: '#/components/examples/ModeSample' } },
                  },
                }),
              },
            },
          },
        }),
        // External example URL (must never be fetched)
        doc({
          '/items': {
            get: {
              responses: {
                '200': response({
                  'X-Mode': {
                    schema: scalarEnum('string', ['a']),
                    examples: {
                      remote: { externalValue: 'https://example.invalid/header-example.txt' },
                    },
                  },
                }),
              },
            },
          },
        }),
        // Schema composition
        doc({
          '/items': {
            get: {
              responses: {
                '200': response({
                  'X-Mode': {
                    schema: { oneOf: [scalarEnum('string', ['a'])] },
                    example: 'a',
                  },
                }),
              },
            },
          },
        }),
        // Mutually exclusive example and examples
        doc({
          '/items': {
            get: {
              responses: {
                '200': response({
                  'X-Mode': {
                    schema: scalarEnum('string', ['a']),
                    example: 'a',
                    examples: { sample: { value: 'a' } },
                  },
                }),
              },
            },
          },
        }),
        // Status range and default response
        doc({ '/items': { get: { responses: { '2XX': response({}) } } } }),
        doc({ '/items': { get: { responses: { default: response({}) } } } }),
        // Unsafe header name / example name
        doc({
          '/items': {
            get: {
              responses: {
                '200': response({
                  'Bad Header': { schema: scalarEnum('string', ['a']), example: 'a' },
                }),
              },
            },
          },
        }),
        doc({
          '/items': {
            get: {
              responses: {
                '200': response({
                  'X-Mode': {
                    schema: scalarEnum('string', ['a']),
                    examples: { 'bad name\n': { value: 'a' } },
                  },
                }),
              },
            },
          },
        }),
        // Malformed or unsupported enum schemas
        doc({
          '/items': {
            get: {
              responses: {
                '200': response({
                  'X-Mode': { schema: { type: 'string', enum: [] }, example: 'a' },
                }),
              },
            },
          },
        }),
        doc({
          '/items': {
            get: {
              responses: {
                '200': response({
                  'X-Mode': { schema: { type: 'string', enum: ['a', 'a'] }, example: 'a' },
                }),
              },
            },
          },
        }),
        doc({
          '/items': {
            get: {
              responses: {
                '200': response({
                  'X-Mode': { schema: { type: 'number', enum: [0, -0] }, example: 0 },
                }),
              },
            },
          },
        }),
        doc({
          '/items': {
            get: {
              responses: {
                '200': response({
                  'X-Mode': { schema: { type: 'integer', enum: [1.5] }, example: 1 },
                }),
              },
            },
          },
        }),
        doc({
          '/items': {
            get: {
              responses: {
                '200': response({
                  'X-Mode': { schema: { enum: ['a'] }, example: 'a' },
                }),
              },
            },
          },
        }),
        doc({
          '/items': {
            get: {
              responses: {
                '200': response({
                  'X-Mode': {
                    schema: { type: 'string', enum: ['a'], nullable: true },
                    example: 'a',
                  },
                }),
              },
            },
          },
        }),
        // Unsupported non-simple header style and unsupported OpenAPI version
        doc({
          '/items': {
            get: {
              responses: {
                '200': response({
                  'X-Mode': {
                    style: 'form',
                    schema: scalarEnum('string', ['a']),
                    example: 'a',
                  },
                }),
              },
            },
          },
        }),
        doc({}, '3.2.0'),
      ];

      for (const candidate of unsupportedDocs) {
        expect(compare(valid, candidate)).toEqual(inconclusive);
        expect(compare(candidate, valid)).toEqual(inconclusive);
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('returns inconclusive when a constrained non-enum header transitions to an enum with an inconsistent example', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'X-Mode': {
                schema: { type: 'string', minLength: 3 },
                example: 'ab',
              },
            }),
          },
        },
      },
    });
    const afterInconsistent = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'X-Mode': {
                schema: scalarEnum('string', ['abc']),
                example: 'ab',
              },
            }),
          },
        },
      },
    });
    const afterConsistent = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'X-Mode': {
                schema: scalarEnum('string', ['abc']),
                example: 'abc',
              },
            }),
          },
        },
      },
    });

    expect(compare(before, afterInconsistent)).toEqual(inconclusive);
    expect(compare(before, afterConsistent)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_EXAMPLE_ENUM_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('rejects non-JSON graphs and supports null-prototype objects without breaking on body refs', () => {
    const sparse: unknown[] = [];
    sparse[1] = 'x';
    for (const bad of [
      { ...doc({}), bad: Number.NaN },
      { ...doc({}), bad: Number.POSITIVE_INFINITY },
      { ...doc({}), bad: new Date() },
      { ...doc({}), bad: sparse },
    ]) {
      expect(() => compare(bad, doc({}))).toThrow('invalid or oversized input');
    }

    const nullProtoHeader = Object.assign(Object.create(null) as Record<string, unknown>, {
      schema: Object.assign(Object.create(null) as Record<string, unknown>, {
        type: 'string',
        enum: ['a', 'b'],
      }),
      example: 'b',
    });
    const nullProtoHeaders = Object.assign(Object.create(null) as Record<string, unknown>, {
      'X-Mode': nullProtoHeader,
    });
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response(nullProtoHeaders, {
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Item' } } },
            }),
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
                'x-mode': { schema: scalarEnum('string', ['a']), example: 'b' },
              },
              {
                content: { 'application/json': { schema: { $ref: '#/components/schemas/Item' } } },
              },
            ),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_EXAMPLE_ENUM_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-response-header-example-enum',
          path: '/items',
          method: 'get',
          status: '200',
          header: 'x-mode',
          exampleLocation: 'example',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('never leaks header values, enum values, summaries, or descriptions into diagnostics', () => {
    const before = doc({
      '/secrets': {
        get: {
          responses: {
            '200': response({
              'X-Auth-Tier': {
                description: 'sensitive header description',
                schema: scalarEnum('string', ['allowed-secret-value']),
                examples: {
                  primary: {
                    summary: 'sensitive summary text',
                    description: 'sensitive example description',
                    value: 'allowed-secret-value',
                  },
                },
              },
            }),
          },
        },
      },
    });
    const after = doc({
      '/secrets': {
        get: {
          responses: {
            '200': response({
              'X-Auth-Tier': {
                description: 'updated header description',
                schema: scalarEnum('string', ['allowed-secret-value']),
                examples: {
                  primary: {
                    summary: 'updated summary text',
                    description: 'updated example description',
                    value: 'leaked-header-token',
                  },
                },
              },
            }),
          },
        },
      },
    });

    const result = compare(before, after);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toHaveLength(1);
    const serialized = JSON.stringify(result);
    for (const secret of [
      'allowed-secret-value',
      'leaked-header-token',
      'sensitive header description',
      'updated header description',
      'sensitive summary text',
      'updated summary text',
      'sensitive example description',
      'updated example description',
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('bounds inputs, avoids mutation, ignores unrelated non-enum headers, and sorts deterministically', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    expect(() => compare({ ...doc({}), extra: 'x'.repeat(513) }, doc({}))).toThrow(
      'invalid or oversized input',
    );

    const beforeA = doc({
      '/z': {
        post: {
          responses: {
            '201': response({
              'X-Request-Id': { schema: { type: 'string', format: 'uuid' }, example: 'u-1' },
              'X-B': { schema: scalarEnum('string', ['x', 'y']), example: 'y' },
              'X-A': {
                schema: scalarEnum('integer', [1, 2]),
                examples: { two: { value: 2 }, one: { value: 1 } },
              },
            }),
          },
        },
      },
      '/a': {
        get: {
          responses: {
            '200': response({
              'X-Mode': { schema: scalarEnum('string', ['on', 'off']), example: 'off' },
            }),
          },
        },
      },
    });
    const afterA = doc({
      '/z': {
        post: {
          responses: {
            '201': response({
              'X-Request-Id': { schema: { type: 'string', format: 'uuid' }, example: 'u-2' },
              'X-B': { schema: scalarEnum('string', ['x']), example: 'y' },
              'X-A': {
                schema: scalarEnum('integer', [1]),
                examples: { two: { value: 2 }, one: { value: 1 } },
              },
            }),
          },
        },
      },
      '/a': {
        get: {
          responses: {
            '200': response({
              'X-Mode': { schema: scalarEnum('string', ['on']), example: 'off' },
            }),
          },
        },
      },
    });
    const afterReordered = doc({
      '/a': {
        get: {
          responses: {
            '200': response({
              'x-mode': { schema: scalarEnum('string', ['on']), example: 'off' },
            }),
          },
        },
      },
      '/z': {
        post: {
          responses: {
            '201': response({
              'x-a': {
                schema: scalarEnum('integer', [1]),
                examples: { one: { value: 1 }, two: { value: 2 } },
              },
              'x-b': { schema: scalarEnum('string', ['x']), example: 'y' },
              'X-Request-Id': { schema: { type: 'string', format: 'uuid' }, example: 'u-2' },
            }),
          },
        },
      },
    });

    const snapshot = structuredClone(beforeA);
    const resultA = compare(beforeA, afterA);
    const resultB = compare(beforeA, afterReordered);
    expect(beforeA).toEqual(snapshot);
    expect(resultA).toEqual(resultB);
    expect(resultA.diagnostics).toEqual([
      {
        code: 'invalid-response-header-example-enum',
        path: '/a',
        method: 'get',
        status: '200',
        header: 'x-mode',
        exampleLocation: 'example',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-response-header-example-enum',
        path: '/z',
        method: 'post',
        status: '201',
        header: 'x-a',
        exampleLocation: 'examples',
        exampleName: 'two',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-response-header-example-enum',
        path: '/z',
        method: 'post',
        status: '201',
        header: 'x-b',
        exampleLocation: 'example',
        evidenceLevel: 'static_tool',
      },
    ]);
  });
});
