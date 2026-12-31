import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_EXAMPLE_FIT_VERSION,
  compareOpenApiResponseExampleFit,
} from '../src/openapi-response-example-fit.js';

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
const scalarEnum = (type: string, values: unknown[]) => ({ type, enum: values });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseExampleFit(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_EXAMPLE_FIT_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response example fit', () => {
  it('reports a newly invalid example when the enum narrows', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { status: scalarEnum('string', ['open', 'closed']) },
              { sample: { value: { status: 'closed' } } },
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
              { status: scalarEnum('string', ['open']) },
              { sample: { value: { status: 'closed' } } },
            ),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_FIT_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-response-example-enum',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          exampleName: 'sample',
          property: 'status',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports a newly added enum on a retained property', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { status: { type: 'string' } },
              { sample: { value: { status: 'closed' } } },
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
              { status: scalarEnum('string', ['open']) },
              { sample: { value: { status: 'closed' } } },
            ),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-enum',
        path: '/orders',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'status',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports a newly added property with an enum', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({}, { sample: { value: { status: 'closed' } } }),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { status: scalarEnum('string', ['open']) },
              { sample: { value: { status: 'closed' } } },
            ),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-enum',
        path: '/orders',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'status',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports a newly invalid example when the sample value changes', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { status: scalarEnum('string', ['open', 'closed']) },
              { sample: { value: { status: 'open' } } },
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
              { status: scalarEnum('string', ['open', 'closed']) },
              { sample: { value: { status: 'secret-invalid-value' } } },
            ),
          },
        },
      },
    });
    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_FIT_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-response-example-enum',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          exampleName: 'sample',
          property: 'status',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('secret-invalid-value');
  });

  it('keeps example contents, descriptions, summaries and enum values out of diagnostics', () => {
    const before = doc({
      '/secrets': {
        get: {
          responses: {
            '200': jsonResponse(
              { tier: scalarEnum('string', ['allowed-token']) },
              {
                main: {
                  summary: 'private summary',
                  description: 'private description',
                  value: { tier: 'allowed-token', body: 'private payload' },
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
              { tier: scalarEnum('string', ['allowed-token']) },
              {
                main: {
                  summary: 'private summary 2',
                  description: 'private description 2',
                  value: { tier: 'leaked-sample', body: 'private payload 2' },
                },
              },
            ),
          },
        },
      },
    });
    const serialized = JSON.stringify(compare(before, after));
    for (const sensitive of [
      'allowed-token',
      'leaked-sample',
      'private summary',
      'private description',
      'private payload',
    ]) {
      expect(serialized).not.toContain(sensitive);
    }
  });

  it('enforces type-sensitive membership including false, zero and null values', () => {
    const before = doc({
      '/typed': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                flag: scalarEnum('boolean', [false, true]),
                code: scalarEnum('integer', [0, 1]),
                ratio: scalarEnum('number', [0, 0.5]),
                empty: scalarEnum('null', [null]),
                label: scalarEnum('string', ['0', 'false', 'null']),
              },
              {
                ok: {
                  value: {
                    flag: false,
                    code: 0,
                    ratio: 0,
                    empty: null,
                    label: '0',
                  },
                },
              },
            ),
          },
        },
      },
    });
    const unchanged = compare(before, before);
    expect(unchanged).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_FIT_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    const mismatched = doc({
      '/typed': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                flag: scalarEnum('boolean', [false, true]),
                code: scalarEnum('integer', [0, 1]),
                ratio: scalarEnum('number', [0, 0.5]),
                empty: scalarEnum('null', [null]),
                label: scalarEnum('string', ['0', 'false', 'null']),
              },
              {
                ok: {
                  value: {
                    flag: 'false',
                    code: '0',
                    ratio: false,
                    empty: 'null',
                    label: 0,
                  },
                },
              },
            ),
          },
        },
      },
    });
    expect(compare(before, mismatched).diagnostics).toEqual([
      {
        code: 'invalid-response-example-enum',
        path: '/typed',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'ok',
        property: 'code',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-response-example-enum',
        path: '/typed',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'ok',
        property: 'empty',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-response-example-enum',
        path: '/typed',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'ok',
        property: 'flag',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-response-example-enum',
        path: '/typed',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'ok',
        property: 'label',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-response-example-enum',
        path: '/typed',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'ok',
        property: 'ratio',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores renamed examples and preexisting mismatches', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': jsonResponse(
              { status: scalarEnum('string', ['ok']) },
              {
                oldName: { value: { status: 'ok' } },
                legacyBad: { value: { status: 'bad-before' } },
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
              { status: scalarEnum('string', ['ok']) },
              {
                newName: { value: { status: 'not-compared' } },
                legacyBad: { value: { status: 'bad-after' } },
              },
            ),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_FIT_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('ignores absent optional fields and reports newly added invalid fields', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                kept: scalarEnum('string', ['a', 'b']),
                optional: scalarEnum('string', ['x', 'y']),
              },
              { sample: { value: { kept: 'a' } } },
            ),
          },
        },
      },
    });
    const afterAbsent = doc({
      '/items': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                kept: scalarEnum('string', ['a']),
                optional: scalarEnum('string', ['x']),
              },
              { sample: { value: { kept: 'a' } } },
            ),
          },
        },
      },
    });
    expect(compare(before, afterAbsent).diagnostics).toEqual([]);

    const afterAddedInvalid = doc({
      '/items': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                kept: scalarEnum('string', ['a']),
                optional: scalarEnum('string', ['x']),
              },
              { sample: { value: { kept: 'a', optional: 'z' } } },
            ),
          },
        },
      },
    });
    expect(compare(before, afterAddedInvalid).diagnostics).toEqual([
      {
        code: 'invalid-response-example-enum',
        path: '/items',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'optional',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('compares multiple success status codes independently and ignores non-2xx statuses', () => {
    const before = doc({
      '/orders': {
        post: {
          responses: {
            '200': jsonResponse(
              { status: scalarEnum('string', ['ok', 'pending']) },
              { ok: { value: { status: 'pending' } } },
            ),
            '201': jsonResponse(
              { status: scalarEnum('string', ['created', 'queued']) },
              { ok: { value: { status: 'queued' } } },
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
              { status: scalarEnum('string', ['ok']) },
              { ok: { value: { status: 'pending' } } },
            ),
            '201': jsonResponse(
              { status: scalarEnum('string', ['created', 'queued']) },
              { ok: { value: { status: 'queued' } } },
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
        code: 'invalid-response-example-enum',
        path: '/orders',
        method: 'post',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'ok',
        property: 'status',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('treats external examples and example $refs as unavailable without resolving URLs', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { status: scalarEnum('string', ['open', 'closed']) },
              {
                inline: { value: { status: 'closed' } },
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
              { status: scalarEnum('string', ['open']) },
              {
                inline: { value: { status: 'closed' } },
                external: { externalValue: 'https://example.invalid/order-v2.json' },
                referenced: { $ref: '#/components/examples/OrderV2' },
              },
            ),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_FIT_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-response-example-enum',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          exampleName: 'inline',
          property: 'status',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('returns inconclusive for unsupported composition and $ref schemas', () => {
    const valid = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse(
              { status: scalarEnum('string', ['a']) },
              { sample: { value: { status: 'a' } } },
            ),
          },
        },
      },
    });
    for (const candidate of [
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse(
                { status: { oneOf: [scalarEnum('string', ['a'])] } },
                { sample: { value: { status: 'a' } } },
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
                { status: { anyOf: [scalarEnum('string', ['a'])] } },
                { sample: { value: { status: 'a' } } },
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
                { status: { allOf: [scalarEnum('string', ['a'])] } },
                { sample: { value: { status: 'a' } } },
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
                { status: { not: scalarEnum('string', ['b']) } },
                { sample: { value: { status: 'a' } } },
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
                { status: { $ref: '#/components/schemas/Status' } },
                { sample: { value: { status: 'a' } } },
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
                { status: scalarEnum('string', ['a']) },
                { sample: { value: { status: 'a' } } },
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
                '200': jsonResponse({ s: scalarEnum('string', [tooLong]) }),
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
              { b: scalarEnum('integer', [0, 1]), a: scalarEnum('boolean', [false, true]) },
              {
                two: { value: { b: 1, a: true } },
                one: { value: { b: 0, a: false } },
              },
            ),
          },
        },
      },
      '/a': {
        get: {
          responses: {
            '200': jsonResponse(
              { s: scalarEnum('string', ['x', 'y']) },
              { sample: { value: { s: 'y' } } },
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
              { s: scalarEnum('string', ['x']) },
              { sample: { value: { s: 'y' } } },
            ),
          },
        },
      },
      '/z': {
        get: {
          responses: {
            '200': jsonResponse(
              { a: scalarEnum('boolean', [false]), b: scalarEnum('integer', [0]) },
              {
                one: { value: { a: false, b: 0 } },
                two: { value: { a: true, b: 1 } },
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

  it('ignores non-enum properties while validating enum properties in the same example', () => {
    const before = doc({
      '/users': {
        get: {
          responses: {
            '200': jsonResponse(
              {
                id: { type: 'string' },
                role: scalarEnum('string', ['admin', 'member']),
              },
              { ok: { value: { id: 'u1', role: 'member' } } },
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
                role: scalarEnum('string', ['admin']),
              },
              { ok: { value: { id: 'u1', role: 'member' } } },
            ),
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-response-example-enum',
        path: '/users',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'ok',
        property: 'role',
        evidenceLevel: 'static_tool',
      },
    ]);
  });
});
