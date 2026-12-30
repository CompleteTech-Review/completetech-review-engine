import { describe, expect, it } from 'vitest';
import {
  OPENAPI_CLOSED_REQUESTS_VERSION,
  compareOpenApiClosedRequests,
} from '../src/openapi-closed-requests.js';

const schema = (extra: Record<string, unknown> = {}) => ({
  type: 'object',
  properties: {},
  ...extra,
});
const operation = (
  requestSchema: unknown,
  mediaExtra: Record<string, unknown> = {},
  opExtra: Record<string, unknown> = {},
) => ({
  ...opExtra,
  requestBody: {
    content: {
      'application/json': {
        schema: requestSchema,
        ...mediaExtra,
      },
    },
  },
});
const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });
const compare = (before: unknown, after: unknown) => compareOpenApiClosedRequests(before, after);

describe('offline OpenAPI closed request object delta', () => {
  it('reports implicit open and explicit true becoming additionalProperties false', () => {
    const before = doc({
      '/items': {
        post: operation(schema()),
        patch: operation(schema({ additionalProperties: true })),
      },
    });
    const after = doc({
      '/items': {
        post: operation(schema({ additionalProperties: false })),
        patch: operation(schema({ additionalProperties: false })),
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_CLOSED_REQUESTS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'request-object-closed',
          path: '/items',
          method: 'post',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'request-object-closed',
          path: '/items',
          method: 'patch',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores unchanged closed objects and reopened objects', () => {
    const before = doc({
      '/stay-closed': { post: operation(schema({ additionalProperties: false })) },
      '/reopen-explicit': { post: operation(schema({ additionalProperties: false })) },
      '/reopen-implicit': { post: operation(schema({ additionalProperties: false })) },
      '/stay-open': { post: operation(schema({ additionalProperties: true })) },
    });
    const after = doc({
      '/stay-closed': { post: operation(schema({ additionalProperties: false })) },
      '/reopen-explicit': { post: operation(schema({ additionalProperties: true })) },
      '/reopen-implicit': { post: operation(schema()) },
      '/stay-open': { post: operation(schema()) },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_CLOSED_REQUESTS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('matches exact path and method deterministically and ignores disappearing or new operations', () => {
    const before = doc({
      '/b': {
        post: operation(schema()),
        get: operation(schema()),
      },
      '/removed': { post: operation(schema()) },
      '/a': { patch: operation(schema({ additionalProperties: true })) },
    });
    const after = doc({
      '/b': {
        post: operation(schema({ additionalProperties: false })),
        get: operation(schema()),
      },
      '/added': { post: operation(schema({ additionalProperties: false })) },
      '/a': { patch: operation(schema({ additionalProperties: false })) },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'request-object-closed',
        path: '/a',
        method: 'patch',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'request-object-closed',
        path: '/b',
        method: 'post',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores unrelated media types, missing request bodies, required changes and responses', () => {
    const before = doc({
      '/media': {
        post: operation(schema()),
        put: { requestBody: { content: { 'text/plain': { schema: schema() } } } },
        delete: {},
      },
      '/separate': {
        post: operation(
          schema({ properties: { id: { type: 'string' } }, required: ['id'] }),
          {},
          { responses: { '200': { description: 'ok' } } },
        ),
      },
    });
    const after = doc({
      '/media': {
        post: {
          requestBody: {
            content: {
              'text/plain': { schema: schema({ additionalProperties: false }) },
            },
          },
        },
        put: {
          requestBody: {
            content: {
              'text/plain': { schema: schema({ additionalProperties: false }) },
            },
          },
        },
        delete: operation(schema({ additionalProperties: false })),
      },
      '/separate': {
        post: operation(
          schema({
            properties: { id: { type: 'string' }, token: { type: 'string' } },
            required: ['id', 'token'],
          }),
          {},
          { responses: { '200': { description: 'updated' } } },
        ),
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_CLOSED_REQUESTS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('does not echo example payloads in diagnostics or inconclusive output', () => {
    const secret = 'example-payload-marker-do-not-echo';
    const before = doc({
      '/records': {
        post: operation(schema(), {
          example: { token: secret },
          examples: { sample: { value: { token: secret } } },
        }),
      },
    });
    const after = doc({
      '/records': {
        post: operation(schema({ additionalProperties: false }), {
          example: { token: secret },
          examples: { sample: { value: { token: secret } } },
        }),
      },
    });
    const closedResult = compare(before, after);
    expect(closedResult.status).toBe('complete');
    expect(closedResult.diagnostics).toHaveLength(1);
    expect(JSON.stringify(closedResult)).not.toContain(secret);

    const inconclusiveResult = compare(
      before,
      doc({
        '/records': {
          post: operation({ $ref: '#/components/schemas/Body' }, { example: { token: secret } }),
        },
      }),
    );
    expect(inconclusiveResult.status).toBe('inconclusive');
    expect(JSON.stringify(inconclusiveResult)).not.toContain(secret);
  });

  it('returns inconclusive for schema-valued additionalProperties, malformed booleans, references, composition and unsupported versions', () => {
    const base = doc({ '/a': { post: operation(schema()) } });
    for (const unsupported of [
      operation(schema({ additionalProperties: {} })),
      operation(schema({ additionalProperties: { type: 'string' } })),
      operation(schema({ additionalProperties: 'false' })),
      operation(schema({ additionalProperties: 0 })),
      operation(schema({ additionalProperties: 1 })),
      operation(schema({ additionalProperties: null })),
      operation({ $ref: '#/components/schemas/Body' }),
      operation({ allOf: [schema()] }),
      operation({ oneOf: [schema()] }),
      operation({ anyOf: [schema()] }),
      operation(schema({ required: ['ok', 42] })),
    ]) {
      expect(compare(base, doc({ '/a': { post: unsupported } }))).toEqual({
        validatorVersion: OPENAPI_CLOSED_REQUESTS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
    expect(compare(base, doc({ '/a': { post: operation(schema()) } }, '2.0'))).toEqual({
      validatorVersion: OPENAPI_CLOSED_REQUESTS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('supports OpenAPI 3.1 documents and does not mutate input', () => {
    const before = doc({ '/a': { post: operation(schema()) } }, '3.1.0');
    const after = doc(
      { '/a': { post: operation(schema({ additionalProperties: false })) } },
      '3.1.0',
    );
    const snapshot = structuredClone(before);
    expect(compare(before, after)).toEqual(compare(before, after));
    expect(before).toEqual(snapshot);
  });

  it('bounds decoded input and rejects cycles and oversized strings', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    const longString = 'a'.repeat(513);
    expect(() =>
      compare(doc({ '/a': { post: operation(schema(), { example: longString }) } }), doc({})),
    ).toThrow('invalid or oversized input');

    const tooManyKeys: Record<string, number> = {};
    for (let i = 0; i <= 1000; i++) tooManyKeys[`k${i}`] = 1;
    expect(() => compare(doc(tooManyKeys), doc({}))).toThrow('invalid or oversized input');

    let deep: unknown = 'leaf';
    for (let i = 0; i <= 12; i++) deep = { next: deep };
    expect(() => compare(deep, doc({}))).toThrow('invalid or oversized input');
  });
});
