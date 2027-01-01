import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_EXAMPLE_MULTIPLES_VERSION,
  compareOpenApiRequestExampleMultiples,
} from '../src/openapi-request-example-multiples.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });
const jsonRequest = (
  properties: Record<string, unknown>,
  examples?: Record<string, unknown>,
  extra?: Record<string, unknown>,
  mediaType = 'application/json',
) => ({
  content: {
    [mediaType]: {
      schema: {
        type: 'object',
        properties,
        ...extra,
      },
      ...(examples !== undefined ? { examples } : {}),
    },
  },
});
const multiple = (divisor: unknown, type: 'number' | 'integer' = 'number') => ({
  type,
  multipleOf: divisor,
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestExampleMultiples(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_REQUEST_EXAMPLE_MULTIPLES_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request example multipleOf comparator', () => {
  it('reports a retained example that ceases to satisfy a tightened multipleOf constraint', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            { amount: multiple(0.1) },
            { sample: { value: { amount: 0.3 } } },
          ),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            { amount: multiple(0.2) },
            { sample: { value: { amount: 0.3 } } },
          ),
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_MULTIPLES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-request-example-multiple-of',
          path: '/orders',
          method: 'post',
          mediaType: 'application/json',
          exampleName: 'sample',
          property: 'amount',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('uses exact decimal arithmetic so 0.3 remains a multiple of 0.1', () => {
    const spec = doc({
      '/prices': {
        post: {
          requestBody: jsonRequest(
            {
              price: multiple(0.1),
              ratio: multiple(0.05),
              tiny: multiple(5e-8),
              scaled: multiple(0.25),
            },
            {
              exact: {
                value: {
                  price: 0.3,
                  ratio: 0.15,
                  tiny: 1.5e-7,
                  scaled: 1.2e2,
                },
              },
            },
          ),
        },
      },
    });

    expect(compare(spec, spec)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_MULTIPLES_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('handles omitted previous constraints on retained and newly added properties', () => {
    const before = doc({
      '/items': {
        post: {
          requestBody: jsonRequest(
            { weight: { type: 'number' } },
            { sample: { value: { weight: 0.3, count: 5 } } },
          ),
        },
      },
    });
    const after = doc({
      '/items': {
        post: {
          requestBody: jsonRequest(
            { weight: multiple(0.2), count: multiple(2, 'integer') },
            { sample: { value: { weight: 0.3, count: 5 } } },
          ),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-request-example-multiple-of',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'count',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-request-example-multiple-of',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'weight',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('handles negative values, zero, negative zero, and scientific notation', () => {
    const before = doc({
      '/delta': {
        patch: {
          requestBody: jsonRequest(
            {
              negValid: multiple(0.2),
              negInvalid: multiple(0.1),
              zero: multiple(0.1),
              negZero: multiple(0.1),
              exp: multiple(1e-7),
            },
            {
              sample: {
                value: {
                  negValid: -0.6,
                  negInvalid: -0.3,
                  zero: 0,
                  negZero: -0,
                  exp: 3e-7,
                },
              },
            },
          ),
        },
      },
    });
    const after = doc({
      '/delta': {
        patch: {
          requestBody: jsonRequest(
            {
              negValid: multiple(0.3),
              negInvalid: multiple(0.2),
              zero: multiple(0.7),
              negZero: multiple(0.7),
              exp: multiple(2e-7),
            },
            {
              sample: {
                value: {
                  negValid: -0.6,
                  negInvalid: -0.3,
                  zero: 0,
                  negZero: -0,
                  exp: 3e-7,
                },
              },
            },
          ),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-request-example-multiple-of',
        path: '/delta',
        method: 'patch',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'exp',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-request-example-multiple-of',
        path: '/delta',
        method: 'patch',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'negInvalid',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns inconclusive for invalid multipleOf divisors', () => {
    const valid = doc({
      '/a': {
        post: {
          requestBody: jsonRequest({ n: multiple(0.1) }, { ok: { value: { n: 0.3 } } }),
        },
      },
    });
    for (const badDivisor of [0, -0, -0.5, '0.1', null, true]) {
      const candidate = doc({
        '/a': {
          post: {
            requestBody: jsonRequest({ n: multiple(badDivisor) }, { ok: { value: { n: 0.3 } } }),
          },
        },
      });
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('matches reordered examples deterministically without mutating inputs', () => {
    const before = doc({
      '/z': {
        put: {
          requestBody: jsonRequest(
            { b: multiple(0.1), a: multiple(1, 'integer') },
            {
              two: { value: { b: 0.3, a: 3 } },
              one: { value: { b: 0.4, a: 4 } },
            },
          ),
        },
      },
      '/a': {
        post: {
          requestBody: jsonRequest({ x: multiple(0.1) }, { sample: { value: { x: 0.3 } } }),
        },
      },
    });
    const after = doc({
      '/a': {
        post: {
          requestBody: jsonRequest({ x: multiple(0.2) }, { sample: { value: { x: 0.3 } } }),
        },
      },
      '/z': {
        put: {
          requestBody: jsonRequest(
            { a: multiple(2, 'integer'), b: multiple(0.2) },
            {
              one: { value: { a: 4, b: 0.4 } },
              two: { value: { a: 3, b: 0.3 } },
            },
          ),
        },
      },
    });
    const snapshot = structuredClone(before);
    const result = compare(before, after);
    expect(before).toEqual(snapshot);
    expect(result.diagnostics).toMatchObject([
      {
        path: '/a',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'x',
      },
      {
        path: '/z',
        method: 'put',
        mediaType: 'application/json',
        exampleName: 'two',
        property: 'a',
      },
      {
        path: '/z',
        method: 'put',
        mediaType: 'application/json',
        exampleName: 'two',
        property: 'b',
      },
    ]);
  });

  it('does not report when the example value changed or was already invalid', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            {
              changed: multiple(0.1),
              preexisting: multiple(0.2),
            },
            {
              sample: {
                value: {
                  changed: 0.3,
                  preexisting: 0.3,
                },
              },
            },
          ),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            {
              changed: multiple(0.2),
              preexisting: multiple(0.4),
            },
            {
              sample: {
                value: {
                  changed: 0.35,
                  preexisting: 0.3,
                },
              },
            },
          ),
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_MULTIPLES_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('keeps identical example names scoped to each path, method, and media type', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            { amount: multiple(0.1) },
            { shared: { value: { amount: 0.3 } } },
          ),
        },
        put: {
          requestBody: jsonRequest(
            { amount: multiple(0.1) },
            { shared: { value: { amount: 0.4 } } },
          ),
        },
      },
      '/quotes': {
        post: {
          requestBody: jsonRequest(
            { amount: multiple(0.1) },
            { shared: { value: { amount: 0.4 } } },
            undefined,
            'application/merge-patch+json',
          ),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            { amount: multiple(0.2) },
            { shared: { value: { amount: 0.3 } } },
          ),
        },
        put: {
          requestBody: jsonRequest(
            { amount: multiple(0.2) },
            { shared: { value: { amount: 0.4 } } },
          ),
        },
      },
      '/quotes': {
        post: {
          requestBody: jsonRequest(
            { amount: multiple(0.2) },
            { shared: { value: { amount: 0.4 } } },
            undefined,
            'application/merge-patch+json',
          ),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-request-example-multiple-of',
        path: '/orders',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'shared',
        property: 'amount',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('matches media types case-insensitively and emits canonical lowercase mediaType', () => {
    const before = doc({
      '/items': {
        post: {
          requestBody: jsonRequest(
            { amount: multiple(0.1) },
            { sample: { value: { amount: 0.3 } } },
            undefined,
            'Application/Merge-Patch+JSON',
          ),
        },
      },
    });
    const after = doc({
      '/items': {
        post: {
          requestBody: jsonRequest(
            { amount: multiple(0.2) },
            { sample: { value: { amount: 0.3 } } },
            undefined,
            'application/merge-patch+json',
          ),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-request-example-multiple-of',
        path: '/items',
        method: 'post',
        mediaType: 'application/merge-patch+json',
        exampleName: 'sample',
        property: 'amount',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('omits example payloads, summaries, descriptions, and numeric values from diagnostics', () => {
    const before = doc({
      '/secrets': {
        post: {
          requestBody: jsonRequest(
            { amount: multiple(0.1) },
            {
              main: {
                summary: 'private summary',
                description: 'private description',
                value: { amount: 12.3, note: 'secret payload' },
              },
            },
          ),
        },
      },
    });
    const after = doc({
      '/secrets': {
        post: {
          requestBody: jsonRequest(
            { amount: multiple(0.2) },
            {
              main: {
                summary: 'private summary 2',
                description: 'private description 2',
                value: { amount: 12.3, note: 'secret payload 2' },
              },
            },
          ),
        },
      },
    });

    const serialized = JSON.stringify(compare(before, after));
    for (const sensitive of [
      '12.3',
      '0.1',
      '0.2',
      'private summary',
      'private description',
      'secret payload',
    ]) {
      expect(serialized).not.toContain(sensitive);
    }
  });

  it('ignores externalValue and $ref examples without resolving them', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            { amount: multiple(0.1) },
            {
              inline: { value: { amount: 0.3 } },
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
            { amount: multiple(0.2) },
            {
              inline: { value: { amount: 0.3 } },
              external: { externalValue: 'https://example.invalid/req-v2.json' },
              referenced: { $ref: '#/components/examples/ReqV2' },
            },
          ),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-request-example-multiple-of',
        path: '/orders',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'inline',
        property: 'amount',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns inconclusive for unsupported $ref, composition, and requestBody shapes', () => {
    const valid = doc({
      '/a': {
        post: {
          requestBody: jsonRequest({ n: multiple(0.1) }, { ok: { value: { n: 0.3 } } }),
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
            requestBody: jsonRequest(
              { n: { $ref: '#/components/schemas/Amount' } },
              { ok: { value: { n: 0.3 } } },
            ),
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonRequest(
              { n: { oneOf: [multiple(0.1)] } },
              { ok: { value: { n: 0.3 } } },
            ),
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonRequest(
              { n: { anyOf: [multiple(0.1)] } },
              { ok: { value: { n: 0.3 } } },
            ),
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonRequest(
              { n: { allOf: [multiple(0.1)] } },
              { ok: { value: { n: 0.3 } } },
            ),
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonRequest({ n: { not: multiple(0.2) } }, { ok: { value: { n: 0.3 } } }),
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonRequest(
              { n: multiple(0.1) },
              { ok: { value: { n: 0.3 } } },
              { allOf: [] },
            ),
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: {
              content: {
                'application/json': { schema: { type: 'object', properties: {} } },
                'Application/JSON': { schema: { type: 'object', properties: {} } },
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

  it('ignores responses and schema-only narrowing without matching examples', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest({ amount: multiple(0.1) }),
          responses: {
            '200': {
              description: 'ok',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { amount: multiple(0.1) } },
                  examples: { resp: { value: { amount: 0.3 } } },
                },
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest({ amount: multiple(0.2) }),
          responses: {
            '200': {
              description: 'ok',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { amount: multiple(0.2) } },
                  examples: { resp: { value: { amount: 0.3 } } },
                },
              },
            },
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_MULTIPLES_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('throws on cyclic or oversized inputs', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    const tooLong = 'x'.repeat(513);
    expect(() =>
      compare(
        doc({
          '/a': {
            post: {
              requestBody: jsonRequest({ n: multiple(0.1) }, { [tooLong]: { value: { n: 0.3 } } }),
            },
          },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');
  });
});
