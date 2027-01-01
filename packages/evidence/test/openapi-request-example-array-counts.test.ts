import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_EXAMPLE_ARRAY_COUNTS_VERSION,
  compareOpenApiRequestExampleArrayCounts,
} from '../src/openapi-request-example-array-counts.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });
const jsonRequest = (
  properties: Record<string, unknown>,
  examples?: Record<string, unknown>,
  extra?: Record<string, unknown>,
  requestExtra?: Record<string, unknown>,
) => ({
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
  ...requestExtra,
});

const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestExampleArrayCounts(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_REQUEST_EXAMPLE_ARRAY_COUNTS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request example array counts', () => {
  it('reports a valid-to-invalid crossing when minItems tightens', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            { tags: { type: 'array', minItems: 1, items: { type: 'string' } } },
            { sample: { value: { tags: ['alpha'] } } },
          ),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            { tags: { type: 'array', minItems: 2, items: { type: 'string' } } },
            { sample: { value: { tags: ['alpha'] } } },
          ),
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_ARRAY_COUNTS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-request-example-array-min-items',
          path: '/orders',
          method: 'post',
          mediaType: 'application/json',
          exampleName: 'sample',
          property: 'tags',
          limit: 2,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports a valid-to-invalid crossing when maxItems tightens', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            { tags: { type: 'array', maxItems: 3 } },
            { sample: { value: { tags: ['secret-a', 'secret-b', 'secret-c'] } } },
          ),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            { tags: { type: 'array', maxItems: 2 } },
            { sample: { value: { tags: ['secret-a', 'secret-b', 'secret-c'] } } },
          ),
        },
      },
    });

    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_ARRAY_COUNTS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-request-example-array-max-items',
          path: '/orders',
          method: 'post',
          mediaType: 'application/json',
          exampleName: 'sample',
          property: 'tags',
          limit: 2,
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('secret-a');
    expect(JSON.stringify(result)).not.toContain('secret-b');
    expect(JSON.stringify(result)).not.toContain('secret-c');
  });

  it('keeps example payloads, summaries and descriptions out of diagnostics', () => {
    const before = doc({
      '/secrets': {
        put: {
          requestBody: jsonRequest(
            { tokens: { type: 'array', maxItems: 2 } },
            {
              main: {
                summary: 'private summary before',
                description: 'private description before',
                value: { tokens: ['tok-1', 'tok-2'], note: 'private note' },
              },
            },
          ),
        },
      },
    });
    const after = doc({
      '/secrets': {
        put: {
          requestBody: jsonRequest(
            { tokens: { type: 'array', maxItems: 1 } },
            {
              main: {
                summary: 'private summary after',
                description: 'private description after',
                value: { tokens: ['tok-1', 'tok-2'], note: 'private note after' },
              },
            },
          ),
        },
      },
    });

    const serialized = JSON.stringify(compare(before, after));
    for (const sensitive of [
      'tok-1',
      'tok-2',
      'private summary',
      'private description',
      'private note',
    ]) {
      expect(serialized).not.toContain(sensitive);
    }
  });

  it('distinguishes omitted bounds from zero and handles empty arrays', () => {
    const before = doc({
      '/items': {
        post: {
          requestBody: jsonRequest(
            {
              unbounded: { type: 'array' },
              zeroMin: { type: 'array', minItems: 0 },
              zeroMax: { type: 'array', maxItems: 0 },
            },
            {
              empty: { value: { unbounded: [], zeroMin: [], zeroMax: [] } },
              one: { value: { unbounded: ['x'], zeroMin: ['x'], zeroMax: [] } },
            },
          ),
        },
      },
    });

    // Unchanged with zero bounds and empty arrays passes.
    expect(compare(before, before)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_ARRAY_COUNTS_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    // Tightening omitted minItems -> 1 flags empty arrays; zeroMax stays 0 and flags non-empty.
    const after = doc({
      '/items': {
        post: {
          requestBody: jsonRequest(
            {
              unbounded: { type: 'array', minItems: 1 },
              zeroMin: { type: 'array', minItems: 1 },
              zeroMax: { type: 'array', maxItems: 0 },
            },
            {
              empty: { value: { unbounded: [], zeroMin: [], zeroMax: [] } },
              one: { value: { unbounded: ['x'], zeroMin: ['x'], zeroMax: ['y'] } },
            },
          ),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-request-example-array-min-items',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'empty',
        property: 'unbounded',
        limit: 1,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-request-example-array-min-items',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'empty',
        property: 'zeroMin',
        limit: 1,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-request-example-array-max-items',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'one',
        property: 'zeroMax',
        limit: 0,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('supports equal minItems and maxItems bounds including 0 === 0', () => {
    const before = doc({
      '/fixed': {
        post: {
          requestBody: jsonRequest(
            {
              pair: { type: 'array', minItems: 2, maxItems: 2 },
              none: { type: 'array', minItems: 0, maxItems: 0 },
            },
            {
              exact: { value: { pair: ['a', 'b'], none: [] } },
            },
          ),
        },
      },
    });

    expect(compare(before, before).diagnostics).toEqual([]);

    const afterTooFew = doc({
      '/fixed': {
        post: {
          requestBody: jsonRequest(
            {
              pair: { type: 'array', minItems: 2, maxItems: 2 },
              none: { type: 'array', minItems: 0, maxItems: 0 },
            },
            {
              exact: { value: { pair: ['a'], none: ['unexpected'] } },
            },
          ),
        },
      },
    });

    expect(compare(before, afterTooFew).diagnostics).toEqual([
      {
        code: 'invalid-request-example-array-max-items',
        path: '/fixed',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'exact',
        property: 'none',
        limit: 0,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-request-example-array-min-items',
        path: '/fixed',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'exact',
        property: 'pair',
        limit: 2,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('handles simultaneous example and schema edits and reports each crossing once', () => {
    const before = doc({
      '/sync': {
        patch: {
          requestBody: jsonRequest(
            {
              tags: { type: 'array', minItems: 1, maxItems: 3 },
              codes: { type: 'array', minItems: 1, maxItems: 2 },
            },
            {
              sample: { value: { tags: ['a', 'b'], codes: ['x'] } },
            },
          ),
        },
      },
    });
    const after = doc({
      '/sync': {
        patch: {
          requestBody: jsonRequest(
            {
              tags: { type: 'array', minItems: 2, maxItems: 4 },
              codes: { type: 'array', minItems: 1, maxItems: 3 },
            },
            {
              // tags shrinks from 2 to 1 (violates new minItems 2)
              // codes grows from 1 to 2 (still fits new maxItems 3)
              sample: { value: { tags: ['a'], codes: ['x', 'y'] } },
            },
          ),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-request-example-array-min-items',
        path: '/sync',
        method: 'patch',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'tags',
        limit: 2,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores already-invalid examples even when bounds or example values change', () => {
    const before = doc({
      '/legacy': {
        post: {
          requestBody: jsonRequest(
            {
              tooFew: { type: 'array', minItems: 2 },
              tooMany: { type: 'array', maxItems: 1 },
            },
            {
              bad: { value: { tooFew: ['only-one'], tooMany: ['a', 'b'] } },
            },
          ),
        },
      },
    });
    const after = doc({
      '/legacy': {
        post: {
          requestBody: jsonRequest(
            {
              tooFew: { type: 'array', minItems: 3 },
              tooMany: { type: 'array', maxItems: 2 },
            },
            {
              bad: { value: { tooFew: [], tooMany: ['a', 'b', 'c'] } },
            },
          ),
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_ARRAY_COUNTS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('ignores missing properties and renamed or removed examples', () => {
    const before = doc({
      '/items': {
        post: {
          requestBody: jsonRequest(
            { tags: { type: 'array', minItems: 1 } },
            {
              sample: { value: { tags: ['a'] } },
              oldName: { value: { tags: ['a'] } },
            },
          ),
        },
      },
    });
    const after = doc({
      '/items': {
        post: {
          requestBody: jsonRequest(
            { tags: { type: 'array', minItems: 2 } },
            {
              sample: { value: {} },
              newName: { value: { tags: [] } },
            },
          ),
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_ARRAY_COUNTS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('compares duplicate example names independently across operations', () => {
    const before = doc({
      '/alpha': {
        post: {
          requestBody: jsonRequest(
            { tags: { type: 'array', maxItems: 2 } },
            { shared: { value: { tags: ['a', 'b'] } } },
          ),
        },
      },
      '/beta': {
        post: {
          requestBody: jsonRequest(
            { tags: { type: 'array', maxItems: 2 } },
            { shared: { value: { tags: ['a', 'b'] } } },
          ),
        },
      },
    });
    const after = doc({
      '/beta': {
        post: {
          requestBody: jsonRequest(
            { tags: { type: 'array', maxItems: 1 } },
            { shared: { value: { tags: ['a', 'b'] } } },
          ),
        },
      },
      '/alpha': {
        post: {
          requestBody: jsonRequest(
            { tags: { type: 'array', maxItems: 2 } },
            { shared: { value: { tags: ['a', 'b'] } } },
          ),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-request-example-array-max-items',
        path: '/beta',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'shared',
        property: 'tags',
        limit: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('skips non-array example values and non-array properties without item validation', () => {
    const before = doc({
      '/mixed': {
        post: {
          requestBody: jsonRequest(
            {
              name: { type: 'string' },
              tags: { type: 'array', maxItems: 2, items: { type: 'string' } },
              nonArrayValue: { type: 'array', minItems: 1 },
            },
            {
              sample: {
                value: {
                  name: 'item',
                  tags: [123, true],
                  nonArrayValue: 'not-an-array',
                },
              },
            },
          ),
        },
      },
    });
    const after = doc({
      '/mixed': {
        post: {
          requestBody: jsonRequest(
            {
              name: { type: 'string' },
              tags: { type: 'array', maxItems: 1, items: { type: 'string' } },
              nonArrayValue: { type: 'array', minItems: 2 },
            },
            {
              sample: {
                value: {
                  name: 'item',
                  tags: [123, true],
                  nonArrayValue: 'not-an-array',
                },
              },
            },
          ),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-request-example-array-max-items',
        path: '/mixed',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'tags',
        limit: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('matches application/json case-insensitively and rejects duplicate media spellings', () => {
    const before = doc({
      '/case': {
        post: {
          requestBody: {
            content: {
              'Application/JSON': {
                schema: { type: 'object', properties: { tags: { type: 'array', maxItems: 2 } } },
                examples: { s: { value: { tags: ['a', 'b'] } } },
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/case': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: { type: 'object', properties: { tags: { type: 'array', maxItems: 1 } } },
                examples: { s: { value: { tags: ['a', 'b'] } } },
              },
            },
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-request-example-array-max-items',
        path: '/case',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 's',
        property: 'tags',
        limit: 1,
        evidenceLevel: 'static_tool',
      },
    ]);

    const ambiguous = doc({
      '/case': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: { type: 'object', properties: { tags: { type: 'array' } } },
              },
              'Application/JSON': {
                schema: { type: 'object', properties: { tags: { type: 'array' } } },
              },
            },
          },
        },
      },
    });

    expect(compare(before, ambiguous)).toEqual(inconclusive);
  });

  it('skips external and $ref named examples without resolving URLs', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            { tags: { type: 'array', maxItems: 2 } },
            {
              inline: { value: { tags: ['a', 'b'] } },
              external: { externalValue: 'https://example.invalid/req.json' },
              referenced: { $ref: '#/components/examples/Req' },
            },
          ),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            { tags: { type: 'array', maxItems: 1 } },
            {
              inline: { value: { tags: ['a', 'b'] } },
              external: { externalValue: 'https://example.invalid/req-v2.json' },
              referenced: { $ref: '#/components/examples/ReqV2' },
            },
          ),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-request-example-array-max-items',
        path: '/orders',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'inline',
        property: 'tags',
        limit: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns inconclusive for unsupported references and composition', () => {
    const valid = doc({
      '/a': {
        post: {
          requestBody: jsonRequest(
            { tags: { type: 'array', minItems: 1 } },
            { s: { value: { tags: ['a'] } } },
          ),
        },
      },
    });

    for (const candidate of [
      doc({
        '/a': {
          post: {
            requestBody: { $ref: '#/components/requestBodies/Order' },
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: {
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Order' },
                },
              },
            },
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonRequest({ tags: { $ref: '#/components/schemas/Tags' } }),
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonRequest({
              tags: { type: 'array', minItems: 1, items: { $ref: '#/components/schemas/Tag' } },
            }),
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonRequest({
              tags: { allOf: [{ type: 'array', minItems: 1 }] },
            }),
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonRequest({ tags: { type: 'array' } }, undefined, { anyOf: [] }),
          },
        },
      }),
    ]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('returns inconclusive for malformed or contradictory limits', () => {
    const valid = doc({
      '/a': {
        post: {
          requestBody: jsonRequest(
            { tags: { type: 'array', minItems: 1 } },
            { s: { value: { tags: ['a'] } } },
          ),
        },
      },
    });

    for (const tagsSchema of [
      { type: 'array', minItems: -1 },
      { type: 'array', maxItems: -1 },
      { type: 'array', minItems: 1.5 },
      { type: 'array', maxItems: 2.5 },
      { type: 'array', minItems: '1' },
      { type: 'array', maxItems: null },
      { type: 'array', minItems: 3, maxItems: 2 },
      { type: 'array', minItems: Number.MAX_SAFE_INTEGER + 1 },
      { type: 'string', minItems: 1 },
      { type: 'string', maxItems: 2 },
    ]) {
      const candidate = doc({
        '/a': {
          post: {
            requestBody: jsonRequest({ tags: tagsSchema }, { s: { value: { tags: ['a'] } } }),
          },
        },
      });
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('sorts diagnostics deterministically and does not mutate inputs', () => {
    const before = doc({
      '/z': {
        put: {
          requestBody: jsonRequest(
            { b: { type: 'array', maxItems: 2 }, a: { type: 'array', minItems: 1 } },
            {
              two: { value: { b: ['1', '2'], a: ['1'] } },
              one: { value: { b: ['1'], a: ['1'] } },
            },
          ),
        },
        delete: {
          requestBody: jsonRequest(
            { x: { type: 'array', minItems: 0 } },
            { s: { value: { x: [] } } },
          ),
        },
      },
      '/a': {
        post: {
          requestBody: jsonRequest(
            { items: { type: 'array', maxItems: 1 } },
            { s: { value: { items: ['1'] } } },
          ),
        },
      },
    });
    const after = doc({
      '/a': {
        post: {
          requestBody: jsonRequest(
            { items: { type: 'array', maxItems: 0 } },
            { s: { value: { items: ['1'] } } },
          ),
        },
      },
      '/z': {
        delete: {
          requestBody: jsonRequest(
            { x: { type: 'array', minItems: 1 } },
            { s: { value: { x: [] } } },
          ),
        },
        put: {
          requestBody: jsonRequest(
            { a: { type: 'array', minItems: 2 }, b: { type: 'array', maxItems: 1 } },
            {
              one: { value: { a: ['1'], b: ['1'] } },
              two: { value: { a: ['1'], b: ['1', '2'] } },
            },
          ),
        },
      },
    });

    const snapshot = structuredClone(before);
    const result = compare(before, after);
    expect(before).toEqual(snapshot);
    expect(result.diagnostics).toMatchObject([
      { path: '/a', method: 'post', exampleName: 's', property: 'items', limit: 0 },
      { path: '/z', method: 'delete', exampleName: 's', property: 'x', limit: 1 },
      { path: '/z', method: 'put', exampleName: 'one', property: 'a', limit: 2 },
      { path: '/z', method: 'put', exampleName: 'two', property: 'a', limit: 2 },
      { path: '/z', method: 'put', exampleName: 'two', property: 'b', limit: 1 },
    ]);
  });

  it('bounds decoded inputs and rejects cyclic, non-JSON and oversized graphs', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    expect(() =>
      compare(
        doc({
          '/a': {
            post: {
              requestBody: jsonRequest(
                { tags: { type: 'array', minItems: 1 } },
                { s: { value: { tags: ['x'.repeat(513)] } } },
              ),
            },
          },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');

    expect(() =>
      compare(
        doc({
          '/a': {
            post: {
              requestBody: jsonRequest({ tags: { type: 'array', minItems: Number.NaN } }),
            },
          },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');
  });
});
