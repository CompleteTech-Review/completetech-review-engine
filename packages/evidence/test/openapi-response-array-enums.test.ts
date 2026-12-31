import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_ARRAY_ENUMS_MAX_ADDED_VALUES,
  OPENAPI_RESPONSE_ARRAY_ENUMS_MAX_DIAGNOSTICS,
  OPENAPI_RESPONSE_ARRAY_ENUMS_VERSION,
  compareOpenApiResponseArrayEnums,
} from '../src/openapi-response-array-enums.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });
const arrayResponse = (
  items: Record<string, unknown>,
  arrayExtra?: Record<string, unknown>,
  mediaExtra?: Record<string, unknown>,
) => ({
  description: 'Response',
  content: {
    'application/json': {
      ...mediaExtra,
      schema: {
        type: 'array',
        items,
        ...arrayExtra,
      },
    },
  },
});

const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseArrayEnums(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_ARRAY_ENUMS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response array item enums', () => {
  it('reports newly permitted primitive elements inside a closed item enum', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': arrayResponse({ type: 'string', enum: ['open', 'closed'] }),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': arrayResponse({
              type: 'string',
              enum: ['open', 'pending', 'closed', 'archived'],
            }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_ARRAY_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'expanded-response-array-item-enum',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          location: 'items',
          addedValues: ['archived', 'pending'],
          addedCount: 2,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('compares mixed number, string, boolean and null values by JSON scalar identity', () => {
    const before = doc({
      '/values': {
        get: {
          responses: {
            '200': arrayResponse({ enum: [1, '1', true, null, 0] }),
          },
        },
      },
    });
    const after = doc({
      '/values': {
        get: {
          responses: {
            '200': arrayResponse({ enum: ['true', 'null', -0, 1.0, '1', 2, false, true, null] }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_ARRAY_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'expanded-response-array-item-enum',
          path: '/values',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          location: 'items',
          addedValues: [false, 2, 'null', 'true'],
          addedCount: 4,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('treats reordered members, identical sets and narrowing as no growth', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': arrayResponse({ enum: ['z', 10, 2, true, 'a'] }),
            '201': arrayResponse({ type: 'string', enum: ['a', 'b', 'c'] }),
            '202': arrayResponse({ type: 'integer', enum: [1, 2] }),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': arrayResponse({ enum: ['a', true, 2, 'z', 10] }),
            '201': arrayResponse({ type: 'string', enum: ['a', 'c'] }),
            '202': arrayResponse({ type: 'integer', enum: [2, 1] }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_ARRAY_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('handles removal of a closed item enum separately from member growth', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': arrayResponse({ type: 'string', enum: ['open', 'closed'] }),
            '201': arrayResponse({ type: 'string', enum: ['open'] }),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': arrayResponse({ type: 'string' }),
            '201': arrayResponse({ type: 'string', enum: ['open', 'pending'] }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_ARRAY_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-response-array-item-enum',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          location: 'items',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'expanded-response-array-item-enum',
          path: '/orders',
          method: 'get',
          status: '201',
          mediaType: 'application/json',
          location: 'items',
          addedValues: ['pending'],
          addedCount: 1,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('keeps item enum location distinct from an enum on the array itself', () => {
    const before = doc({
      '/matrix': {
        get: {
          responses: {
            '200': arrayResponse({ type: 'string' }, { enum: [['a'], ['b']] }),
          },
        },
      },
    });
    const after = doc({
      '/matrix': {
        get: {
          responses: {
            '200': arrayResponse({ type: 'string' }, { enum: [['a'], ['b'], ['c']] }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_ARRAY_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports only additions when an item enum both drops and adds members', () => {
    const before = doc({
      '/tags': {
        post: {
          responses: {
            '200': arrayResponse({ type: 'string', enum: ['alpha', 'beta'] }),
          },
        },
      },
    });
    const after = doc({
      '/tags': {
        post: {
          responses: {
            '200': arrayResponse({ type: 'string', enum: ['alpha', 'gamma'] }),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'expanded-response-array-item-enum',
        path: '/tags',
        method: 'post',
        status: '200',
        mediaType: 'application/json',
        location: 'items',
        addedValues: ['gamma'],
        addedCount: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores unrelated request edits and matches method, path, status and JSON media type', () => {
    const before = doc({
      '/orders': {
        post: {
          operationId: 'createOrderV1',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { type: 'object', properties: { note: { type: 'string' } } },
              },
            },
          },
          responses: {
            '200': {
              description: 'OK',
              content: {
                'Application/JSON': {
                  schema: { type: 'array', items: { type: 'string', enum: ['a'] } },
                },
              },
            },
            '201': arrayResponse({ type: 'string', enum: ['created'] }),
          },
        },
        get: {
          responses: {
            '200': arrayResponse({ type: 'string', enum: ['read'] }),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          operationId: 'createOrderV2',
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: { type: 'object', properties: { memo: { type: 'string' } } },
              },
            },
          },
          responses: {
            '200': arrayResponse({ type: 'string', enum: ['a', 'b'] }),
            '201': arrayResponse({ type: 'string', enum: ['created'] }),
          },
        },
        get: {
          responses: {
            '200': arrayResponse({ type: 'string', enum: ['read'] }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_ARRAY_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'expanded-response-array-item-enum',
          path: '/orders',
          method: 'post',
          status: '200',
          mediaType: 'application/json',
          location: 'items',
          addedValues: ['b'],
          addedCount: 1,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores removed operations, removed statuses, non-JSON media types and non-array schemas', () => {
    const before = doc({
      '/gone': { get: { responses: { '200': arrayResponse({ type: 'string', enum: ['a'] }) } } },
      '/kept': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              content: { 'text/plain': { schema: { type: 'string' } } },
            },
            '201': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { id: { type: 'string' } } },
                },
              },
            },
            '204': { description: 'No content' },
          },
        },
      },
    });
    const after = doc({
      '/kept': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              content: { 'text/plain': { schema: { type: 'string' } } },
            },
            '201': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { id: { type: 'string' } } },
                },
              },
            },
            '204': { description: 'No content' },
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_ARRAY_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('returns inconclusive for duplicate media type spellings differing only by case', () => {
    const valid = doc({
      '/a': { get: { responses: { '200': arrayResponse({ type: 'string', enum: ['a'] }) } } },
    });
    const duplicate = doc({
      '/a': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: { type: 'array', items: { type: 'string', enum: ['a'] } },
                },
                'APPLICATION/JSON': {
                  schema: { type: 'array', items: { type: 'string', enum: ['a'] } },
                },
              },
            },
          },
        },
      },
    });

    expect(compare(duplicate, valid)).toEqual(inconclusive);
    expect(compare(valid, duplicate)).toEqual(inconclusive);
  });

  it('returns inconclusive for absent schemas, tuple schemas and composite branches', () => {
    const valid = doc({
      '/a': { get: { responses: { '200': arrayResponse({ type: 'string', enum: ['a'] }) } } },
    });

    for (const candidate of [
      // Absent schema on application/json
      doc({
        '/a': {
          get: {
            responses: { '200': { description: 'OK', content: { 'application/json': {} } } },
          },
        },
      }),
      // Missing items schema on array
      doc({
        '/a': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: { 'application/json': { schema: { type: 'array' } } },
              },
            },
          },
        },
      }),
      // Tuple validation via array items or prefixItems
      doc({
        '/a': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': {
                    schema: { type: 'array', items: [{ type: 'string', enum: ['a'] }] },
                  },
                },
              },
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': arrayResponse({ type: 'string', enum: ['a'] }, { prefixItems: [] }),
            },
          },
        },
      }),
      // Composite branches on response schema and item schema
      doc({
        '/a': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: { 'application/json': { schema: { oneOf: [] } } },
              },
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': arrayResponse({ type: 'string', enum: ['a'] }, { anyOf: [] }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': arrayResponse({ oneOf: [{ type: 'string', enum: ['a'] }] }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': arrayResponse({ $ref: '#/components/schemas/Item' }),
            },
          },
        },
      }),
      // Response changed from array to non-array
      doc({
        '/a': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: { 'application/json': { schema: { type: 'string' } } },
              },
            },
          },
        },
      }),
    ]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('returns inconclusive for malformed and incomplete inputs', () => {
    const valid = doc({
      '/a': { get: { responses: { '200': arrayResponse({ type: 'string', enum: ['a'] }) } } },
    });

    for (const candidate of [
      null,
      {},
      doc({}, '2.0'),
      doc({ '/a': { get: { responses: { default: arrayResponse({ enum: ['a'] }) } } } }),
      doc({ '/a': { get: { responses: { '2XX': arrayResponse({ enum: ['a'] }) } } } }),
      doc({ '/a': { get: { responses: { '200': { $ref: '#/components/responses/Ok' } } } } }),
      // Duplicate enum by JSON scalar identity (-0 and 0, 1 and 1.0)
      doc({ '/a': { get: { responses: { '200': arrayResponse({ enum: [0, -0] }) } } } }),
      doc({ '/a': { get: { responses: { '200': arrayResponse({ enum: [1, 1.0] }) } } } }),
      doc({ '/a': { get: { responses: { '200': arrayResponse({ enum: ['a', 'a'] }) } } } }),
      // Empty or non-primitive enum members
      doc({ '/a': { get: { responses: { '200': arrayResponse({ enum: [] }) } } } }),
      doc({ '/a': { get: { responses: { '200': arrayResponse({ enum: [{}] }) } } } }),
      doc({ '/a': { get: { responses: { '200': arrayResponse({ enum: [['a']] }) } } } }),
      // Type mismatch between item type and enum member
      doc({
        '/a': {
          get: { responses: { '200': arrayResponse({ type: 'string', enum: ['a', 1] }) } },
        },
      }),
      doc({
        '/a': {
          get: { responses: { '200': arrayResponse({ type: 'integer', enum: [1.5] }) } },
        },
      }),
      // Unsupported extra item keyword
      doc({
        '/a': {
          get: {
            responses: {
              '200': arrayResponse({ type: 'string', enum: ['a'], nullable: true }),
            },
          },
        },
      }),
      // Non-record requestBody
      doc({
        '/a': {
          get: {
            requestBody: 'invalid',
            responses: { '200': arrayResponse({ type: 'string', enum: ['a'] }) },
          },
        },
      }),
      // Invalid media type key
      doc({
        '/a': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json; charset=utf-8': {
                    schema: { type: 'array', items: { enum: ['a'] } },
                  },
                },
              },
            },
          },
        },
      }),
    ]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('produces deterministic output across reordered keys and never mutates inputs', () => {
    const beforeA = doc({
      '/z': {
        post: {
          responses: {
            '201': arrayResponse({ enum: [1] }),
            '200': arrayResponse({ enum: ['x'] }),
          },
        },
      },
      '/a': {
        get: {
          responses: {
            '200': arrayResponse({ enum: ['open'] }),
          },
        },
      },
    });
    const beforeB = doc({
      '/a': {
        get: {
          responses: {
            '200': arrayResponse({ enum: ['open'] }),
          },
        },
      },
      '/z': {
        post: {
          responses: {
            '200': arrayResponse({ enum: ['x'] }),
            '201': arrayResponse({ enum: [1] }),
          },
        },
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': arrayResponse({ enum: ['closed', 'open'] }),
          },
        },
      },
      '/z': {
        post: {
          responses: {
            '200': arrayResponse({ enum: ['y', 'x'] }),
            '201': arrayResponse({ enum: [2, 1] }),
          },
        },
      },
    });

    const snapshot = structuredClone(beforeA);
    const resultA = compare(beforeA, after);
    const resultB = compare(beforeB, after);
    expect(resultA).toEqual(resultB);
    expect(beforeA).toEqual(snapshot);
    expect(
      resultA.diagnostics.map((d) => ('path' in d ? `${d.method} ${d.path} ${d.status}` : '')),
    ).toEqual(['get /a 200', 'post /z 200', 'post /z 201']);
  });

  it('bounds added values and total diagnostics and does not echo examples', () => {
    const manyAfterValues = [
      'seed',
      ...Array.from({ length: 120 }, (_, i) => `v${String(i).padStart(3, '0')}`),
    ];
    const cappedValues = compare(
      doc({
        '/many': {
          get: {
            responses: {
              '200': arrayResponse({ type: 'string', enum: ['seed'] }, undefined, {
                example: 'secret-sample',
              }),
            },
          },
        },
      }),
      doc({
        '/many': {
          get: {
            responses: {
              '200': arrayResponse({ type: 'string', enum: manyAfterValues }),
            },
          },
        },
      }),
    );

    expect(cappedValues.status).toBe('complete');
    expect(cappedValues.diagnostics).toHaveLength(1);
    const first = cappedValues.diagnostics[0];
    expect(first).toMatchObject({
      code: 'expanded-response-array-item-enum',
      addedCount: 120,
      valuesTruncated: true,
      evidenceLevel: 'static_tool',
    });
    if (first && first.code === 'expanded-response-array-item-enum') {
      expect(first.addedValues).toHaveLength(OPENAPI_RESPONSE_ARRAY_ENUMS_MAX_ADDED_VALUES);
    }
    expect(JSON.stringify(cappedValues)).not.toContain('secret-sample');

    const beforePaths: Record<string, unknown> = {};
    const afterPaths: Record<string, unknown> = {};
    for (let i = 0; i < OPENAPI_RESPONSE_ARRAY_ENUMS_MAX_DIAGNOSTICS + 5; i += 1) {
      const path = `/r/${String(i).padStart(3, '0')}`;
      beforePaths[path] = {
        get: { responses: { '200': arrayResponse({ type: 'string', enum: ['a'] }) } },
      };
      afterPaths[path] = {
        get: { responses: { '200': arrayResponse({ type: 'string', enum: ['a', 'b'] }) } },
      };
    }
    const cappedDiagnostics = compare(doc(beforePaths), doc(afterPaths));
    expect(cappedDiagnostics.status).toBe('complete');
    expect(cappedDiagnostics.diagnostics).toHaveLength(
      OPENAPI_RESPONSE_ARRAY_ENUMS_MAX_DIAGNOSTICS,
    );
    expect(cappedDiagnostics.truncated).toBe(true);
  });

  it('bounds cyclic and oversized input graphs and accepts OpenAPI 3.1.x', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    const tooLong = 'x'.repeat(513);
    expect(() =>
      compare(
        doc({
          '/a': { get: { responses: { '200': arrayResponse({ enum: [tooLong] }) } } },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');

    const result = compare(
      doc(
        {
          '/a': { get: { responses: { '200': arrayResponse({ type: 'number', enum: [1, 2] }) } } },
        },
        '3.1.0',
      ),
      doc(
        {
          '/a': {
            get: { responses: { '200': arrayResponse({ type: 'number', enum: [1, 2, 3.5] }) } },
          },
        },
        '3.1.0',
      ),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toHaveLength(1);
  });
});
