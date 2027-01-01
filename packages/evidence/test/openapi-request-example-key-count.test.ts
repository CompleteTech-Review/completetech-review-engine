import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_EXAMPLE_KEY_COUNT_VERSION,
  compareOpenApiRequestExampleKeyCount,
} from '../src/openapi-request-example-key-count.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });
const jsonRequest = (
  schemaExtra: Record<string, unknown>,
  examples?: Record<string, unknown>,
  mediaType = 'application/json',
) => ({
  requestBody: {
    content: {
      [mediaType]: {
        schema: {
          type: 'object',
          ...schemaExtra,
        },
        ...(examples !== undefined ? { examples } : {}),
      },
    },
  },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestExampleKeyCount(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_REQUEST_EXAMPLE_KEY_COUNT_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request example key count', () => {
  it('reports an empty object when minProperties is raised above zero', () => {
    const before = doc({
      '/items': {
        post: jsonRequest({ minProperties: 0 }, { empty: { value: {} } }),
      },
    });
    const after = doc({
      '/items': {
        post: jsonRequest({ minProperties: 1 }, { empty: { value: {} } }),
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_KEY_COUNT_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'out-of-range-request-example-key-count',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          exampleName: 'empty',
          direction: 'below-min',
          keyCount: 0,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('allows exact minProperties and maxProperties boundaries and flags one outside each bound', () => {
    const before = doc({
      '/items': {
        post: jsonRequest(
          { minProperties: 1, maxProperties: 3 },
          {
            atMin: { value: { a: 1 } },
            atMax: { value: { a: 1, b: 2, c: 3 } },
          },
        ),
      },
    });
    expect(compare(before, before)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_KEY_COUNT_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    const afterTight = doc({
      '/items': {
        post: jsonRequest(
          { minProperties: 2, maxProperties: 2 },
          {
            atMin: { value: { a: 1 } },
            atMax: { value: { a: 1, b: 2, c: 3 } },
          },
        ),
      },
    });
    expect(compare(before, afterTight).diagnostics).toEqual([
      {
        code: 'out-of-range-request-example-key-count',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'atMax',
        direction: 'above-max',
        keyCount: 3,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'out-of-range-request-example-key-count',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'atMin',
        direction: 'below-min',
        keyCount: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('counts own member names including keys with null values and counts nested objects once', () => {
    const before = doc({
      '/profiles': {
        patch: jsonRequest(
          { minProperties: 1, maxProperties: 3 },
          {
            withNulls: { value: { a: null, b: null } },
            nested: { value: { wrapper: { x: 1, y: 2, z: 3 } } },
          },
        ),
      },
    });
    const after = doc({
      '/profiles': {
        patch: jsonRequest(
          { minProperties: 2, maxProperties: 1 },
          {
            withNulls: { value: { a: null, b: null } },
            nested: { value: { wrapper: { x: 1, y: 2, z: 3 } } },
          },
        ),
      },
    });
    // Contradictory bounds on the same schema are inconclusive.
    expect(compare(before, after)).toEqual(inconclusive);

    const afterSplit = doc({
      '/profiles': {
        patch: jsonRequest(
          { minProperties: 1, maxProperties: 1 },
          {
            withNulls: { value: { a: null, b: null } },
            nested: { value: { wrapper: { x: 1, y: 2, z: 3 } } },
          },
        ),
      },
    });
    expect(compare(before, afterSplit).diagnostics).toEqual([
      {
        code: 'out-of-range-request-example-key-count',
        path: '/profiles',
        method: 'patch',
        mediaType: 'application/json',
        exampleName: 'withNulls',
        direction: 'above-max',
        keyCount: 2,
        evidenceLevel: 'static_tool',
      },
    ]);

    const afterMinTwo = doc({
      '/profiles': {
        patch: jsonRequest(
          { minProperties: 2, maxProperties: 3 },
          {
            withNulls: { value: { a: null, b: null } },
            nested: { value: { wrapper: { x: 1, y: 2, z: 3 } } },
          },
        ),
      },
    });
    expect(compare(before, afterMinTwo).diagnostics).toEqual([
      {
        code: 'out-of-range-request-example-key-count',
        path: '/profiles',
        method: 'patch',
        mediaType: 'application/json',
        exampleName: 'nested',
        direction: 'below-min',
        keyCount: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports tighter minimum and maximum on different operations and supports simultaneous repair', () => {
    const before = doc({
      '/alpha': {
        post: jsonRequest(
          { minProperties: 1 },
          {
            repaired: { value: { a: 1 } },
            regressed: { value: { a: 1 } },
          },
        ),
      },
      '/beta': {
        put: jsonRequest(
          { maxProperties: 3 },
          {
            tightened: { value: { a: 1, b: 2, c: 3 } },
          },
        ),
      },
    });
    const after = doc({
      '/alpha': {
        post: jsonRequest(
          { minProperties: 2 },
          {
            repaired: { value: { a: 1, b: 2 } },
            regressed: { value: { a: 1 } },
          },
        ),
      },
      '/beta': {
        put: jsonRequest(
          { maxProperties: 2 },
          {
            tightened: { value: { a: 1, b: 2, c: 3 } },
          },
        ),
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'out-of-range-request-example-key-count',
        path: '/alpha',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'regressed',
        direction: 'below-min',
        keyCount: 1,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'out-of-range-request-example-key-count',
        path: '/beta',
        method: 'put',
        mediaType: 'application/json',
        exampleName: 'tightened',
        direction: 'above-max',
        keyCount: 3,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('suppresses preexisting violations in the same direction and reports opposite-direction flips', () => {
    const before = doc({
      '/orders': {
        post: jsonRequest(
          { minProperties: 2 },
          {
            legacyLow: { value: {} },
            repairedAndFlipped: { value: { a: 1 } },
          },
        ),
      },
    });
    const after = doc({
      '/orders': {
        post: jsonRequest(
          { minProperties: 2, maxProperties: 2 },
          {
            legacyLow: { value: { a: 1 } },
            repairedAndFlipped: { value: { a: 1, b: 2, c: 3 } },
          },
        ),
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'out-of-range-request-example-key-count',
        path: '/orders',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'repairedAndFlipped',
        direction: 'above-max',
        keyCount: 3,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores required-name, closed-object and array cardinality mismatches', () => {
    const before = doc({
      '/records': {
        post: jsonRequest(
          {
            required: ['mustExist'],
            additionalProperties: false,
            minProperties: 1,
            maxProperties: 3,
            properties: {
              tags: { type: 'array', minItems: 2, maxItems: 2 },
            },
          },
          {
            sample: { value: { extra: 1, tags: ['only-one'] } },
          },
        ),
      },
    });
    expect(compare(before, before)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_KEY_COUNT_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('skips externalValue and $ref examples without resolving references', () => {
    const before = doc({
      '/orders': {
        post: jsonRequest(
          { minProperties: 0 },
          {
            inline: { value: {} },
            external: { externalValue: 'https://example.invalid/request.json' },
            referenced: { $ref: '#/components/examples/Request' },
          },
        ),
      },
    });
    const after = doc({
      '/orders': {
        post: jsonRequest(
          { minProperties: 1 },
          {
            inline: { value: {} },
            external: { externalValue: 'https://example.invalid/request-v2.json' },
            referenced: { $ref: '#/components/examples/RequestV2' },
          },
        ),
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'out-of-range-request-example-key-count',
        path: '/orders',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'inline',
        direction: 'below-min',
        keyCount: 0,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps example bodies, summaries and descriptions out of diagnostics', () => {
    const before = doc({
      '/secrets': {
        post: jsonRequest(
          { maxProperties: 2 },
          {
            main: {
              summary: 'private summary',
              description: 'private description',
              value: { token: 'secret-token-before' },
            },
          },
        ),
      },
    });
    const after = doc({
      '/secrets': {
        post: jsonRequest(
          { maxProperties: 1 },
          {
            main: {
              summary: 'private summary 2',
              description: 'private description 2',
              value: { token: 'secret-token-after', extra: 'private-payload' },
            },
          },
        ),
      },
    });
    const result = compare(before, after);
    expect(result.diagnostics).toEqual([
      {
        code: 'out-of-range-request-example-key-count',
        path: '/secrets',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'main',
        direction: 'above-max',
        keyCount: 2,
        evidenceLevel: 'static_tool',
      },
    ]);
    const serialized = JSON.stringify(result);
    for (const sensitive of [
      'secret-token-before',
      'secret-token-after',
      'private-payload',
      'private summary',
      'private description',
      'token',
      'extra',
    ]) {
      expect(serialized).not.toContain(sensitive);
    }
  });

  it('returns inconclusive for contradictory bounds, composition, $ref and duplicate-case media types', () => {
    const valid = doc({
      '/a': {
        post: jsonRequest({ minProperties: 0 }, { sample: { value: {} } }),
      },
    });
    for (const candidate of [
      doc({
        '/a': {
          post: jsonRequest({ minProperties: 3, maxProperties: 2 }, { sample: { value: {} } }),
        },
      }),
      doc({
        '/a': {
          post: jsonRequest({ minProperties: -1 }, { sample: { value: {} } }),
        },
      }),
      doc({
        '/a': {
          post: jsonRequest({ maxProperties: 1.5 }, { sample: { value: {} } }),
        },
      }),
      doc({
        '/a': {
          post: jsonRequest({ allOf: [{ type: 'object' }] }, { sample: { value: {} } }),
        },
      }),
      doc({
        '/a': {
          post: jsonRequest({ oneOf: [{ type: 'object' }] }, { sample: { value: {} } }),
        },
      }),
      doc({
        '/a': {
          post: jsonRequest({ anyOf: [{ type: 'object' }] }, { sample: { value: {} } }),
        },
      }),
      doc({
        '/a': {
          post: jsonRequest({ not: { type: 'null' } }, { sample: { value: {} } }),
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: {
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Body' },
                },
              },
            },
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: {
              content: {
                'application/json': { schema: { type: 'object' } },
                'Application/JSON': { schema: { type: 'object' } },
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

  it('bounds inputs, matches application/json case-insensitively and emits deterministic order', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    const tooLong = 'x'.repeat(513);
    expect(() =>
      compare(
        doc({
          '/a': {
            post: jsonRequest({ minProperties: 0 }, { [tooLong]: { value: {} } }),
          },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');

    const before = doc({
      '/z': {
        post: jsonRequest(
          { minProperties: 0 },
          {
            two: { value: {} },
            one: { value: {} },
          },
          'Application/JSON',
        ),
      },
      '/a': {
        post: jsonRequest({ maxProperties: 2 }, { sample: { value: { a: 1, b: 2 } } }),
      },
    });
    const after = doc({
      '/a': {
        post: jsonRequest({ maxProperties: 1 }, { sample: { value: { a: 1, b: 2 } } }),
      },
      '/z': {
        post: jsonRequest(
          { minProperties: 1 },
          {
            one: { value: {} },
            two: { value: {} },
          },
          'application/json',
        ),
      },
    });
    const snapshot = structuredClone(before);
    const result = compare(before, after);
    expect(before).toEqual(snapshot);
    expect(result.diagnostics).toMatchObject([
      { path: '/a', method: 'post', exampleName: 'sample', direction: 'above-max', keyCount: 2 },
      { path: '/z', method: 'post', exampleName: 'one', direction: 'below-min', keyCount: 0 },
      { path: '/z', method: 'post', exampleName: 'two', direction: 'below-min', keyCount: 0 },
    ]);
  });
});
