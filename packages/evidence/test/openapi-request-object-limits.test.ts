import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_OBJECT_LIMITS_VERSION,
  compareOpenApiRequestObjectLimits,
} from '../src/openapi-request-object-limits.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });
const obj = (extra: Record<string, unknown> = {}) => ({ type: 'object', ...extra });
const body = (
  schema: unknown,
  mediaType = 'application/json',
  extra?: Record<string, unknown>,
) => ({
  content: {
    [mediaType]: {
      schema,
      ...extra,
    },
  },
});
const op = (requestBody: unknown, extra?: Record<string, unknown>) => ({
  requestBody,
  ...extra,
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestObjectLimits(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_REQUEST_OBJECT_LIMITS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request object limits', () => {
  it('reports tightened minProperties and maxProperties including newly introduced bounds and zero', () => {
    const before = doc({
      '/items': {
        post: op(
          body(
            obj({
              minProperties: 1,
              maxProperties: 10,
              properties: {
                newlyBounded: obj(),
                zeroIntroduced: obj(),
                zeroToOne: obj({ minProperties: 0 }),
                zeroTightened: obj({ maxProperties: 2 }),
              },
            }),
          ),
        ),
      },
    });
    const after = doc({
      '/items': {
        post: op(
          body(
            obj({
              minProperties: 2,
              maxProperties: 5,
              properties: {
                newlyBounded: obj({ minProperties: 1, maxProperties: 4 }),
                zeroIntroduced: obj({ minProperties: 0, maxProperties: 0 }),
                zeroToOne: obj({ minProperties: 1 }),
                zeroTightened: obj({ maxProperties: 0 }),
              },
            }),
          ),
        ),
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_OBJECT_LIMITS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'tightened-request-object-limit',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          propertyPath: [],
          keyword: 'minProperties',
          before: 1,
          after: 2,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'tightened-request-object-limit',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          propertyPath: [],
          keyword: 'maxProperties',
          before: 10,
          after: 5,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'tightened-request-object-limit',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          propertyPath: ['newlyBounded'],
          keyword: 'minProperties',
          before: null,
          after: 1,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'tightened-request-object-limit',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          propertyPath: ['newlyBounded'],
          keyword: 'maxProperties',
          before: null,
          after: 4,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'tightened-request-object-limit',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          propertyPath: ['zeroIntroduced'],
          keyword: 'minProperties',
          before: null,
          after: 0,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'tightened-request-object-limit',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          propertyPath: ['zeroIntroduced'],
          keyword: 'maxProperties',
          before: null,
          after: 0,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'tightened-request-object-limit',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          propertyPath: ['zeroTightened'],
          keyword: 'maxProperties',
          before: 2,
          after: 0,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'tightened-request-object-limit',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          propertyPath: ['zeroToOne'],
          keyword: 'minProperties',
          before: 0,
          after: 1,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('distinguishes relaxation from narrowing and ignores unchanged and widened intervals', () => {
    const before = doc({
      '/items': {
        patch: op(
          body(
            obj({
              minProperties: 2,
              maxProperties: 5,
              properties: {
                unchanged: obj({ minProperties: 0, maxProperties: 3 }),
                widened: obj({ minProperties: 2, maxProperties: 4 }),
                removedBounds: obj({ minProperties: 1, maxProperties: 2 }),
                minToZero: obj({ minProperties: 1 }),
                maxFromZero: obj({ maxProperties: 0 }),
                oneTightOneRelax: obj({ minProperties: 1, maxProperties: 4 }),
              },
            }),
          ),
        ),
      },
    });
    const after = doc({
      '/items': {
        patch: op(
          body(
            obj({
              minProperties: 1,
              maxProperties: 8,
              properties: {
                unchanged: obj({ minProperties: 0, maxProperties: 3 }),
                widened: obj({ minProperties: 0, maxProperties: 10 }),
                removedBounds: obj(),
                minToZero: obj({ minProperties: 0 }),
                maxFromZero: obj({ maxProperties: 3 }),
                oneTightOneRelax: obj({ minProperties: 2, maxProperties: 6 }),
              },
            }),
          ),
        ),
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_OBJECT_LIMITS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'tightened-request-object-limit',
          path: '/items',
          method: 'patch',
          mediaType: 'application/json',
          propertyPath: ['oneTightOneRelax'],
          keyword: 'minProperties',
          before: 1,
          after: 2,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('keeps nested objects with identical property names distinct', () => {
    const before = doc({
      '/docs': {
        post: op(
          body(
            obj({
              properties: {
                meta: obj({
                  minProperties: 1,
                  properties: {
                    meta: obj({ minProperties: 1 }),
                    'a.b': obj({ maxProperties: 5 }),
                  },
                }),
                other: obj({
                  properties: {
                    meta: obj({ maxProperties: 5 }),
                  },
                }),
              },
            }),
          ),
        ),
      },
    });
    const after = doc({
      '/docs': {
        post: op(
          body(
            obj({
              properties: {
                meta: obj({
                  minProperties: 1,
                  properties: {
                    meta: obj({ minProperties: 2 }),
                    'a.b': obj({ maxProperties: 3 }),
                  },
                }),
                other: obj({
                  properties: {
                    meta: obj({ maxProperties: 5 }),
                  },
                }),
              },
            }),
          ),
        ),
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'tightened-request-object-limit',
        path: '/docs',
        method: 'post',
        mediaType: 'application/json',
        propertyPath: ['meta', 'a.b'],
        keyword: 'maxProperties',
        before: 5,
        after: 3,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'tightened-request-object-limit',
        path: '/docs',
        method: 'post',
        mediaType: 'application/json',
        propertyPath: ['meta', 'meta'],
        keyword: 'minProperties',
        before: 1,
        after: 2,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('compares media types independently and canonicalizes casing', () => {
    const before = doc({
      '/items': {
        patch: op({
          content: {
            'Application/JSON': { schema: obj({ minProperties: 1 }) },
            'application/merge-patch+json': { schema: obj({ maxProperties: 5 }) },
          },
        }),
      },
    });
    const after = doc({
      '/items': {
        patch: op({
          content: {
            'application/json': { schema: obj({ minProperties: 1 }) },
            'application/merge-patch+json': { schema: obj({ maxProperties: 2 }) },
          },
        }),
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'tightened-request-object-limit',
        path: '/items',
        method: 'patch',
        mediaType: 'application/merge-patch+json',
        propertyPath: [],
        keyword: 'maxProperties',
        before: 5,
        after: 2,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not report removal or addition of operations, media types, or properties as bound changes', () => {
    const before = doc({
      '/removed-op': { post: op(body(obj({ minProperties: 1 }))) },
      '/kept': {
        post: op({
          content: {
            'application/json': {
              schema: obj({ properties: { gone: obj({ maxProperties: 4 }) } }),
            },
            'application/xml': { schema: obj({ minProperties: 1 }) },
          },
        }),
      },
    });
    const after = doc({
      '/added-op': { put: op(body(obj({ minProperties: 3 }))) },
      '/kept': {
        post: op({
          content: {
            'application/json': {
              schema: obj({ properties: { added: obj({ maxProperties: 1 }) } }),
            },
            'application/merge-patch+json': { schema: obj({ minProperties: 9 }) },
          },
        }),
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_OBJECT_LIMITS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('matches operations by exact path and method rather than operationId', () => {
    const before = doc({
      '/records': {
        post: op(body(obj({ minProperties: 1 })), { operationId: 'createRecord' }),
        put: op(body(obj({ minProperties: 1 })), { operationId: 'replaceRecord' }),
      },
    });
    const after = doc({
      '/records': {
        post: op(body(obj({ minProperties: 2 })), { operationId: 'replaceRecord' }),
        put: op(body(obj({ minProperties: 1 })), { operationId: 'createRecord' }),
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { path: '/records', method: 'post', keyword: 'minProperties', before: 1, after: 2 },
    ]);
  });

  it('does not echo example bodies or descriptions in diagnostics', () => {
    const secretExample = { token: 'synthetic-example-payload', secret: 'do-not-echo' };
    const before = doc({
      '/login': {
        post: op({
          description: 'Sensitive description text',
          content: {
            'application/json': {
              schema: obj({ maxProperties: 5 }),
              example: secretExample,
              examples: { sample: { value: secretExample } },
            },
          },
        }),
      },
    });
    const after = doc({
      '/login': {
        post: op({
          description: 'Sensitive description text',
          content: {
            'application/json': {
              schema: obj({ maxProperties: 2 }),
              example: secretExample,
              examples: { sample: { value: secretExample } },
            },
          },
        }),
      },
    });
    const result = compare(before, after);
    expect(result.status).toBe('complete');
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('synthetic-example-payload');
    expect(serialized).not.toContain('do-not-echo');
    expect(serialized).not.toContain('Sensitive description');
  });

  it('returns inconclusive for contradictory bounds and invalid limits', () => {
    const valid = doc({ '/a': { post: op(body(obj({ minProperties: 0 }))) } });
    const invalidSchemas = [
      obj({ minProperties: 5, maxProperties: 2 }),
      obj({ properties: { nested: obj({ minProperties: 3, maxProperties: 2 }) } }),
      obj({ minProperties: -1 }),
      obj({ maxProperties: -1 }),
      obj({ minProperties: 1.5 }),
      obj({ maxProperties: 2.25 }),
      obj({ minProperties: '1' }),
      obj({ maxProperties: null }),
      obj({ minProperties: Number.MAX_SAFE_INTEGER + 1 }),
      { minProperties: 1 },
    ];
    for (const schema of invalidSchemas) {
      expect(compare(valid, doc({ '/a': { post: op(body(schema)) } }))).toEqual(inconclusive);
      expect(compare(doc({ '/a': { post: op(body(schema)) } }), valid)).toEqual(inconclusive);
    }
  });

  it('returns inconclusive for unresolved references, unsupported compositions and extra schema keywords', () => {
    const valid = doc({ '/a': { post: op(body(obj())) } });
    const unsupported = [
      op({ $ref: '#/components/requestBodies/Body' }),
      op(body({ $ref: '#/components/schemas/Body' })),
      op(body(obj({ properties: { child: { $ref: '#/components/schemas/Child' } } }))),
      op(body({ oneOf: [obj()] })),
      op(body({ anyOf: [obj()] })),
      op(body({ allOf: [obj()] })),
      op(body({ not: obj() })),
      op(body(obj({ properties: { child: { oneOf: [obj()] } } }))),
      op(body(obj({ properties: { child: { allOf: [obj()] } } }))),
      op(body(obj({ patternProperties: { '^x-': { type: 'string' } } }))),
      op(body(obj({ additionalProperties: { type: 'string' } }))),
      op({
        content: {
          'application/json': { schema: obj() },
          'Application/Json': { schema: obj() },
        },
      }),
    ];
    for (const operation of unsupported) {
      expect(compare(valid, doc({ '/a': { post: operation } }))).toEqual(inconclusive);
    }
  });

  it('supports OpenAPI 3.0.x and 3.1.x and ignores non-object leaf properties', () => {
    const before = doc(
      {
        '/items': {
          post: op(
            body(
              obj({
                properties: {
                  title: { type: 'string' },
                  nested: obj({ minProperties: 1 }),
                },
              }),
            ),
          ),
        },
      },
      '3.1.0',
    );
    const after = doc(
      {
        '/items': {
          post: op(
            body(
              obj({
                properties: {
                  title: { type: 'string' },
                  nested: obj({ minProperties: 2 }),
                },
              }),
            ),
          ),
        },
      },
      '3.1.1',
    );
    expect(compare(before, after).diagnostics).toMatchObject([
      {
        path: '/items',
        method: 'post',
        propertyPath: ['nested'],
        keyword: 'minProperties',
        before: 1,
        after: 2,
      },
    ]);
    expect(compare(doc({}, '2.0'), doc({}))).toEqual(inconclusive);
  });

  it('produces deterministic ordering, does not mutate inputs and bounds invalid graphs', () => {
    const before = doc({
      '/z': { post: op(body(obj({ minProperties: 0 }))) },
      '/a': {
        put: op(body(obj({ minProperties: 0 }))),
        post: op(body(obj({ minProperties: 0 }))),
      },
    });
    const after = doc({
      '/z': { post: op(body(obj({ minProperties: 1 }))) },
      '/a': {
        put: op(body(obj({ minProperties: 1 }))),
        post: op(body(obj({ minProperties: 1 }))),
      },
    });
    const snapshot = structuredClone({ before, after });
    const first = compare(before, after);
    const second = compare(before, after);
    expect(first).toEqual(second);
    expect(
      first.diagnostics.map((d) =>
        d.code === 'tightened-request-object-limit' ? `${d.path}:${d.method}` : d.code,
      ),
    ).toEqual(['/a:put', '/a:post', '/z:post']);
    expect({ before, after }).toEqual(snapshot);

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
  });
});
