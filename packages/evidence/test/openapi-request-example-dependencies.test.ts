import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_EXAMPLE_DEPENDENCIES_VERSION,
  compareOpenApiRequestExampleDependencies,
} from '../src/openapi-request-example-dependencies.js';

const doc = (paths: unknown, openapi = '3.1.0') => ({ openapi, paths });

const jsonRequest = (
  dependentRequired?: Record<string, string[]>,
  examples?: Record<string, unknown>,
  extraSchema?: Record<string, unknown>,
  extraMedia?: Record<string, unknown>,
) => ({
  content: {
    'application/json': {
      schema: {
        type: 'object',
        ...(dependentRequired !== undefined ? { dependentRequired } : {}),
        ...extraSchema,
      },
      ...(examples !== undefined ? { examples } : {}),
      ...extraMedia,
    },
  },
});

const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestExampleDependencies(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_REQUEST_EXAMPLE_DEPENDENCIES_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI 3.1 request example dependentRequired', () => {
  it('reports an unchanged example that newly violates an added dependentRequired rule', () => {
    const example = { billingCard: 'tok_123' };
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(undefined, { sample: { value: example } }),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            { billingCard: ['billingAddress'] },
            { sample: { value: example } },
          ),
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_DEPENDENCIES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'missing-dependent-required-property',
          path: '/orders',
          method: 'post',
          mediaType: 'application/json',
          exampleName: 'sample',
          missingProperty: 'billingAddress',
          triggeredBy: ['billingCard'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('treats false, zero, -0 and null as present for both triggers and required siblings', () => {
    const before = doc({
      '/flags': {
        post: {
          requestBody: jsonRequest(undefined, {
            falsyTriggers: {
              value: { flag: false, count: 0, negZero: -0, note: null },
            },
            falsySiblings: {
              value: { trigger: false, reqBool: false, reqNum: 0, reqNegZero: -0, reqNull: null },
            },
          }),
        },
      },
    });
    const after = doc({
      '/flags': {
        post: {
          requestBody: jsonRequest(
            {
              flag: ['missingForFalse'],
              count: ['missingForZero'],
              negZero: ['missingForNegZero'],
              note: ['missingForNull'],
              trigger: ['reqBool', 'reqNum', 'reqNegZero', 'reqNull'],
            },
            {
              falsyTriggers: {
                value: { flag: false, count: 0, negZero: -0, note: null },
              },
              falsySiblings: {
                value: { trigger: false, reqBool: false, reqNum: 0, reqNegZero: -0, reqNull: null },
              },
            },
          ),
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_DEPENDENCIES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'missing-dependent-required-property',
          path: '/flags',
          method: 'post',
          mediaType: 'application/json',
          exampleName: 'falsyTriggers',
          missingProperty: 'missingForFalse',
          triggeredBy: ['flag'],
          evidenceLevel: 'static_tool',
        },
        {
          code: 'missing-dependent-required-property',
          path: '/flags',
          method: 'post',
          mediaType: 'application/json',
          exampleName: 'falsyTriggers',
          missingProperty: 'missingForNegZero',
          triggeredBy: ['negZero'],
          evidenceLevel: 'static_tool',
        },
        {
          code: 'missing-dependent-required-property',
          path: '/flags',
          method: 'post',
          mediaType: 'application/json',
          exampleName: 'falsyTriggers',
          missingProperty: 'missingForNull',
          triggeredBy: ['note'],
          evidenceLevel: 'static_tool',
        },
        {
          code: 'missing-dependent-required-property',
          path: '/flags',
          method: 'post',
          mediaType: 'application/json',
          exampleName: 'falsyTriggers',
          missingProperty: 'missingForZero',
          triggeredBy: ['count'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('deduplicates missing siblings across several overlapping rules and lists triggers in code-unit order', () => {
    const example = { zebra: 1, alpha: 2, middle: 3 };
    const before = doc({
      '/checkout': {
        post: {
          requestBody: jsonRequest(undefined, { combined: { value: example } }),
        },
      },
    });
    const after = doc({
      '/checkout': {
        post: {
          requestBody: jsonRequest(
            {
              zebra: ['shared', 'onlyZebra'],
              alpha: ['shared', 'alsoMissing'],
              middle: ['shared', 'alsoMissing'],
            },
            { combined: { value: example } },
          ),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'missing-dependent-required-property',
        path: '/checkout',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'combined',
        missingProperty: 'alsoMissing',
        triggeredBy: ['alpha', 'middle'],
        evidenceLevel: 'static_tool',
      },
      {
        code: 'missing-dependent-required-property',
        path: '/checkout',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'combined',
        missingProperty: 'onlyZebra',
        triggeredBy: ['zebra'],
        evidenceLevel: 'static_tool',
      },
      {
        code: 'missing-dependent-required-property',
        path: '/checkout',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'combined',
        missingProperty: 'shared',
        triggeredBy: ['alpha', 'middle', 'zebra'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores absent triggers and corrected examples', () => {
    const before = doc({
      '/payments': {
        post: {
          requestBody: jsonRequest(
            { cardNumber: ['cvv'] },
            {
              noTrigger: { value: { method: 'cash' } },
              fixed: { value: { cardNumber: '4242', cvv: '123' } },
              newlyFixed: { value: { cardNumber: '4242' } },
            },
          ),
        },
      },
    });
    const after = doc({
      '/payments': {
        post: {
          requestBody: jsonRequest(
            { cardNumber: ['cvv', 'expiry'], bankAccount: ['routingNumber'] },
            {
              noTrigger: { value: { method: 'cash' } },
              fixed: { value: { cardNumber: '4242', cvv: '123', expiry: '12/30' } },
              newlyFixed: { value: { cardNumber: '4242', cvv: '123', expiry: '12/30' } },
            },
          ),
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_DEPENDENCIES_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('does not re-report preexisting missing siblings even when another trigger overlaps them', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest({ a: ['shared'] }, { sample: { value: { a: 1, b: 2 } } }),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            { a: ['shared'], b: ['shared', 'fresh'] },
            { sample: { value: { a: 1, b: 2 } } },
          ),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'missing-dependent-required-property',
        path: '/orders',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'sample',
        missingProperty: 'fresh',
        triggeredBy: ['b'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('matches by operation, case-insensitive media type and example identity while ignoring unrelated operations', () => {
    const before = doc({
      '/unrelated': {
        get: { responses: { '200': { description: 'ok' } } },
      },
      '/items': {
        post: {
          requestBody: {
            content: {
              'Application/JSON': {
                schema: { type: 'object' },
                examples: {
                  retained: { value: { a: 1 } },
                  removed: { value: { a: 1 } },
                  renamedOld: { value: { a: 1 } },
                },
              },
            },
          },
        },
        put: {
          requestBody: jsonRequest({ a: ['b'] }, { retained: { value: { a: 1, b: 2 } } }),
        },
      },
    });
    const after = doc({
      '/unrelated': {
        get: { responses: { '200': { description: 'ok' } } },
      },
      '/added-op': {
        post: {
          requestBody: jsonRequest({ a: ['b'] }, { retained: { value: { a: 1 } } }),
        },
      },
      '/items': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: { type: 'object', dependentRequired: { a: ['b'] } },
                examples: {
                  retained: { value: { a: 1 } },
                  renamedNew: { value: { a: 1 } },
                  added: { value: { a: 1 } },
                },
              },
            },
          },
        },
        put: {
          requestBody: jsonRequest({ a: ['b'] }, { retained: { value: { a: 1, b: 2 } } }),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'missing-dependent-required-property',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'retained',
        missingProperty: 'b',
        triggeredBy: ['a'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('skips externalValue and $ref example entries without fetching URLs', () => {
    const fetchSpy = () => {
      throw new Error('network access is forbidden');
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy as typeof fetch;
    try {
      const before = doc({
        '/upload': {
          post: {
            requestBody: jsonRequest(undefined, {
              external: { externalValue: 'https://example.invalid/payload.json' },
              ref: { $ref: '#/components/examples/Shared' },
              inline: { value: { a: 1 } },
            }),
          },
        },
      });
      const after = doc({
        '/upload': {
          post: {
            requestBody: jsonRequest(
              { a: ['b'] },
              {
                external: { externalValue: 'https://example.invalid/payload.json' },
                ref: { $ref: '#/components/examples/Shared' },
                inline: { value: { a: 1 } },
              },
            ),
          },
        },
      });

      expect(compare(before, after)).toEqual({
        validatorVersion: OPENAPI_REQUEST_EXAMPLE_DEPENDENCIES_VERSION,
        status: 'complete',
        diagnostics: [
          {
            code: 'missing-dependent-required-property',
            path: '/upload',
            method: 'post',
            mediaType: 'application/json',
            exampleName: 'inline',
            missingProperty: 'b',
            triggeredBy: ['a'],
            evidenceLevel: 'static_tool',
          },
        ],
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('returns inconclusive for OpenAPI 3.0 documents', () => {
    const d = doc(
      {
        '/orders': {
          post: {
            requestBody: jsonRequest({ a: ['b'] }, { sample: { value: { a: 1 } } }),
          },
        },
      },
      '3.0.3',
    );
    expect(compare(d, d)).toEqual(inconclusive);
  });

  it('returns inconclusive for $ref, composition, duplicate media types and malformed dependentRequired', () => {
    const valid = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest({ a: ['b'] }, { sample: { value: { a: 1, b: 2 } } }),
        },
      },
    });

    const cases: unknown[] = [
      // $ref requestBody
      doc({
        '/orders': {
          post: { requestBody: { $ref: '#/components/requestBodies/Order' } },
        },
      }),
      // $ref schema
      doc({
        '/orders': {
          post: {
            requestBody: {
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/Order' } },
              },
            },
          },
        },
      }),
      // composition keyword
      doc({
        '/orders': {
          post: {
            requestBody: jsonRequest({ a: ['b'] }, undefined, { allOf: [{ type: 'object' }] }),
          },
        },
      }),
      // duplicate media type differing by case
      doc({
        '/orders': {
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
      // non-array dependentRequired entry
      doc({
        '/orders': {
          post: {
            requestBody: jsonRequest({ a: 'b' as unknown as string[] }),
          },
        },
      }),
      // duplicate sibling in dependentRequired entry
      doc({
        '/orders': {
          post: {
            requestBody: jsonRequest({ a: ['b', 'b'] }),
          },
        },
      }),
      // non-object inline example value
      doc({
        '/orders': {
          post: {
            requestBody: jsonRequest(undefined, { bad: { value: ['not-an-object'] } }),
          },
        },
      }),
      // unknown root field (e.g. components)
      { openapi: '3.1.0', paths: {}, components: {} },
    ];

    for (const invalid of cases) {
      expect(compare(valid, invalid)).toEqual(inconclusive);
      expect(compare(invalid, valid)).toEqual(inconclusive);
    }
  });

  it('throws on cyclic, non-JSON and oversized inputs', () => {
    const valid = doc({});
    const cyclic: Record<string, unknown> = { openapi: '3.1.0', paths: {} };
    cyclic.self = cyclic;
    expect(() => compare(cyclic, valid)).toThrow('invalid or oversized input');

    const nonJson = doc({ '/a': { post: { operationId: 'ok', bad: undefined } } });
    expect(() => compare(nonJson, valid)).toThrow('invalid or oversized input');

    const longString = doc({
      '/a': { post: { responses: { '200': { description: 'x'.repeat(513) } } } },
    });
    expect(() => compare(longString, valid)).toThrow('invalid or oversized input');

    let deep: unknown = {};
    for (let i = 0; i < 18; i += 1) deep = { a: deep };
    expect(() => compare(deep, valid)).toThrow('invalid or oversized input');
  });

  it('does not echo example values, summaries or descriptions in diagnostics', () => {
    const secret = 'sensitive-example-token-value';
    const before = doc({
      '/secret': {
        post: {
          requestBody: jsonRequest(undefined, {
            sample: { summary: secret, description: secret, value: { trigger: secret } },
          }),
        },
      },
    });
    const after = doc({
      '/secret': {
        post: {
          requestBody: jsonRequest(
            { trigger: ['needed'] },
            { sample: { summary: secret, description: secret, value: { trigger: secret } } },
          ),
        },
      },
    });

    const result = compare(before, after);
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(result.diagnostics).toHaveLength(1);
  });
});
