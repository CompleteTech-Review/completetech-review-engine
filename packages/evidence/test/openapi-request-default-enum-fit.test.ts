import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_DEFAULT_ENUM_FIT_VERSION,
  compareOpenApiRequestDefaultEnumFit,
} from '../src/openapi-request-default-enum-fit.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });
const jsonBody = (
  properties: Record<string, unknown>,
  extra?: Record<string, unknown>,
  mediaName = 'application/json',
) => ({
  content: {
    [mediaName]: {
      schema: {
        type: 'object',
        properties,
        ...extra,
      },
    },
  },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestDefaultEnumFit(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_REQUEST_DEFAULT_ENUM_FIT_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request default enum fit', () => {
  it('reports retained request defaults excluded by a narrowed enum with JSON Pointer locations', () => {
    const secretDefault = 'super-secret-default-value';
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({
            status: {
              type: 'string',
              enum: ['draft', secretDefault, 'active'],
              default: secretDefault,
            },
          }),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({
            status: { type: 'string', enum: ['draft', 'active'], default: secretDefault },
          }),
        },
      },
    });

    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_REQUEST_DEFAULT_ENUM_FIT_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'retained-request-default-excluded-by-enum',
          path: '/orders',
          method: 'post',
          mediaType: 'application/json',
          propertyPath: ['status'],
          beforeLocation:
            '/paths/~1orders/post/requestBody/content/application~1json/schema/properties/status',
          afterLocation:
            '/paths/~1orders/post/requestBody/content/application~1json/schema/properties/status',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain(secretDefault);
  });

  it('supports nested property paths and escapes ~ and / in JSON Pointer locations', () => {
    const before = doc({
      '/v1/orders': {
        patch: {
          requestBody: jsonBody({
            'a/b~c': {
              type: 'object',
              properties: {
                mode: { type: 'string', enum: ['fast', 'safe'], default: 'fast' },
              },
            },
          }),
        },
      },
    });
    const after = doc({
      '/v1/orders': {
        patch: {
          requestBody: jsonBody({
            'a/b~c': {
              type: 'object',
              properties: {
                mode: { type: 'string', enum: ['safe'], default: 'fast' },
              },
            },
          }),
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_DEFAULT_ENUM_FIT_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'retained-request-default-excluded-by-enum',
          path: '/v1/orders',
          method: 'patch',
          mediaType: 'application/json',
          propertyPath: ['a/b~c', 'mode'],
          beforeLocation:
            '/paths/~1v1~1orders/patch/requestBody/content/application~1json/schema/properties/a~1b~0c/properties/mode',
          afterLocation:
            '/paths/~1v1~1orders/patch/requestBody/content/application~1json/schema/properties/a~1b~0c/properties/mode',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('distinguishes removal of a default from retention of an excluded value', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({
            removed: { type: 'string', enum: ['old', 'new'], default: 'old' },
            retained: { type: 'string', enum: ['old', 'new'], default: 'old' },
          }),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({
            removed: { type: 'string', enum: ['new'] },
            retained: { type: 'string', enum: ['new'], default: 'old' },
          }),
        },
      },
    });

    const result = compare(before, after);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'retained-request-default-excluded-by-enum',
        path: '/orders',
        method: 'post',
        mediaType: 'application/json',
        propertyPath: ['retained'],
        beforeLocation:
          '/paths/~1orders/post/requestBody/content/application~1json/schema/properties/retained',
        afterLocation:
          '/paths/~1orders/post/requestBody/content/application~1json/schema/properties/retained',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores narrowing that leaves the default valid and simultaneous default repair', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({
            stillValid: { type: 'string', enum: ['a', 'b', 'c'], default: 'a' },
            repaired: { type: 'string', enum: ['legacy', 'modern'], default: 'legacy' },
          }),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({
            stillValid: { type: 'string', enum: ['a', 'b'], default: 'a' },
            repaired: { type: 'string', enum: ['modern'], default: 'modern' },
          }),
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_DEFAULT_ENUM_FIT_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('requires that the previous default was admitted by the baseline schema', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({
            notInEnum: { type: 'string', enum: ['a', 'b'], default: 'c' },
            wrongType: { type: 'string', enum: ['a', 'b'], default: 0 },
            nonNullableNull: { type: 'string', enum: ['a', 'b'], default: null },
          }),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({
            notInEnum: { type: 'string', enum: ['a'], default: 'c' },
            wrongType: { type: 'string', enum: ['a'], default: 0 },
            nonNullableNull: { type: 'string', enum: ['a'], default: null },
          }),
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_DEFAULT_ENUM_FIT_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('keeps null, false, zero and equivalent-looking strings strictly separate', () => {
    const allValues = [null, false, 0, 'null', 'false', '0'];
    const before = doc({
      '/scalars': {
        post: {
          requestBody: jsonBody({
            keepZeroDropStrZero: { enum: allValues, default: 0 },
            dropZeroKeepStrZero: { enum: allValues, default: 0 },
            keepFalseDropStrFalse: { enum: allValues, default: false },
            dropFalseKeepStrFalse: { enum: allValues, default: false },
            keepNullDropStrNull: { enum: allValues, default: null },
            dropNullKeepStrNull: { enum: allValues, default: null },
            dropZeroWhenDefaultFalse: { enum: allValues, default: false },
            repairedZeroToStrZero: { enum: [0], default: 0 },
            baselineMismatch: { enum: [0], default: '0' },
          }),
        },
      },
    });
    const after = doc({
      '/scalars': {
        post: {
          requestBody: jsonBody({
            keepZeroDropStrZero: { enum: [null, false, 0, 'null', 'false'], default: 0 },
            dropZeroKeepStrZero: { enum: [null, false, 'null', 'false', '0'], default: 0 },
            keepFalseDropStrFalse: { enum: [null, false, 0, 'null', '0'], default: false },
            dropFalseKeepStrFalse: { enum: [null, 0, 'null', 'false', '0'], default: false },
            keepNullDropStrNull: { enum: [null, false, 0, 'false', '0'], default: null },
            dropNullKeepStrNull: { enum: [false, 0, 'null', 'false', '0'], default: null },
            dropZeroWhenDefaultFalse: { enum: [null, false, 'null', 'false', '0'], default: false },
            repairedZeroToStrZero: { enum: ['0'], default: '0' },
            baselineMismatch: { enum: [false], default: '0' },
          }),
        },
      },
    });

    const result = compare(before, after);
    expect(result.status).toBe('complete');
    expect(result.diagnostics.map((d) => ('propertyPath' in d ? d.propertyPath : []))).toEqual([
      ['dropFalseKeepStrFalse'],
      ['dropNullKeepStrNull'],
      ['dropZeroKeepStrZero'],
    ]);
  });

  it('compares identical property paths on different operations and media types independently', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: {
            content: {
              'Application/JSON': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', enum: ['a', 'b'], default: 'b' },
                  },
                },
              },
              'application/merge-patch+json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', enum: ['a', 'b'], default: 'b' },
                  },
                },
              },
            },
          },
        },
        put: {
          requestBody: jsonBody({
            status: { type: 'string', enum: ['a', 'b'], default: 'b' },
          }),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', enum: ['a'], default: 'b' },
                  },
                },
              },
              'application/merge-patch+json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', enum: ['a', 'b'], default: 'b' },
                  },
                },
              },
            },
          },
        },
        put: {
          requestBody: jsonBody({
            status: { type: 'string', enum: ['a', 'b'], default: 'b' },
          }),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'retained-request-default-excluded-by-enum',
        path: '/orders',
        method: 'post',
        mediaType: 'application/json',
        propertyPath: ['status'],
        beforeLocation:
          '/paths/~1orders/post/requestBody/content/Application~1JSON/schema/properties/status',
        afterLocation:
          '/paths/~1orders/post/requestBody/content/application~1json/schema/properties/status',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores absent enums on either side, removed operations and removed properties', () => {
    const before = doc({
      '/gone': {
        post: {
          requestBody: jsonBody({
            status: { type: 'string', enum: ['a', 'b'], default: 'b' },
          }),
        },
      },
      '/orders': {
        post: {
          requestBody: jsonBody({
            noOldEnum: { type: 'string', default: 'b' },
            noNewEnum: { type: 'string', enum: ['a', 'b'], default: 'b' },
            droppedProp: { type: 'string', enum: ['a', 'b'], default: 'b' },
          }),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({
            noOldEnum: { type: 'string', enum: ['a'], default: 'b' },
            noNewEnum: { type: 'string', default: 'b' },
          }),
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_DEFAULT_ENUM_FIT_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('returns inconclusive for unresolved references, composition, duplicate enums and malformed media types', () => {
    const valid = doc({
      '/a': {
        post: {
          requestBody: jsonBody({
            status: { type: 'string', enum: ['a', 'b'], default: 'a' },
          }),
        },
      },
    });

    for (const candidate of [
      // $ref at requestBody, media schema, and property schema
      doc({ '/a': { post: { requestBody: { $ref: '#/components/requestBodies/Order' } } } }),
      doc({
        '/a': {
          post: {
            requestBody: {
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } },
            },
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ status: { $ref: '#/components/schemas/Status' } }),
          },
        },
      }),
      // Composition keywords
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ status: { oneOf: [{ enum: ['a'] }] } }),
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ status: { anyOf: [{ enum: ['a'] }] } }),
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ status: { allOf: [{ enum: ['a'] }] } }),
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ status: { not: { enum: ['b'] } } }),
          },
        },
      }),
      // Duplicate enum values and empty enums
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ status: { enum: [0, 0], default: 0 } }),
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ status: { enum: [], default: 'a' } }),
          },
        },
      }),
      // Duplicate media type spellings differing only by case
      doc({
        '/a': {
          post: {
            requestBody: {
              content: {
                'application/json': { schema: { type: 'object', properties: {} } },
                'APPLICATION/JSON': { schema: { type: 'object', properties: {} } },
              },
            },
          },
        },
      }),
      // Wildcard media type and non-3.x OpenAPI version
      doc({ '/a': { post: { requestBody: { content: { 'application/*': {} } } } } }),
      doc(
        {
          '/a': {
            post: {
              requestBody: jsonBody({ status: { type: 'string', enum: ['a'], default: 'a' } }),
            },
          },
        },
        '2.0',
      ),
    ]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('produces deterministic output across key reordering and does not mutate inputs', () => {
    const beforeA = doc({
      '/z': {
        put: { requestBody: jsonBody({ s: { enum: ['x', 'y'], default: 'y' } }) },
        post: {
          requestBody: jsonBody({
            b: { enum: ['1', '2'], default: '2' },
            a: { enum: ['m', 'n'], default: 'n' },
          }),
        },
      },
      '/a': {
        post: { requestBody: jsonBody({ s: { enum: ['p', 'q'], default: 'q' } }) },
      },
    });
    const beforeB = doc({
      '/a': {
        post: { requestBody: jsonBody({ s: { enum: ['q', 'p'], default: 'q' } }) },
      },
      '/z': {
        post: {
          requestBody: jsonBody({
            a: { enum: ['n', 'm'], default: 'n' },
            b: { enum: ['2', '1'], default: '2' },
          }),
        },
        put: { requestBody: jsonBody({ s: { enum: ['y', 'x'], default: 'y' } }) },
      },
    });
    const after = doc({
      '/a': {
        post: { requestBody: jsonBody({ s: { enum: ['p'], default: 'q' } }) },
      },
      '/z': {
        post: {
          requestBody: jsonBody({
            a: { enum: ['m'], default: 'n' },
            b: { enum: ['1'], default: '2' },
          }),
        },
        put: { requestBody: jsonBody({ s: { enum: ['x'], default: 'y' } }) },
      },
    });

    const snapshot = structuredClone(beforeA);
    const resultA = compare(beforeA, after);
    const resultB = compare(beforeB, after);
    expect(resultA).toEqual(resultB);
    expect(beforeA).toEqual(snapshot);
    expect(
      resultA.diagnostics.map((d) =>
        'path' in d ? `${d.path} ${d.method} ${d.propertyPath.join('.')}` : d.code,
      ),
    ).toEqual(['/a post s', '/z put s', '/z post a', '/z post b']);
  });

  it('bounds input graphs and supports OpenAPI 3.1 type arrays with null', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    const tooLong = 'x'.repeat(513);
    expect(() =>
      compare(
        doc({
          '/a': {
            post: {
              requestBody: jsonBody({
                status: { type: 'string', enum: [tooLong], default: tooLong },
              }),
            },
          },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');

    const before = doc(
      {
        '/a': {
          post: {
            requestBody: jsonBody({
              status: { type: ['string', 'null'], enum: ['ok', null], default: null },
            }),
          },
        },
      },
      '3.1.0',
    );
    const after = doc(
      {
        '/a': {
          post: {
            requestBody: jsonBody({
              status: { type: ['string', 'null'], enum: ['ok'], default: null },
            }),
          },
        },
      },
      '3.1.0',
    );
    expect(compare(before, after).diagnostics).toMatchObject([
      {
        code: 'retained-request-default-excluded-by-enum',
        path: '/a',
        method: 'post',
        mediaType: 'application/json',
        propertyPath: ['status'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });
});
