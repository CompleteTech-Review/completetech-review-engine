import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_NULLABILITY_VERSION,
  compareOpenApiRequestNullability,
} from '../src/openapi-request-nullability.js';

const property = (type = 'string', nullable = false) => ({ type, nullable });
const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
});
const operation = (requestSchema: unknown) => ({
  requestBody: { content: { 'application/json': { schema: requestSchema } } },
});
const doc = (paths: unknown, version = '3.0.3') => ({ openapi: version, paths });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestNullability(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_REQUEST_NULLABILITY_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request nullability regression', () => {
  it('reports explicit and default false for retained nullable properties in stable order', () => {
    expect(
      compare(
        doc({
          '/z': { post: operation(schema({ maybe: property('string', true), same: property() })) },
          '/a': { put: operation(schema({ wasNullable: property('integer', true) })) },
        }),
        doc({
          '/z': { post: operation(schema({ maybe: property(), same: property() })) },
          '/a': { put: operation(schema({ wasNullable: property('integer') })) },
        }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_REQUEST_NULLABILITY_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'request-property-no-longer-nullable',
          path: '/a',
          method: 'put',
          mediaType: 'application/json',
          property: 'wasNullable',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'request-property-no-longer-nullable',
          path: '/z',
          method: 'post',
          mediaType: 'application/json',
          property: 'maybe',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('handles required and optional fields, but ignores omission and additions', () => {
    const before = doc({
      '/x': {
        post: operation(
          schema({ required: property('string', true), optional: property('string', true) }, [
            'required',
          ]),
        ),
      },
    });
    const after = doc({
      '/x': {
        post: operation(
          schema({ required: property(), optional: property(), added: property('string', true) }, [
            'required',
          ]),
        ),
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { property: 'optional' },
      { property: 'required' },
    ]);
    expect(
      compare(
        doc({ '/x': { post: operation(schema({ removed: property('string', true) })) } }),
        doc({ '/x': { post: operation(schema({})) } }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('pairs by exact route, method, media type and property', () => {
    const before = doc({
      '/x': {
        post: {
          requestBody: {
            content: { 'application/json': { schema: schema({ p: property('string', true) }) } },
          },
        },
        put: {
          requestBody: {
            content: { 'application/json': { schema: schema({ p: property('string', true) }) } },
          },
        },
      },
      '/old': { post: operation(schema({ p: property('string', true) })) },
    });
    const after = doc({
      '/x': {
        post: {
          requestBody: {
            content: {
              'application/json': { schema: schema({ p: property() }) },
              'text/plain': { schema: schema({ p: property() }) },
            },
          },
        },
        put: { requestBody: { content: { 'text/plain': { schema: schema({ p: property() }) } } } },
        get: operation(schema({ p: property() })),
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { path: '/x', method: 'post', mediaType: 'application/json', property: 'p' },
    ]);
  });

  it('ignores nullability relaxations and unchanged false values', () => {
    expect(
      compare(
        doc({ '/x': { post: operation(schema({ a: property(), b: property('number', true) })) } }),
        doc({
          '/x': {
            post: operation(schema({ a: property('string', true), b: property('number', true) })),
          },
        }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('returns inconclusive for references, implicit types, composed schemas and mixed versions', () => {
    const valid = doc({ '/x': { post: operation(schema({ p: property('string', true) })) } });
    for (const candidate of [
      doc({ '/x': { post: operation(schema({ p: { $ref: '#/components/schemas/P' } })) } }),
      doc({ '/x': { post: operation(schema({ p: { nullable: true } })) } }),
      doc({ '/x': { post: operation({ allOf: [schema({ p: property('string', true) })] }) } }),
      doc({ '/x': { post: operation(schema({ p: { type: ['string'], nullable: true } })) } }),
      doc({ '/x': { post: operation(schema({ p: { type: ['string', 'null'] } })) } }, '3.1.0'),
    ]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
    const nullPrototypeType = Object.create(null) as Record<string, never>;
    expect(
      compare(
        doc({ '/x': { post: operation(schema({ p: property('string', true) })) } }),
        doc({ '/x': { post: operation(schema({ p: { type: nullPrototypeType } })) } }),
      ),
    ).toEqual(inconclusive);
  });

  it('returns inconclusive for ambiguous media type aliases', () => {
    const ambiguous = doc({
      '/x': {
        post: {
          requestBody: {
            content: {
              'application/json': { schema: schema({ p: property('string', true) }) },
              'APPLICATION/JSON': { schema: schema({ p: property() }) },
            },
          },
        },
      },
    });
    expect(compare(ambiguous, ambiguous)).toEqual(inconclusive);
  });

  it('does not inspect response schemas and bounds deep input', () => {
    const response = doc({
      '/x': {
        post: {
          responses: {
            '200': {
              content: { 'application/json': { schema: { type: 'string', nullable: true } } },
            },
          },
          requestBody: operation(schema({ p: property('string', true) })).requestBody,
        },
      },
    });
    const after = doc({
      '/x': {
        post: { responses: {}, requestBody: operation(schema({ p: property() })).requestBody },
      },
    });
    expect(compare(response, after).diagnostics).toMatchObject([{ property: 'p' }]);
    let nested: unknown = null;
    for (let i = 0; i < 13; i++) nested = [nested];
    expect(() => compare(nested, doc({}))).toThrow('invalid or oversized input');
  });
});
