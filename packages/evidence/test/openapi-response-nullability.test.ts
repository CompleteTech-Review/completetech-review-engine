import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_NULLABILITY_VERSION,
  compareOpenApiResponseNullability,
} from '../src/openapi-response-nullability.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });
const jsonResponse = (
  properties: Record<string, unknown>,
  extra?: Record<string, unknown>,
  mediaType = 'application/json',
) => ({
  description: 'Response',
  content: {
    [mediaType]: {
      schema: {
        type: 'object',
        properties,
        ...extra,
      },
    },
  },
});
const prim = (type: string, nullable?: unknown) =>
  nullable === undefined ? { type } : { type, nullable };
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseNullability(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_NULLABILITY_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response nullability', () => {
  it('reports false-to-true and omitted-to-true nullability widening on retained primitive properties', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              note: prim('string', false),
              count: prim('integer'),
              amount: prim('number', false),
              active: prim('boolean'),
            }),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              note: prim('string', true),
              count: prim('integer', true),
              amount: prim('number', true),
              active: prim('boolean', true),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_NULLABILITY_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'widened-response-nullability',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          property: 'active',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'widened-response-nullability',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          property: 'amount',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'widened-response-nullability',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          property: 'count',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'widened-response-nullability',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          property: 'note',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores unchanged true, unchanged false, omitted-to-false and tightening', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              stillNull: prim('string', true),
              stillNonNull: prim('string', false),
              omittedToFalse: prim('integer', undefined),
              falseToOmitted: prim('boolean', false),
              tightenedExplicit: prim('number', true),
              tightenedOmitted: prim('string', true),
            }),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              stillNull: prim('string', true),
              stillNonNull: prim('string', false),
              omittedToFalse: prim('integer', false),
              falseToOmitted: prim('boolean', undefined),
              tightenedExplicit: prim('number', false),
              tightenedOmitted: prim('string', undefined),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_NULLABILITY_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('distinguishes omitted nullable flag from missing (removed or added) properties', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              removed: prim('string', false),
              retainedOmitted: prim('string'),
            }),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              retainedOmitted: prim('string', true),
              added: prim('string', true),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_NULLABILITY_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'widened-response-nullability',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          property: 'retainedOmitted',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('excludes type substitutions even when nullable also changes to true', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              id: prim('string', false),
              score: prim('integer'),
            }),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              id: prim('integer', true),
              score: prim('number', true),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_NULLABILITY_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('does not cross-compare a property that moves to another response status or media type', () => {
    const before = doc({
      '/orders': {
        post: {
          responses: {
            '200': jsonResponse({ note: prim('string', false) }, undefined, 'application/json'),
            '400': jsonResponse({ error: prim('string', false) }, undefined, 'application/json'),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          responses: {
            '201': jsonResponse({ note: prim('string', true) }, undefined, 'application/json'),
            '200': jsonResponse(
              { note: prim('string', true) },
              undefined,
              'application/problem+json',
            ),
            '400': jsonResponse({ error: prim('string', true) }, undefined, 'application/json'),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_NULLABILITY_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('matches +json media types and case-insensitive spellings, rejecting duplicate spellings', () => {
    const before = doc({
      '/a': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              content: {
                'Application/JSON': {
                  schema: { type: 'object', properties: { kind: prim('string', false) } },
                },
                'Application/VND.api+JSON': {
                  schema: { type: 'object', properties: { detail: prim('string') } },
                },
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { kind: prim('string', true) } },
                },
                'application/vnd.api+json': {
                  schema: { type: 'object', properties: { detail: prim('string', true) } },
                },
              },
            },
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_NULLABILITY_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'widened-response-nullability',
          path: '/a',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          property: 'kind',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'widened-response-nullability',
          path: '/a',
          method: 'get',
          status: '200',
          mediaType: 'application/vnd.api+json',
          property: 'detail',
          evidenceLevel: 'static_tool',
        },
      ],
    });

    const duplicate = doc({
      '/a': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { kind: prim('string', false) } },
                },
                'APPLICATION/JSON': {
                  schema: { type: 'object', properties: { kind: prim('string', false) } },
                },
              },
            },
          },
        },
      },
    });
    expect(compare(duplicate, after)).toEqual(inconclusive);
    expect(compare(after, duplicate)).toEqual(inconclusive);
  });

  it('produces deterministic output across reordered documents and does not mutate inputs', () => {
    const beforeA = doc({
      '/z': {
        post: {
          responses: {
            '201': jsonResponse({ b: prim('string'), a: prim('integer', false) }),
            '200': jsonResponse({ a: prim('boolean') }),
          },
        },
      },
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ state: prim('string', false) }),
          },
        },
      },
    });
    const beforeB = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ state: prim('string', false) }),
          },
        },
      },
      '/z': {
        post: {
          responses: {
            '200': jsonResponse({ a: prim('boolean') }),
            '201': jsonResponse({ a: prim('integer', false), b: prim('string') }),
          },
        },
      },
    });
    const after = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({ state: prim('string', true) }),
          },
        },
      },
      '/z': {
        post: {
          responses: {
            '200': jsonResponse({ a: prim('boolean', true) }),
            '201': jsonResponse({ b: prim('string', true), a: prim('integer', true) }),
          },
        },
      },
    });
    const snapshot = structuredClone(beforeA);
    const resultA = compare(beforeA, after);
    const resultB = compare(beforeB, after);
    expect(resultA).toEqual(resultB);
    expect(beforeA).toEqual(snapshot);
    expect(resultA.diagnostics).toEqual([
      {
        code: 'widened-response-nullability',
        path: '/a',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        property: 'state',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'widened-response-nullability',
        path: '/z',
        method: 'post',
        status: '200',
        mediaType: 'application/json',
        property: 'a',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'widened-response-nullability',
        path: '/z',
        method: 'post',
        status: '201',
        mediaType: 'application/json',
        property: 'a',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'widened-response-nullability',
        path: '/z',
        method: 'post',
        status: '201',
        mediaType: 'application/json',
        property: 'b',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns inconclusive for malformed nullable flags', () => {
    const valid = doc({
      '/a': { get: { responses: { '200': jsonResponse({ s: prim('string', false) }) } } },
    });
    for (const badFlag of ['true', 'false', 1, 0, null, {}, []]) {
      const candidate = doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ s: { type: 'string', nullable: badFlag } }),
            },
          },
        },
      });
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
    expect(() =>
      compare(
        valid,
        doc({
          '/a': {
            get: {
              responses: {
                '200': jsonResponse({ s: { type: 'string', nullable: undefined } }),
              },
            },
          },
        }),
      ),
    ).toThrow('invalid or oversized input');
  });

  it('returns inconclusive for OpenAPI 3.1 documents and 3.1 type unions', () => {
    const valid30 = doc({
      '/a': { get: { responses: { '200': jsonResponse({ s: prim('string', false) }) } } },
    });
    const doc31Union = doc(
      {
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ s: { type: ['string', 'null'] } }),
            },
          },
        },
      },
      '3.1.0',
    );
    const doc31Simple = doc(
      {
        '/a': { get: { responses: { '200': jsonResponse({ s: prim('string', true) }) } } },
      },
      '3.1.0',
    );
    const doc30Union = doc(
      {
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ s: { type: ['string', 'null'] } }),
            },
          },
        },
      },
      '3.0.3',
    );
    expect(compare(valid30, doc31Union)).toEqual(inconclusive);
    expect(compare(doc31Union, valid30)).toEqual(inconclusive);
    expect(compare(doc31Simple, doc31Union)).toEqual(inconclusive);
    expect(compare(valid30, doc30Union)).toEqual(inconclusive);
  });

  it('returns inconclusive for refs, composition, non-primitive properties and invalid statuses', () => {
    const valid = doc({
      '/a': { get: { responses: { '200': jsonResponse({ s: prim('string', false) }) } } },
    });
    for (const candidate of [
      doc({
        '/a': { get: { responses: { '200': { $ref: '#/components/responses/Ok' } } } },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: { 'application/json': { schema: { $ref: '#/components/schemas/Body' } } },
              },
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ s: { $ref: '#/components/schemas/Str' } }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ s: { type: 'object', properties: {} } }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ s: { type: 'array', items: { type: 'string' } } }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ s: { type: 'string', format: 'uuid' } }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ s: prim('string') }, { oneOf: [] }),
            },
          },
        },
      }),
      doc({
        '/a': { get: { responses: { default: jsonResponse({ s: prim('string') }) } } },
      }),
      doc({
        '/a': { get: { responses: { '2XX': jsonResponse({ s: prim('string') }) } } },
      }),
      doc({
        '/a': {
          get: {
            responses: { '200': { description: 'OK', content: { 'application/json': {} } } },
          },
        },
      }),
    ]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('bounds input graphs and does not echo examples or descriptions', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    const tooLong = 'x'.repeat(513);
    expect(() =>
      compare(
        doc({
          '/a': { get: { responses: { '200': jsonResponse({ [tooLong]: prim('string') }) } } },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');

    const result = compare(
      doc({
        '/a': {
          get: {
            responses: {
              '200': {
                description: 'private desc',
                content: {
                  'application/json': {
                    example: 'private sample',
                    schema: { type: 'object', properties: { s: prim('string', false) } },
                  },
                },
              },
            },
          },
        },
      }),
      doc({
        '/a': { get: { responses: { '200': jsonResponse({ s: prim('string', true) }) } } },
      }),
    );
    expect(JSON.stringify(result)).not.toContain('private desc');
    expect(JSON.stringify(result)).not.toContain('private sample');
  });

  it('ignores non-JSON media types and responses without content', () => {
    const before = doc({
      '/items': {
        delete: {
          responses: {
            '204': { description: 'No content' },
            '200': {
              description: 'OK',
              content: { 'text/plain': { schema: { type: 'string' } } },
            },
          },
        },
      },
    });
    const after = doc({
      '/items': {
        delete: {
          responses: {
            '204': { description: 'No content' },
            '200': {
              description: 'OK',
              content: { 'text/plain': { schema: { type: 'string', nullable: true } } },
            },
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_NULLABILITY_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('accepts required string arrays and boolean additionalProperties on object schemas', () => {
    const before = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse(
              { status: prim('string') },
              { required: ['status'], additionalProperties: false },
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
              { status: prim('string', true) },
              { required: ['status'], additionalProperties: false },
            ),
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'widened-response-nullability',
        path: '/a',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        property: 'status',
        evidenceLevel: 'static_tool',
      },
    ]);
  });
});
