import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_EXAMPLE_OBJECT_CLOSURE_VERSION,
  compareOpenApiResponseExampleObjectClosure,
} from '../src/openapi-response-example-object-closure.js';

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
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseExampleObjectClosure(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_EXAMPLE_OBJECT_CLOSURE_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response example object closure', () => {
  it('reports undeclared example members when additionalProperties changes from absent to false', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { id: { type: 'string' } },
              { sample: { value: { id: 'o-1', extra: 'legacy' } } },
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
              { id: { type: 'string' } },
              { sample: { value: { id: 'o-1', extra: 'legacy' } } },
              { additionalProperties: false },
            ),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_OBJECT_CLOSURE_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'forbidden-response-example-property',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          exampleName: 'sample',
          property: 'extra',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports undeclared example members when additionalProperties changes from true to false', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { id: { type: 'string' } },
              { sample: { value: { id: 'o-1', extraA: 1, extraB: 2 } } },
              { additionalProperties: true },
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
              { id: { type: 'string' } },
              { sample: { value: { id: 'o-1', extraA: 1, extraB: 2 } } },
              { additionalProperties: false },
            ),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'forbidden-response-example-property',
        path: '/orders',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'extraA',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'forbidden-response-example-property',
        path: '/orders',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'extraB',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports a dropped declared field when the schema is closed', () => {
    const before = doc({
      '/users': {
        get: {
          responses: {
            '200': jsonResponse(
              { id: { type: 'string' }, legacy: { type: 'string' } },
              { ok: { value: { id: 'u-1', legacy: 'old' } } },
              { additionalProperties: false },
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
              { id: { type: 'string' } },
              { ok: { value: { id: 'u-1', legacy: 'old' } } },
              { additionalProperties: false },
            ),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'forbidden-response-example-property',
        path: '/users',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'ok',
        property: 'legacy',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports newly added undeclared properties in a retained example under a closed schema', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': jsonResponse(
              { id: { type: 'string' } },
              { ok: { value: { id: 'i-1' } } },
              { additionalProperties: false },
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
              { id: { type: 'string' } },
              { ok: { value: { id: 'i-1', unexpected: true } } },
              { additionalProperties: false },
            ),
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'forbidden-response-example-property',
        path: '/items',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'ok',
        property: 'unexpected',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('produces no diagnostic when an open schema drops a declared field', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': jsonResponse(
              { id: { type: 'string' }, legacy: { type: 'string' } },
              { ok: { value: { id: 'i-1', legacy: 'kept' } } },
              { additionalProperties: true },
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
              { id: { type: 'string' } },
              { ok: { value: { id: 'i-1', legacy: 'kept' } } },
            ),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_OBJECT_CLOSURE_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('compares two response codes with the same example name independently and ignores non-2xx', () => {
    const before = doc({
      '/orders': {
        post: {
          responses: {
            '200': jsonResponse(
              { id: { type: 'string' } },
              { shared: { value: { id: '1', extra200: 'a' } } },
            ),
            '201': jsonResponse(
              { id: { type: 'string' } },
              { shared: { value: { id: '2', extra201: 'b' } } },
              { additionalProperties: true },
            ),
            '400': {
              description: 'Bad Request',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/Error' } },
              },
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
              { id: { type: 'string' } },
              { shared: { value: { id: '1', extra200: 'a' } } },
              { additionalProperties: false },
            ),
            '201': jsonResponse(
              { id: { type: 'string' } },
              { shared: { value: { id: '2', extra201: 'b' } } },
              { additionalProperties: true },
            ),
            '400': {
              description: 'Bad Request',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/Error' } },
              },
            },
          },
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'forbidden-response-example-property',
        path: '/orders',
        method: 'post',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'shared',
        property: 'extra200',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('produces no diagnostic for a simultaneous property rename in schema and example', () => {
    const before = doc({
      '/accounts': {
        get: {
          responses: {
            '200': jsonResponse(
              { oldName: { type: 'string' } },
              { main: { value: { oldName: 'value' } } },
              { additionalProperties: false },
            ),
          },
        },
      },
    });
    const after = doc({
      '/accounts': {
        get: {
          responses: {
            '200': jsonResponse(
              { newName: { type: 'string' } },
              { main: { value: { newName: 'value' } } },
              { additionalProperties: false },
            ),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_OBJECT_CLOSURE_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('ignores unchanged stale extras that were already forbidden in before', () => {
    const before = doc({
      '/accounts': {
        get: {
          responses: {
            '200': jsonResponse(
              { id: { type: 'string' } },
              { main: { value: { id: '1', staleExtra: 'old' } } },
              { additionalProperties: false },
            ),
          },
        },
      },
    });
    const after = doc({
      '/accounts': {
        get: {
          responses: {
            '200': jsonResponse(
              { id: { type: 'string' } },
              { main: { value: { id: '1', staleExtra: 'updated' } } },
              { additionalProperties: false },
            ),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_OBJECT_CLOSURE_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('treats reordered properties identically and does not mutate inputs', () => {
    const before = doc({
      '/z': {
        post: {
          responses: {
            '200': jsonResponse(
              { b: { type: 'string' }, a: { type: 'string' } },
              {
                second: { value: { z: 1, b: 'b', a: 'a', y: 2 } },
                first: { value: { a: 'a', b: 'b' } },
              },
            ),
          },
        },
        get: {
          responses: {
            '200': jsonResponse({ id: { type: 'string' } }, { ok: { value: { id: '1', x: 1 } } }),
          },
        },
      },
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ id: { type: 'string' } }, { ok: { value: { id: '1', m: 1 } } }),
          },
        },
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse(
              { id: { type: 'string' } },
              { ok: { value: { m: 1, id: '1' } } },
              { additionalProperties: false },
            ),
          },
        },
      },
      '/z': {
        get: {
          responses: {
            '200': jsonResponse(
              { id: { type: 'string' } },
              { ok: { value: { x: 1, id: '1' } } },
              { additionalProperties: false },
            ),
          },
        },
        post: {
          responses: {
            '200': jsonResponse(
              { a: { type: 'string' }, b: { type: 'string' } },
              {
                first: { value: { b: 'b', a: 'a' } },
                second: { value: { y: 2, a: 'a', z: 1, b: 'b' } },
              },
              { additionalProperties: false },
            ),
          },
        },
      },
    });

    const snapshot = structuredClone(before);
    const result = compare(before, after);
    expect(before).toEqual(snapshot);
    expect(result.diagnostics).toMatchObject([
      { path: '/a', method: 'get', status: '200', exampleName: 'ok', property: 'm' },
      { path: '/z', method: 'get', status: '200', exampleName: 'ok', property: 'x' },
      { path: '/z', method: 'post', status: '200', exampleName: 'second', property: 'y' },
      { path: '/z', method: 'post', status: '200', exampleName: 'second', property: 'z' },
    ]);
  });

  it('never retains or emits example field values, summaries or descriptions (message canaries)', () => {
    const before = doc({
      '/secrets': {
        get: {
          responses: {
            '200': jsonResponse(
              { id: { type: 'string' } },
              {
                main: {
                  summary: 'CANARY_SUMMARY_BEFORE',
                  description: 'CANARY_DESCRIPTION_BEFORE',
                  value: { id: 'CANARY_ID_BEFORE', extra: 'CANARY_SECRET_BEFORE' },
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
              { id: { type: 'string' } },
              {
                main: {
                  summary: 'CANARY_SUMMARY_AFTER',
                  description: 'CANARY_DESCRIPTION_AFTER',
                  value: { id: 'CANARY_ID_AFTER', extra: 'CANARY_SECRET_AFTER' },
                },
              },
              { additionalProperties: false },
            ),
          },
        },
      },
    });

    const result = compare(before, after);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toHaveLength(1);
    const serialized = JSON.stringify(result);
    for (const canary of [
      'CANARY_SUMMARY_BEFORE',
      'CANARY_DESCRIPTION_BEFORE',
      'CANARY_ID_BEFORE',
      'CANARY_SECRET_BEFORE',
      'CANARY_SUMMARY_AFTER',
      'CANARY_DESCRIPTION_AFTER',
      'CANARY_ID_AFTER',
      'CANARY_SECRET_AFTER',
    ]) {
      expect(serialized).not.toContain(canary);
    }
  });

  it('returns inconclusive for compositions, patternProperties, unevaluatedProperties and unresolved schemas', () => {
    const valid = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse(
              { id: { type: 'string' } },
              { sample: { value: { id: '1' } } },
              { additionalProperties: false },
            ),
          },
        },
      },
    });
    const unsupportedCandidates = [
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse(
                { id: { type: 'string' } },
                { sample: { value: { id: '1' } } },
                { allOf: [] },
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
                { id: { type: 'string' } },
                { sample: { value: { id: '1' } } },
                { oneOf: [] },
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
                { id: { type: 'string' } },
                { sample: { value: { id: '1' } } },
                { anyOf: [] },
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
                { id: { type: 'string' } },
                { sample: { value: { id: '1' } } },
                { not: { type: 'null' } },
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
                { id: { type: 'string' } },
                { sample: { value: { id: '1' } } },
                { patternProperties: { '^x-': { type: 'string' } } },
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
                { id: { type: 'string' } },
                { sample: { value: { id: '1' } } },
                { unevaluatedProperties: false },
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
                { id: { type: 'string' } },
                { sample: { value: { id: '1' } } },
                { additionalProperties: { type: 'string' } },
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
                { id: { type: 'string' } },
                { sample: { value: { id: '1' } } },
                { additionalProperties: 'false' },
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
                { id: { $ref: '#/components/schemas/Id' } },
                { sample: { value: { id: '1' } } },
                { additionalProperties: false },
              ),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': {
                description: 'Response',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Order' },
                  },
                },
              },
            },
          },
        },
      }),
    ];

    for (const candidate of unsupportedCandidates) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('rejects ambiguous identities and skips external or referenced examples', () => {
    const valid = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ id: { type: 'string' } }),
          },
        },
      },
    });
    const duplicateMediaCase = doc({
      '/a': {
        get: {
          responses: {
            '200': {
              description: 'Response',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { id: { type: 'string' } } },
                },
                'Application/JSON': {
                  schema: { type: 'object', properties: { id: { type: 'string' } } },
                },
              },
            },
          },
        },
      },
    });
    expect(compare(valid, duplicateMediaCase)).toEqual(inconclusive);

    const rangeStatus = doc({
      '/a': {
        get: {
          responses: {
            '2XX': jsonResponse({ id: { type: 'string' } }),
          },
        },
      },
    });
    expect(compare(valid, rangeStatus)).toEqual(inconclusive);

    const beforeExt = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { id: { type: 'string' } },
              {
                inline: { value: { id: '1', extra: true } },
                external: { externalValue: 'https://example.invalid/order.json' },
                referenced: { $ref: '#/components/examples/Order' },
              },
            ),
          },
        },
      },
    });
    const afterExt = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { id: { type: 'string' } },
              {
                inline: { value: { id: '1', extra: true } },
                external: { externalValue: 'https://example.invalid/order-v2.json' },
                referenced: { $ref: '#/components/examples/OrderV2' },
              },
              { additionalProperties: false },
            ),
          },
        },
      },
    });
    expect(compare(beforeExt, afterExt).diagnostics).toEqual([
      {
        code: 'forbidden-response-example-property',
        path: '/orders',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        exampleName: 'inline',
        property: 'extra',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('bounds inputs and output', () => {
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
                '200': jsonResponse({ id: { type: 'string' } }, { [tooLong]: { value: {} } }),
              },
            },
          },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');

    // Trigger > 1000 diagnostics (2 examples x 501 extra properties = 1002 diagnostics)
    const extraValue: Record<string, number> = {};
    for (let i = 0; i < 501; i++) {
      extraValue[`p${i}`] = i;
    }
    const beforeMany = doc({
      '/bulk': {
        get: {
          responses: {
            '200': jsonResponse(
              {},
              {
                ex1: { value: extraValue },
                ex2: { value: extraValue },
              },
            ),
          },
        },
      },
    });
    const afterMany = doc({
      '/bulk': {
        get: {
          responses: {
            '200': jsonResponse(
              {},
              {
                ex1: { value: extraValue },
                ex2: { value: extraValue },
              },
              { additionalProperties: false },
            ),
          },
        },
      },
    });
    expect(compare(beforeMany, afterMany)).toEqual(inconclusive);
  });
});
