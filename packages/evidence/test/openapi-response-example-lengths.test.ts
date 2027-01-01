import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_EXAMPLE_LENGTHS_VERSION,
  compareOpenApiResponseExampleLengths,
} from '../src/openapi-response-example-lengths.js';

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
const boundedString = (bounds: { minLength?: number; maxLength?: number }) => ({
  type: 'string',
  ...bounds,
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseExampleLengths(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_EXAMPLE_LENGTHS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response example lengths', () => {
  it('reports a newly invalid example when minLength increases or maxLength decreases', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                code: boundedString({ minLength: 2, maxLength: 6 }),
                label: boundedString({ minLength: 1, maxLength: 5 }),
              },
              {
                sample: { value: { code: 'ab', label: 'hello' } },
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
                code: boundedString({ minLength: 3, maxLength: 6 }),
                label: boundedString({ minLength: 1, maxLength: 4 }),
              },
              {
                sample: { value: { code: 'ab', label: 'hello' } },
              },
            ),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_LENGTHS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-response-example-length',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          exampleName: 'sample',
          property: 'code',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'invalid-response-example-length',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          exampleName: 'sample',
          property: 'label',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports a newly added length bound on a retained or added property', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { code: { type: 'string' } },
              { sample: { value: { code: 'x', note: 'too-long-note' } } },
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
                code: boundedString({ minLength: 2 }),
                note: boundedString({ maxLength: 4 }),
              },
              { sample: { value: { code: 'x', note: 'too-long-note' } } },
            ),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-length',
        path: '/orders',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'code',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-response-example-length',
        path: '/orders',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'note',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports a newly invalid example when the sample value is edited without echoing values', () => {
    const before = doc({
      '/secrets': {
        get: {
          responses: {
            '200': jsonResponse(
              { token: boundedString({ minLength: 4, maxLength: 8 }) },
              {
                main: {
                  summary: 'private summary',
                  description: 'private description',
                  value: { token: 'abcd', body: 'private payload' },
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
              { token: boundedString({ minLength: 4, maxLength: 8 }) },
              {
                main: {
                  summary: 'private summary 2',
                  description: 'private description 2',
                  value: { token: 'leaked-long-secret', body: 'private payload 2' },
                },
              },
            ),
          },
        },
      },
    });

    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_LENGTHS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-response-example-length',
          path: '/secrets',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          exampleName: 'main',
          property: 'token',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    const serialized = JSON.stringify(result);
    for (const sensitive of [
      'abcd',
      'leaked-long-secret',
      'private summary',
      'private description',
      'private payload',
    ]) {
      expect(serialized).not.toContain(sensitive);
    }
  });

  it('accepts exact minLength and maxLength limits including zero bounds', () => {
    const before = doc({
      '/exact': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                empty: boundedString({ minLength: 0, maxLength: 0 }),
                fixed: boundedString({ minLength: 3, maxLength: 3 }),
              },
              {
                ok: { value: { empty: '', fixed: 'abc' } },
              },
            ),
          },
        },
      },
    });

    expect(compare(before, before)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_LENGTHS_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    const after = doc({
      '/exact': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                empty: boundedString({ minLength: 0, maxLength: 0 }),
                fixed: boundedString({ minLength: 3, maxLength: 3 }),
              },
              {
                ok: { value: { empty: 'a', fixed: 'ab' } },
              },
            ),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-length',
        path: '/exact',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'ok',
        property: 'empty',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-response-example-length',
        path: '/exact',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'ok',
        property: 'fixed',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('counts Unicode code points rather than UTF-16 code units for supplementary characters', () => {
    // Each emoji is 2 UTF-16 code units but 1 Unicode code point.
    const before = doc({
      '/emoji': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                exactMax: boundedString({ maxLength: 2 }),
                exactMin: boundedString({ minLength: 3 }),
              },
              {
                sample: { value: { exactMax: '😀😃', exactMin: '😀😃😄' } },
              },
            ),
          },
        },
      },
    });

    // Two emoji have length 2 code points (fits maxLength: 2 despite UTF-16 length 4).
    // Three emoji have length 3 code points (fits minLength: 3).
    expect(compare(before, before)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_LENGTHS_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    const after = doc({
      '/emoji': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                exactMax: boundedString({ maxLength: 1 }),
                // 2 emoji are only 2 code points even though UTF-16 length is 4.
                exactMin: boundedString({ minLength: 3 }),
              },
              {
                sample: { value: { exactMax: '😀😃', exactMin: '😀😃' } },
              },
            ),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-length',
        path: '/emoji',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'exactMax',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-response-example-length',
        path: '/emoji',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'exactMin',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores previously invalid examples, renamed examples and absent optional fields', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                code: boundedString({ minLength: 3, maxLength: 5 }),
                optional: boundedString({ minLength: 2 }),
              },
              {
                legacyBad: { value: { code: 'x' } },
                oldName: { value: { code: 'abcd' } },
                absentOpt: { value: { code: 'abc' } },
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
                code: boundedString({ minLength: 4, maxLength: 5 }),
                optional: boundedString({ minLength: 4 }),
              },
              {
                legacyBad: { value: { code: 'xx' } },
                newName: { value: { code: 'x' } },
                absentOpt: { value: { code: 'abcd' } },
              },
            ),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_LENGTHS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports non-string example values for newly violated bounded string properties', () => {
    const before = doc({
      '/typed': {
        get: {
          responses: {
            '200': jsonResponse(
              { code: boundedString({ minLength: 1 }) },
              { ok: { value: { code: 'a' } } },
            ),
          },
        },
      },
    });
    const after = doc({
      '/typed': {
        get: {
          responses: {
            '200': jsonResponse(
              { code: boundedString({ minLength: 1 }) },
              { ok: { value: { code: 42 } } },
            ),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-length',
        path: '/typed',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'ok',
        property: 'code',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('compares multiple success status codes independently and ignores unrelated statuses', () => {
    const before = doc({
      '/orders': {
        post: {
          responses: {
            '200': jsonResponse(
              { code: boundedString({ maxLength: 5 }) },
              { ok: { value: { code: '12345' } } },
            ),
            '201': jsonResponse(
              { code: boundedString({ maxLength: 5 }) },
              { ok: { value: { code: '12345' } } },
            ),
            '400': {
              description: 'Bad Request',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
            },
            '500': {
              description: 'Server Error',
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
              { code: boundedString({ maxLength: 4 }) },
              { ok: { value: { code: '12345' } } },
            ),
            '201': jsonResponse(
              { code: boundedString({ maxLength: 5 }) },
              { ok: { value: { code: '12345' } } },
            ),
            '400': {
              description: 'Bad Request',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
            },
            '500': {
              description: 'Server Error',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
            },
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-length',
        path: '/orders',
        method: 'post',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'ok',
        property: 'code',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('matches application/json case-insensitively and rejects case collisions', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': {
              description: 'Response',
              content: {
                'Application/JSON': {
                  schema: {
                    type: 'object',
                    properties: { code: boundedString({ maxLength: 4 }) },
                  },
                  examples: { ok: { value: { code: 'abcd' } } },
                },
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': {
              description: 'Response',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { code: boundedString({ maxLength: 3 }) },
                  },
                  examples: { ok: { value: { code: 'abcd' } } },
                },
              },
            },
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-length',
        path: '/orders',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'ok',
        property: 'code',
        evidenceLevel: 'static_tool',
      },
    ]);

    const collision = doc({
      '/orders': {
        get: {
          responses: {
            '200': {
              description: 'Response',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { code: boundedString({ maxLength: 4 }) } },
                },
                'Application/JSON': {
                  schema: { type: 'object', properties: { code: boundedString({ maxLength: 4 }) } },
                },
              },
            },
          },
        },
      },
    });
    expect(compare(before, collision)).toEqual(inconclusive);
  });

  it('skips external examples and example $refs without resolving URLs', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { code: boundedString({ maxLength: 5 }) },
              {
                inline: { value: { code: '12345' } },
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
              { code: boundedString({ maxLength: 4 }) },
              {
                inline: { value: { code: '12345' } },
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
        code: 'invalid-response-example-length',
        path: '/orders',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'inline',
        property: 'code',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns inconclusive across the input for contradictory bounds, invalid bounds, refs and compositions', () => {
    const valid = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse(
              { code: boundedString({ minLength: 1, maxLength: 5 }) },
              { sample: { value: { code: 'abc' } } },
            ),
          },
        },
      },
    });

    for (const candidate of [
      // Contradictory bounds
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ code: boundedString({ minLength: 5, maxLength: 4 }) }),
            },
          },
        },
      }),
      // Negative bounds
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ code: boundedString({ minLength: -1 }) }),
            },
          },
        },
      }),
      // Non-integer bounds
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ code: boundedString({ maxLength: 2.5 }) }),
            },
          },
        },
      }),
      // Non-string type with length bounds
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ code: { type: 'integer', minLength: 1 } }),
            },
          },
        },
      }),
      // Extra keyword alongside length bounds
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ code: { type: 'string', minLength: 1, pattern: '^[a-z]+$' } }),
            },
          },
        },
      }),
      // Unsupported compositions and refs
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ code: { oneOf: [boundedString({ minLength: 1 })] } }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ code: { anyOf: [boundedString({ minLength: 1 })] } }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ code: { allOf: [boundedString({ minLength: 1 })] } }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ code: { not: boundedString({ minLength: 1 }) } }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ code: { $ref: '#/components/schemas/Code' } }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse(
                { code: boundedString({ minLength: 1 }) },
                { sample: { value: { code: 'a' } } },
                { allOf: [] },
              ),
            },
          },
        },
      }),
    ]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('bounds decoded inputs and produces deterministic output without mutating inputs', () => {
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
                  { s: boundedString({ maxLength: 10 }) },
                  { sample: { value: { s: tooLong } } },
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
              { b: boundedString({ maxLength: 2 }), a: boundedString({ minLength: 2 }) },
              {
                two: { value: { b: 'ab', a: 'ab' } },
                one: { value: { b: 'a', a: 'abc' } },
              },
            ),
          },
        },
      },
      '/a': {
        get: {
          responses: {
            '200': jsonResponse(
              { s: boundedString({ maxLength: 2 }) },
              { sample: { value: { s: 'ab' } } },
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
              { s: boundedString({ maxLength: 1 }) },
              { sample: { value: { s: 'ab' } } },
            ),
          },
        },
      },
      '/z': {
        get: {
          responses: {
            '200': jsonResponse(
              { a: boundedString({ minLength: 3 }), b: boundedString({ maxLength: 1 }) },
              {
                one: { value: { a: 'abc', b: 'a' } },
                two: { value: { a: 'ab', b: 'ab' } },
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
      { path: '/a', status: '200', exampleName: 'sample', property: 's' },
      { path: '/z', status: '200', exampleName: 'two', property: 'a' },
      { path: '/z', status: '200', exampleName: 'two', property: 'b' },
    ]);
  });

  it('ignores non-length properties while checking bounded string properties in the same example', () => {
    const before = doc({
      '/users': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                id: { type: 'string' },
                name: boundedString({ maxLength: 4 }),
              },
              { ok: { value: { id: 'u1', name: 'alex' } } },
            ),
          },
        },
      },
    });
    const after = doc({
      '/users': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                id: { type: 'string' },
                name: boundedString({ maxLength: 3 }),
              },
              { ok: { value: { id: 'u1', name: 'alex' } } },
            ),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-length',
        path: '/users',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'ok',
        property: 'name',
        evidenceLevel: 'static_tool',
      },
    ]);
  });
});
