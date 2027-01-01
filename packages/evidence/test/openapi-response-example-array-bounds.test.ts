import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_EXAMPLE_ARRAY_BOUNDS_VERSION,
  compareOpenApiResponseExampleArrayBounds,
} from '../src/openapi-response-example-array-bounds.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });
const jsonResponse = (
  properties: Record<string, unknown>,
  examples?: Record<string, unknown>,
  extra?: Record<string, unknown>,
) => ({
  description: 'Response',
  content: {
    'application/json': {
      schema: {
        type: 'object',
        properties,
        ...extra,
      },
      ...(examples !== undefined ? { examples } : {}),
    },
  },
});
const arraySchema = (bounds: { minItems?: number; maxItems?: number } = {}) => ({
  type: 'array',
  items: { type: 'string' },
  ...bounds,
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseExampleArrayBounds(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_EXAMPLE_ARRAY_BOUNDS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response example array bounds', () => {
  it('reports bound-tightened when minItems increases above an existing array length', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { tags: arraySchema({ minItems: 1 }) },
              { sample: { value: { tags: ['alpha'] } } },
            ),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { tags: arraySchema({ minItems: 2 }) },
              { sample: { value: { tags: ['alpha'] } } },
            ),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_ARRAY_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-response-example-array-bounds',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          exampleName: 'sample',
          property: 'tags',
          bound: 'minItems',
          limit: 2,
          itemCount: 1,
          cause: 'bound-tightened',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports bound-tightened when maxItems decreases below an existing array length', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { tags: arraySchema({ maxItems: 3 }) },
              { sample: { value: { tags: ['a', 'b', 'c'] } } },
            ),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { tags: arraySchema({ maxItems: 2 }) },
              { sample: { value: { tags: ['a', 'b', 'c'] } } },
            ),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_ARRAY_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-response-example-array-bounds',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          exampleName: 'sample',
          property: 'tags',
          bound: 'maxItems',
          limit: 2,
          itemCount: 3,
          cause: 'bound-tightened',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports example-changed when the example array shrinks or grows past unchanged bounds', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { tags: arraySchema({ minItems: 1, maxItems: 2 }) },
              {
                tooFew: { value: { tags: ['keep'] } },
                tooMany: { value: { tags: ['keep', 'two'] } },
              },
            ),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { tags: arraySchema({ minItems: 1, maxItems: 2 }) },
              {
                tooFew: { value: { tags: [] } },
                tooMany: { value: { tags: ['s1', 's2', 's3'] } },
              },
            ),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_ARRAY_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-response-example-array-bounds',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          exampleName: 'tooFew',
          property: 'tags',
          bound: 'minItems',
          limit: 1,
          itemCount: 0,
          cause: 'example-changed',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'invalid-response-example-array-bounds',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          exampleName: 'tooMany',
          property: 'tags',
          bound: 'maxItems',
          limit: 2,
          itemCount: 3,
          cause: 'example-changed',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('handles empty arrays and inclusive endpoints', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                exactMin: arraySchema({ minItems: 2 }),
                exactMax: arraySchema({ maxItems: 2 }),
                emptyAllowed: arraySchema({ minItems: 0, maxItems: 0 }),
                emptyBecomesInvalid: arraySchema({ minItems: 0 }),
              },
              {
                ok: {
                  value: {
                    exactMin: ['a', 'b'],
                    exactMax: ['a', 'b'],
                    emptyAllowed: [],
                    emptyBecomesInvalid: [],
                  },
                },
              },
            ),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                exactMin: arraySchema({ minItems: 2 }),
                exactMax: arraySchema({ maxItems: 2 }),
                emptyAllowed: arraySchema({ minItems: 0, maxItems: 0 }),
                emptyBecomesInvalid: arraySchema({ minItems: 1 }),
              },
              {
                ok: {
                  value: {
                    exactMin: ['a', 'b'],
                    exactMax: ['a', 'b'],
                    emptyAllowed: [],
                    emptyBecomesInvalid: [],
                  },
                },
              },
            ),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-array-bounds',
        path: '/items',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'ok',
        property: 'emptyBecomesInvalid',
        bound: 'minItems',
        limit: 1,
        itemCount: 0,
        cause: 'bound-tightened',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports example-and-bound-changed when both bound and example count change together', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { tags: arraySchema({ minItems: 1, maxItems: 4 }) },
              {
                shrunk: { value: { tags: ['a', 'b'] } },
                grown: { value: { tags: ['a', 'b'] } },
              },
            ),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { tags: arraySchema({ minItems: 2, maxItems: 3 }) },
              {
                shrunk: { value: { tags: ['a'] } },
                grown: { value: { tags: ['a', 'b', 'c', 'd'] } },
              },
            ),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-array-bounds',
        path: '/orders',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'grown',
        property: 'tags',
        bound: 'maxItems',
        limit: 3,
        itemCount: 4,
        cause: 'example-and-bound-changed',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-response-example-array-bounds',
        path: '/orders',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'shrunk',
        property: 'tags',
        bound: 'minItems',
        limit: 2,
        itemCount: 1,
        cause: 'example-and-bound-changed',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('suppresses pre-existing violations while still reporting a newly violated bound', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                legacyMin: arraySchema({ minItems: 3 }),
                flipped: arraySchema({ minItems: 2 }),
              },
              {
                sample: {
                  value: {
                    legacyMin: ['a'],
                    flipped: ['a'],
                  },
                },
              },
            ),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                legacyMin: arraySchema({ minItems: 4 }),
                flipped: arraySchema({ minItems: 1, maxItems: 2 }),
              },
              {
                sample: {
                  value: {
                    legacyMin: ['a', 'b'],
                    flipped: ['a', 'b', 'c'],
                  },
                },
              },
            ),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-array-bounds',
        path: '/orders',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'flipped',
        bound: 'maxItems',
        limit: 2,
        itemCount: 3,
        cause: 'example-and-bound-changed',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores removed and renamed examples', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { tags: arraySchema({ minItems: 1 }) },
              {
                removed: { value: { tags: ['a'] } },
                oldName: { value: { tags: ['a'] } },
              },
            ),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { tags: arraySchema({ minItems: 2 }) },
              {
                newName: { value: { tags: [] } },
              },
            ),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_ARRAY_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('compares identically named examples on different 2xx statuses independently', () => {
    const before = doc({
      '/orders': {
        post: {
          responses: {
            '200': jsonResponse(
              { tags: arraySchema({ minItems: 1 }) },
              { shared: { value: { tags: ['a'] } } },
            ),
            '201': jsonResponse(
              { tags: arraySchema({ minItems: 1 }) },
              { shared: { value: { tags: ['a'] } } },
            ),
            '400': {
              description: 'Bad Request',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
            },
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          responses: {
            '200': jsonResponse(
              { tags: arraySchema({ minItems: 2 }) },
              { shared: { value: { tags: ['a'] } } },
            ),
            '201': jsonResponse(
              { tags: arraySchema({ minItems: 1 }) },
              { shared: { value: { tags: ['a'] } } },
            ),
            '400': {
              description: 'Bad Request',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
            },
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-array-bounds',
        path: '/orders',
        method: 'post',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'shared',
        property: 'tags',
        bound: 'minItems',
        limit: 2,
        itemCount: 1,
        cause: 'bound-tightened',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('excludes payload values, descriptions, and summaries from diagnostics', () => {
    const before = doc({
      '/secrets': {
        get: {
          responses: {
            '200': jsonResponse(
              { tokens: arraySchema({ maxItems: 1 }) },
              {
                main: {
                  summary: 'private summary',
                  description: 'private description',
                  value: { tokens: ['secret-alpha'], extra: 'private payload' },
                },
              },
            ),
          },
        },
      },
    });
    const after = doc({
      '/secrets': {
        get: {
          responses: {
            '200': jsonResponse(
              { tokens: arraySchema({ maxItems: 1 }) },
              {
                main: {
                  summary: 'private summary 2',
                  description: 'private description 2',
                  value: { tokens: ['secret-alpha', 'secret-beta'], extra: 'private payload 2' },
                },
              },
            ),
          },
        },
      },
    });

    const serialized = JSON.stringify(compare(before, after));
    for (const sensitive of [
      'secret-alpha',
      'secret-beta',
      'private summary',
      'private description',
      'private payload',
    ]) {
      expect(serialized).not.toContain(sensitive);
    }
  });

  it('reports newly added bounds on a retained array property and newly added properties', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { existing: arraySchema() },
              { sample: { value: { existing: ['a'], added: ['x', 'y'] } } },
            ),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                existing: arraySchema({ minItems: 2 }),
                added: arraySchema({ maxItems: 1 }),
              },
              { sample: { value: { existing: ['a'], added: ['x', 'y'] } } },
            ),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-array-bounds',
        path: '/orders',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'added',
        bound: 'maxItems',
        limit: 1,
        itemCount: 2,
        cause: 'bound-tightened',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-response-example-array-bounds',
        path: '/orders',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'existing',
        bound: 'minItems',
        limit: 2,
        itemCount: 1,
        cause: 'bound-tightened',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('treats externalValue and $ref examples as unavailable without resolving remote references', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { tags: arraySchema({ minItems: 1 }) },
              {
                inline: { value: { tags: ['a'] } },
                external: { externalValue: 'https://example.invalid/order.json' },
                referenced: { $ref: '#/components/examples/Order' },
              },
            ),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { tags: arraySchema({ minItems: 2 }) },
              {
                inline: { value: { tags: ['a'] } },
                external: { externalValue: 'https://example.invalid/order-v2.json' },
                referenced: { $ref: '#/components/examples/OrderV2' },
              },
            ),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-array-bounds',
        path: '/orders',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'inline',
        property: 'tags',
        bound: 'minItems',
        limit: 2,
        itemCount: 1,
        cause: 'bound-tightened',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns inconclusive for ambiguous or unsupported schemas', () => {
    const valid = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse(
              { tags: arraySchema({ minItems: 1 }) },
              { sample: { value: { tags: ['a'] } } },
            ),
          },
        },
      },
    });

    const invalidCases = [
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse(
                { tags: { oneOf: [arraySchema({ minItems: 1 })] } },
                { sample: { value: { tags: ['a'] } } },
              ),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse(
                { tags: { anyOf: [arraySchema({ minItems: 1 })] } },
                { sample: { value: { tags: ['a'] } } },
              ),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse(
                { tags: { allOf: [arraySchema({ minItems: 1 })] } },
                { sample: { value: { tags: ['a'] } } },
              ),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse(
                { tags: { $ref: 'https://example.invalid/tags.json' } },
                { sample: { value: { tags: ['a'] } } },
              ),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse(
                { tags: { type: 'array', minItems: 3, maxItems: 2 } },
                { sample: { value: { tags: ['a'] } } },
              ),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse(
                { tags: { type: 'array', minItems: -1 } },
                { sample: { value: { tags: ['a'] } } },
              ),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse(
                { tags: { type: 'array', maxItems: 1.5 } },
                { sample: { value: { tags: ['a'] } } },
              ),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse(
                { tags: { minItems: 1 } },
                { sample: { value: { tags: ['a'] } } },
              ),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse(
                { tags: { type: ['array', 'null'], minItems: 1 } },
                { sample: { value: { tags: ['a'] } } },
              ),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse(
                { tags: { type: 'array', prefixItems: [{ type: 'string' }], minItems: 1 } },
                { sample: { value: { tags: ['a'] } } },
              ),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse(
                { tags: { type: 'array', contains: { type: 'string' }, minItems: 1 } },
                { sample: { value: { tags: ['a'] } } },
              ),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse(
                {
                  tags: { type: 'array', items: { $ref: '#/components/schemas/Tag' }, minItems: 1 },
                },
                { sample: { value: { tags: ['a'] } } },
              ),
            },
          },
        },
      }),
    ];

    for (const candidate of invalidCases) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('bounds decoded inputs, skips non-array values, and keeps deterministic order without mutation', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    const tooLong = 'x'.repeat(513);
    expect(() =>
      compare(
        doc({
          '/a': {
            get: {
              responses: {
                '200': jsonResponse(
                  { tags: arraySchema({ minItems: 1 }) },
                  {
                    sample: { value: { tags: [tooLong] } },
                  },
                ),
              },
            },
          },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');

    const before = doc({
      '/z': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                b: arraySchema({ maxItems: 2 }),
                a: arraySchema({ minItems: 1 }),
                skipped: arraySchema({ minItems: 2 }),
              },
              {
                two: { value: { a: ['x'], b: ['1', '2'], skipped: 'not-an-array' } },
                one: { value: { a: ['x'], b: ['1'], skipped: null } },
              },
            ),
          },
        },
      },
      '/a': {
        get: {
          responses: {
            '200': jsonResponse(
              { s: arraySchema({ minItems: 1 }) },
              { sample: { value: { s: ['x'] } } },
            ),
          },
        },
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse(
              { s: arraySchema({ minItems: 2 }) },
              { sample: { value: { s: ['x'] } } },
            ),
          },
        },
      },
      '/z': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                a: arraySchema({ minItems: 2 }),
                b: arraySchema({ maxItems: 1 }),
                skipped: arraySchema({ minItems: 3 }),
              },
              {
                one: { value: { a: ['x'], b: ['1'], skipped: null } },
                two: { value: { a: ['x'], b: ['1', '2'], skipped: 'not-an-array' } },
              },
            ),
          },
        },
      },
    });

    const snapshot = structuredClone(before);
    const result = compare(before, after);
    expect(before).toEqual(snapshot);
    expect(result.diagnostics).toMatchObject([
      { path: '/a', status: '200', exampleName: 'sample', property: 's', bound: 'minItems' },
      { path: '/z', status: '200', exampleName: 'one', property: 'a', bound: 'minItems' },
      { path: '/z', status: '200', exampleName: 'two', property: 'a', bound: 'minItems' },
      { path: '/z', status: '200', exampleName: 'two', property: 'b', bound: 'maxItems' },
    ]);
  });

  it('matches application/json case-insensitively and ignores non-array properties', () => {
    const before = doc({
      '/users': {
        get: {
          responses: {
            '200': {
              description: 'ok',
              content: {
                'Application/JSON': {
                  schema: {
                    type: 'object',
                    properties: {
                      id: { type: 'string' },
                      roles: arraySchema({ minItems: 1 }),
                    },
                  },
                  examples: {
                    ok: { value: { id: 'u1', roles: ['member'] } },
                  },
                },
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/users': {
        get: {
          responses: {
            '200': {
              description: 'ok',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      id: { type: 'string' },
                      roles: arraySchema({ minItems: 2 }),
                    },
                  },
                  examples: {
                    ok: { value: { id: 'u1', roles: ['member'] } },
                  },
                },
              },
            },
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-array-bounds',
        path: '/users',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'ok',
        property: 'roles',
        bound: 'minItems',
        limit: 2,
        itemCount: 1,
        cause: 'bound-tightened',
        evidenceLevel: 'static_tool',
      },
    ]);
  });
});
