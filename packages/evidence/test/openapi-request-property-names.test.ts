import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_PROPERTY_NAMES_VERSION,
  compareOpenApiRequestPropertyNames,
} from '../src/openapi-request-property-names.js';

const doc = (paths: unknown, openapi = '3.1.0') => ({ openapi, paths });
const mapSchema = (extra: Record<string, unknown> = {}) => ({ type: 'object', ...extra });
const body = (content: Record<string, unknown>) => ({ content });
const jsonMedia = (schema: unknown) => ({ 'application/json': { schema } });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestPropertyNames(before, after);

describe('offline OpenAPI 3.1 request propertyNames restrictions', () => {
  it('reports when an open object map becomes restricted to a finite key enum', () => {
    const before = doc({
      '/items': {
        post: {
          requestBody: body(jsonMedia(mapSchema())),
        },
      },
    });
    const after = doc({
      '/items': {
        post: {
          requestBody: body(
            jsonMedia(mapSchema({ propertyNames: { type: 'string', enum: ['z', 'a'] } })),
          ),
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_PROPERTY_NAMES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'restricted-property-names',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          allowedNames: ['a', 'z'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports only removed permitted names on partial intersection', () => {
    const before = doc({
      '/items': {
        put: {
          requestBody: body(jsonMedia(mapSchema({ propertyNames: { enum: ['c', 'a', 'b'] } }))),
        },
      },
    });
    const after = doc({
      '/items': {
        put: {
          requestBody: body(jsonMedia(mapSchema({ propertyNames: { enum: ['d', 'b', 'c'] } }))),
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_PROPERTY_NAMES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-property-names',
          path: '/items',
          method: 'put',
          mediaType: 'application/json',
          removedNames: ['a'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores reordered values and widening to a superset or open map', () => {
    const before = doc({
      '/reordered': {
        post: {
          requestBody: body(jsonMedia(mapSchema({ propertyNames: { enum: ['b', 'a'] } }))),
        },
      },
      '/superset': {
        post: {
          requestBody: body(jsonMedia(mapSchema({ propertyNames: { enum: ['a', 'b'] } }))),
        },
      },
      '/opened': {
        post: {
          requestBody: body(jsonMedia(mapSchema({ propertyNames: { enum: ['a'] } }))),
        },
      },
    });
    const after = doc({
      '/reordered': {
        post: {
          requestBody: body(jsonMedia(mapSchema({ propertyNames: { enum: ['a', 'b'] } }))),
        },
      },
      '/superset': {
        post: {
          requestBody: body(jsonMedia(mapSchema({ propertyNames: { enum: ['c', 'b', 'a'] } }))),
        },
      },
      '/opened': {
        post: {
          requestBody: body(jsonMedia(mapSchema())),
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_PROPERTY_NAMES_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('treats absent request bodies, absent application/json media, and unmatched operations as skipped', () => {
    const before = doc({
      '/no-body': {
        post: {},
      },
      '/other-media': {
        post: {
          requestBody: body({ 'text/plain': { schema: mapSchema() } }),
        },
      },
      '/only-before': {
        post: {
          requestBody: body(jsonMedia(mapSchema())),
        },
      },
    });
    const after = doc({
      '/no-body': {
        post: {
          requestBody: body(jsonMedia(mapSchema({ propertyNames: { enum: ['a'] } }))),
        },
      },
      '/other-media': {
        post: {
          requestBody: body(jsonMedia(mapSchema({ propertyNames: { enum: ['a'] } }))),
        },
      },
      '/only-after': {
        post: {
          requestBody: body(jsonMedia(mapSchema({ propertyNames: { enum: ['a'] } }))),
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_PROPERTY_NAMES_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('distinguishes absent constraints from incompatible dialects, refs, compositions, and duplicate enum keys', () => {
    const open = doc({
      '/items': { post: { requestBody: body(jsonMedia(mapSchema())) } },
    });
    const unrestrictedExplicit = doc({
      '/items': {
        post: {
          requestBody: body(jsonMedia(mapSchema({ additionalProperties: true }))),
        },
      },
    });
    expect(compare(open, unrestrictedExplicit)).toEqual({
      validatorVersion: OPENAPI_REQUEST_PROPERTY_NAMES_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    const invalid = [
      doc({ '/items': { post: { requestBody: body(jsonMedia(mapSchema())) } } }, '3.0.3'),
      doc({
        '/items': { post: { requestBody: { $ref: '#/components/requestBodies/Body' } } },
      }),
      doc({
        '/items': {
          post: { requestBody: body(jsonMedia({ allOf: [mapSchema()] })) },
        },
      }),
      doc({
        '/items': {
          post: {
            requestBody: body(
              jsonMedia(mapSchema({ propertyNames: { $ref: '#/components/schemas/AllowedKey' } })),
            ),
          },
        },
      }),
      doc({
        '/items': {
          post: {
            requestBody: body(
              jsonMedia(
                mapSchema({ propertyNames: { anyOf: [{ enum: ['a'] }, { enum: ['b'] }] } }),
              ),
            ),
          },
        },
      }),
      doc({
        '/items': {
          post: {
            requestBody: body(jsonMedia(mapSchema({ propertyNames: { enum: ['a', 'a'] } }))),
          },
        },
      }),
      doc({
        '/items': {
          post: {
            requestBody: body(jsonMedia(mapSchema({ propertyNames: { enum: [] } }))),
          },
        },
      }),
      doc({
        '/items': {
          post: {
            requestBody: body(jsonMedia(mapSchema({ propertyNames: { pattern: '^[a-z]+$' } }))),
          },
        },
      }),
      doc({
        '/items': {
          post: {
            requestBody: body(jsonMedia(mapSchema({ additionalProperties: false }))),
          },
        },
      }),
    ];

    for (const candidate of invalid) {
      expect(compare(open, candidate)).toEqual({
        validatorVersion: OPENAPI_REQUEST_PROPERTY_NAMES_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(candidate, open)).toEqual({
        validatorVersion: OPENAPI_REQUEST_PROPERTY_NAMES_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('orders diagnostics deterministically, attributes static_tool, and excludes examples or raw docs', () => {
    const before = doc({
      '/z': {
        put: { requestBody: body(jsonMedia(mapSchema())) },
        post: { requestBody: body(jsonMedia(mapSchema())) },
      },
      '/a': {
        post: { requestBody: body(jsonMedia(mapSchema({ propertyNames: { enum: ['y', 'x'] } }))) },
      },
    });
    const after = doc({
      '/a': {
        post: { requestBody: body(jsonMedia(mapSchema({ propertyNames: { enum: ['z'] } }))) },
      },
      '/z': {
        post: { requestBody: body(jsonMedia(mapSchema({ propertyNames: { enum: ['m'] } }))) },
        put: { requestBody: body(jsonMedia(mapSchema({ propertyNames: { enum: ['n'] } }))) },
      },
    });

    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_REQUEST_PROPERTY_NAMES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-property-names',
          path: '/a',
          method: 'post',
          mediaType: 'application/json',
          removedNames: ['x', 'y'],
          evidenceLevel: 'static_tool',
        },
        {
          code: 'restricted-property-names',
          path: '/z',
          method: 'post',
          mediaType: 'application/json',
          allowedNames: ['m'],
          evidenceLevel: 'static_tool',
        },
        {
          code: 'restricted-property-names',
          path: '/z',
          method: 'put',
          mediaType: 'application/json',
          allowedNames: ['n'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(compare(structuredClone(before), structuredClone(after))).toEqual(result);

    const withExamples = doc({
      '/items': {
        post: {
          requestBody: body({
            'application/json': {
              schema: mapSchema(),
              examples: { secret: { value: { raw: 'do-not-emit' } } },
            },
          }),
        },
      },
    });
    const inconclusive = compare(withExamples, doc({}));
    expect(inconclusive).toEqual({
      validatorVersion: OPENAPI_REQUEST_PROPERTY_NAMES_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(JSON.stringify(inconclusive)).not.toContain('do-not-emit');
  });

  it('rejects cyclic and oversized inputs', () => {
    const empty = doc({});
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, empty)).toThrow('invalid or oversized input');

    const longString = 'a'.repeat(513);
    expect(() =>
      compare(
        doc({
          '/items': {
            post: {
              requestBody: body(jsonMedia(mapSchema({ propertyNames: { enum: [longString] } }))),
            },
          },
        }),
        empty,
      ),
    ).toThrow('invalid or oversized input');

    const tooManyKeys = Array.from({ length: 1001 }, (_, i) => `k${i}`);
    expect(() =>
      compare(
        doc({
          '/items': {
            post: {
              requestBody: body(jsonMedia(mapSchema({ propertyNames: { enum: tooManyKeys } }))),
            },
          },
        }),
        empty,
      ),
    ).toThrow('invalid or oversized input');
  });
});
