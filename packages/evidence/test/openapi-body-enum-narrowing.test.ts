import { describe, expect, it } from 'vitest';
import {
  OPENAPI_BODY_ENUM_NARROWING_VERSION,
  compareOpenApiBodyEnumNarrowing,
} from '../src/openapi-body-enum-narrowing.js';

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
const strEnum = (...values: string[]) => ({ type: 'string', enum: values });
const compare = (before: unknown, after: unknown) => compareOpenApiBodyEnumNarrowing(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_BODY_ENUM_NARROWING_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request body enum narrowing', () => {
  it('reports narrowed inline string enums with sorted removed values', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({ status: strEnum('pending', 'open', 'closed', 'archived') }),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({ status: strEnum('open', 'closed') }),
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_BODY_ENUM_NARROWING_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'narrowed-request-body-enum',
          path: '/orders',
          method: 'post',
          property: 'status',
          removedValues: ['archived', 'pending'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores widening, unchanged sets and pure reordering', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({
            widened: strEnum('a', 'b'),
            reordered: strEnum('z', 'a', 'm'),
            same: strEnum('ok'),
          }),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonBody({
            widened: strEnum('a', 'b', 'c'),
            reordered: strEnum('m', 'z', 'a'),
            same: strEnum('ok'),
          }),
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_BODY_ENUM_NARROWING_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports only removed values when an enum both removes and adds values', () => {
    const before = doc({
      '/orders': {
        patch: {
          requestBody: jsonBody({ state: strEnum('submitted', 'draft', 'cancelled') }),
        },
      },
    });
    const after = doc({
      '/orders': {
        patch: {
          requestBody: jsonBody({ state: strEnum('draft', 'queued') }),
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'narrowed-request-body-enum',
        path: '/orders',
        method: 'patch',
        property: 'state',
        removedValues: ['cancelled', 'submitted'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('compares separate methods with the same field independently', () => {
    const before = doc({
      '/orders': {
        post: { requestBody: jsonBody({ status: strEnum('draft', 'active') }) },
        put: { requestBody: jsonBody({ status: strEnum('draft', 'active', 'paused') }) },
      },
    });
    const after = doc({
      '/orders': {
        post: { requestBody: jsonBody({ status: strEnum('draft', 'active') }) },
        put: { requestBody: jsonBody({ status: strEnum('active') }) },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_BODY_ENUM_NARROWING_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'narrowed-request-body-enum',
          path: '/orders',
          method: 'put',
          property: 'status',
          removedValues: ['draft', 'paused'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('matches application/json case-insensitively and rejects duplicate spellings', () => {
    const before = doc({
      '/a': {
        post: {
          requestBody: jsonBody({ kind: strEnum('x', 'y') }, undefined, 'Application/JSON'),
        },
      },
    });
    const after = doc({
      '/a': {
        post: {
          requestBody: jsonBody({ kind: strEnum('x') }),
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'narrowed-request-body-enum',
        path: '/a',
        method: 'post',
        property: 'kind',
        removedValues: ['y'],
        evidenceLevel: 'static_tool',
      },
    ]);
    const duplicate = doc({
      '/a': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: { type: 'object', properties: { kind: strEnum('x') } },
              },
              'APPLICATION/JSON': {
                schema: { type: 'object', properties: { kind: strEnum('x') } },
              },
            },
          },
        },
      },
    });
    expect(compare(duplicate, after)).toEqual(inconclusive);
    expect(compare(after, duplicate)).toEqual(inconclusive);
  });

  it('ignores non-JSON bodies, missing bodies, removed operations and property presence changes', () => {
    const before = doc({
      '/gone': { post: { requestBody: jsonBody({ s: strEnum('a', 'b') }) } },
      '/kept': {
        post: {
          requestBody: jsonBody({
            dropped: strEnum('a', 'b'),
            retained: strEnum('a'),
            plain: { type: 'string' },
            wasEnum: strEnum('a', 'b'),
          }),
        },
        put: {
          requestBody: { content: { 'text/plain': { schema: { type: 'string' } } } },
        },
        patch: {},
      },
    });
    const after = doc({
      '/kept': {
        post: {
          requestBody: jsonBody({
            retained: strEnum('a'),
            added: strEnum('x'),
            plain: { type: 'string' },
            wasEnum: { type: 'string' },
          }),
        },
        put: {
          requestBody: { content: { 'text/plain': { schema: { type: 'string' } } } },
        },
        patch: { requestBody: jsonBody({ s: strEnum('x') }) },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_BODY_ENUM_NARROWING_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('returns inconclusive for references, composition, duplicate values and unsupported syntax', () => {
    const valid = doc({
      '/a': { post: { requestBody: jsonBody({ status: strEnum('a', 'b') }) } },
    });
    for (const candidate of [
      // $ref at requestBody, schema, and property levels
      doc({
        '/a': { post: { requestBody: { $ref: '#/components/requestBodies/Order' } } },
      }),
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
      // Composition at schema and property levels
      doc({
        '/a': {
          post: {
            requestBody: {
              content: { 'application/json': { schema: { oneOf: [] } } },
            },
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ status: strEnum('a') }, { allOf: [] }),
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ status: { anyOf: [{ type: 'string' }] } }),
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ status: { not: strEnum('c') } }),
          },
        },
      }),
      // Duplicate, empty, non-string, missing type and extra-keyword enums
      doc({
        '/a': { post: { requestBody: jsonBody({ status: strEnum('a', 'b', 'a') }) } },
      }),
      doc({
        '/a': { post: { requestBody: jsonBody({ status: strEnum() }) } },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ status: { type: 'string', enum: ['a', 1] } }),
          },
        },
      }),
      doc({
        '/a': { post: { requestBody: jsonBody({ status: { enum: ['a'] } }) } },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ status: { type: 'string', enum: ['a'], nullable: true } }),
          },
        },
      }),
      // Non-object schema, object additionalProperties, missing schema, wildcard media
      doc({
        '/a': {
          post: {
            requestBody: {
              content: { 'application/json': { schema: { type: 'array', items: {} } } },
            },
          },
        },
      }),
      doc({
        '/a': {
          post: {
            requestBody: jsonBody({ status: strEnum('a') }, { additionalProperties: {} }),
          },
        },
      }),
      doc({
        '/a': { post: { requestBody: { content: { 'application/json': {} } } } },
      }),
      doc({
        '/a': { post: { requestBody: { content: { 'application/*': {} } } } },
      }),
      // Malformed required field on requestBody and non-3.x OpenAPI version
      doc({
        '/a': {
          post: { requestBody: { content: {}, required: 'yes' as unknown as boolean } },
        },
      }),
      doc({ '/a': { post: { requestBody: jsonBody({ status: strEnum('a') }) } } }, '2.0'),
    ]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('produces deterministic output across reordered keys and does not mutate inputs', () => {
    const beforeA = doc({
      '/z': {
        post: { requestBody: jsonBody({ b: strEnum('2', '1'), a: strEnum('y', 'x') }) },
        put: { requestBody: jsonBody({ c: strEnum('n', 'm') }) },
      },
      '/a': {
        post: { requestBody: jsonBody({ state: strEnum('closed', 'open') }) },
      },
    });
    const beforeB = doc({
      '/a': {
        post: { requestBody: jsonBody({ state: strEnum('open', 'closed') }) },
      },
      '/z': {
        put: { requestBody: jsonBody({ c: strEnum('m', 'n') }) },
        post: { requestBody: jsonBody({ a: strEnum('x', 'y'), b: strEnum('1', '2') }) },
      },
    });
    const after = doc({
      '/a': { post: { requestBody: jsonBody({ state: strEnum('open') }) } },
      '/z': {
        post: { requestBody: jsonBody({ a: strEnum('x'), b: strEnum('1') }) },
        put: { requestBody: jsonBody({ c: strEnum('m') }) },
      },
    });
    const snapshot = structuredClone(beforeA);
    const resultA = compare(beforeA, after);
    const resultB = compare(beforeB, after);
    expect(resultA).toEqual(resultB);
    expect(beforeA).toEqual(snapshot);
    expect(resultA.diagnostics).toMatchObject([
      { path: '/a', method: 'post', property: 'state', removedValues: ['closed'] },
      { path: '/z', method: 'put', property: 'c', removedValues: ['n'] },
      { path: '/z', method: 'post', property: 'a', removedValues: ['y'] },
      { path: '/z', method: 'post', property: 'b', removedValues: ['2'] },
    ]);
  });

  it('allows required string arrays and boolean additionalProperties and OpenAPI 3.1.x', () => {
    const before = doc(
      {
        '/a': {
          post: {
            requestBody: jsonBody(
              { status: strEnum('a', 'b'), note: { type: 'string' } },
              { required: ['status'], additionalProperties: false },
            ),
          },
        },
      },
      '3.1.0',
    );
    const after = doc(
      {
        '/a': {
          post: {
            requestBody: jsonBody(
              { status: strEnum('a'), note: { type: 'string' } },
              { required: ['status'], additionalProperties: false },
            ),
          },
        },
      },
      '3.1.0',
    );
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_BODY_ENUM_NARROWING_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'narrowed-request-body-enum',
          path: '/a',
          method: 'post',
          property: 'status',
          removedValues: ['b'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('bounds input graphs and does not echo descriptions or examples', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    const tooLong = 'x'.repeat(513);
    expect(() =>
      compare(
        doc({ '/a': { post: { requestBody: jsonBody({ status: strEnum(tooLong) }) } } }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');

    const result = compare(
      doc({
        '/a': {
          post: {
            requestBody: {
              description: 'private desc',
              content: {
                'application/json': {
                  example: 'private sample',
                  schema: { type: 'object', properties: { status: strEnum('a', 'b') } },
                },
              },
            },
          },
        },
      }),
      doc({ '/a': { post: { requestBody: jsonBody({ status: strEnum('a') }) } } }),
    );
    expect(JSON.stringify(result)).not.toContain('private desc');
    expect(JSON.stringify(result)).not.toContain('private sample');
  });
});
