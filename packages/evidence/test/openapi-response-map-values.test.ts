import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_MAP_VALUES_VERSION,
  compareOpenApiResponseMapValues,
} from '../src/openapi-response-map-values.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });
const mapResponse = (
  additionalProperties: unknown,
  mediaType = 'application/json',
  extraSchema: Record<string, unknown> = {},
) => ({
  description: 'Response',
  content: {
    [mediaType]: {
      schema: { type: 'object', additionalProperties, ...extraSchema },
    },
  },
});
const operation = (responses: Record<string, unknown>) => ({ responses });
const compare = (before: unknown, after: unknown) => compareOpenApiResponseMapValues(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_MAP_VALUES_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response map value types', () => {
  it('reports integer to number widening and allows number to integer narrowing', () => {
    const intDoc = doc({
      '/metrics': { get: operation({ '200': mapResponse({ type: 'integer' }) }) },
    });
    const numDoc = doc({
      '/metrics': { get: operation({ '200': mapResponse({ type: 'number' }) }) },
    });

    expect(compare(intDoc, numDoc)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_MAP_VALUES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'incompatible-response-map-value-type',
          path: '/metrics',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          location: 'additionalProperties',
          beforeType: 'integer',
          afterType: 'number',
          evidenceLevel: 'static_tool',
        },
      ],
    });

    expect(compare(numDoc, intDoc)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_MAP_VALUES_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports incompatible primitive replacements across distinct types', () => {
    const before = doc({
      '/labels': {
        get: operation({
          '200': mapResponse({ type: 'string' }),
          '201': mapResponse({ type: 'boolean' }),
        }),
      },
    });
    const after = doc({
      '/labels': {
        get: operation({
          '200': mapResponse({ type: 'integer' }),
          '201': mapResponse({ type: 'string' }),
        }),
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_MAP_VALUES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'incompatible-response-map-value-type',
          path: '/labels',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          location: 'additionalProperties',
          beforeType: 'string',
          afterType: 'integer',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'incompatible-response-map-value-type',
          path: '/labels',
          method: 'get',
          status: '201',
          mediaType: 'application/json',
          location: 'additionalProperties',
          beforeType: 'boolean',
          afterType: 'string',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('compares two statuses with different schemas independently and preserves each status', () => {
    const before = doc({
      '/items': {
        post: operation({
          '200': mapResponse({ type: 'string' }),
          '400': mapResponse({ type: 'integer' }),
        }),
      },
    });
    const after = doc({
      '/items': {
        post: operation({
          '200': mapResponse({ type: 'string' }),
          '400': mapResponse({ type: 'string' }),
        }),
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_MAP_VALUES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'incompatible-response-map-value-type',
          path: '/items',
          method: 'post',
          status: '400',
          mediaType: 'application/json',
          location: 'additionalProperties',
          beforeType: 'integer',
          afterType: 'string',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('treats equivalent maps as complete with no diagnostics regardless of key order or media casing', () => {
    const before = doc({
      '/b': {
        put: operation({
          '201': mapResponse({ type: 'boolean' }, 'APPLICATION/JSON'),
          '200': mapResponse({ type: 'string' }, 'application/problem+json'),
        }),
      },
      '/a': {
        get: operation({
          '200': mapResponse({ type: 'number' }),
        }),
      },
    });
    const after = doc({
      '/a': {
        get: operation({
          '200': mapResponse({ type: 'number' }),
        }),
      },
      '/b': {
        put: operation({
          '200': mapResponse({ type: 'string' }, 'application/problem+json'),
          '201': mapResponse({ type: 'boolean' }, 'application/json'),
        }),
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_MAP_VALUES_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('ignores added or removed operations, statuses and JSON media types', () => {
    const before = doc({
      '/only-before': { get: operation({ '200': mapResponse({ type: 'string' }) }) },
      '/shared': {
        get: operation({
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: { type: 'object', additionalProperties: { type: 'string' } },
              },
              'application/merge-patch+json': {
                schema: { type: 'object', additionalProperties: { type: 'integer' } },
              },
            },
          },
          '404': mapResponse({ type: 'boolean' }),
        }),
      },
    });
    const after = doc({
      '/only-after': { get: operation({ '200': mapResponse({ type: 'integer' }) }) },
      '/shared': {
        get: operation({
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: { type: 'object', additionalProperties: { type: 'string' } },
              },
              'application/problem+json': {
                schema: { type: 'object', additionalProperties: { type: 'boolean' } },
              },
            },
          },
          '201': mapResponse({ type: 'number' }),
        }),
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_MAP_VALUES_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('is inconclusive for schema references on the response or map value schema', () => {
    const valid = doc({
      '/x': { get: operation({ '200': mapResponse({ type: 'string' }) }) },
    });
    const refResponse = doc({
      '/x': {
        get: operation({
          '200': {
            description: 'OK',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Map' } } },
          },
        }),
      },
    });
    const refValue = doc({
      '/x': {
        get: operation({
          '200': mapResponse({ $ref: '#/components/schemas/Value' }),
        }),
      },
    });

    expect(compare(valid, refResponse)).toEqual(inconclusive);
    expect(compare(refResponse, valid)).toEqual(inconclusive);
    expect(compare(valid, refValue)).toEqual(inconclusive);
    expect(compare(refValue, valid)).toEqual(inconclusive);
  });

  it('is inconclusive for unconstrained boolean additionalProperties and missing additionalProperties', () => {
    const valid = doc({
      '/x': { get: operation({ '200': mapResponse({ type: 'string' }) }) },
    });
    const boolTrue = doc({
      '/x': { get: operation({ '200': mapResponse(true) }) },
    });
    const boolFalse = doc({
      '/x': { get: operation({ '200': mapResponse(false) }) },
    });
    const omitted = doc({
      '/x': {
        get: operation({
          '200': {
            description: 'OK',
            content: { 'application/json': { schema: { type: 'object' } } },
          },
        }),
      },
    });

    for (const candidate of [boolTrue, boolFalse, omitted]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
      expect(compare(candidate, candidate)).toEqual(inconclusive);
    }
  });

  it('is inconclusive for mixed map shapes with named properties or competing patterns', () => {
    const valid = doc({
      '/x': { get: operation({ '200': mapResponse({ type: 'string' }) }) },
    });
    const withNamedProps = doc({
      '/x': {
        get: operation({
          '200': mapResponse({ type: 'string' }, 'application/json', {
            properties: { id: { type: 'string' } },
          }),
        }),
      },
    });
    const withPatternProps = doc({
      '/x': {
        get: operation({
          '200': mapResponse({ type: 'string' }, 'application/json', {
            patternProperties: { '^x-': { type: 'number' } },
          }),
        }),
      },
    });
    const withRequired = doc({
      '/x': {
        get: operation({
          '200': mapResponse({ type: 'string' }, 'application/json', {
            required: ['id'],
          }),
        }),
      },
    });

    for (const candidate of [withNamedProps, withPatternProps, withRequired]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('is inconclusive for duplicate media keys differing by case, composition, and non-primitive values', () => {
    const valid = doc({
      '/x': { get: operation({ '200': mapResponse({ type: 'string' }) }) },
    });
    const duplicateMedia = doc({
      '/x': {
        get: operation({
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: { type: 'object', additionalProperties: { type: 'string' } },
              },
              'APPLICATION/JSON': {
                schema: { type: 'object', additionalProperties: { type: 'string' } },
              },
            },
          },
        }),
      },
    });
    const composedValue = doc({
      '/x': {
        get: operation({
          '200': mapResponse({ oneOf: [{ type: 'string' }, { type: 'integer' }] }),
        }),
      },
    });
    const arrayValue = doc({
      '/x': {
        get: operation({
          '200': mapResponse({ type: 'array' }),
        }),
      },
    });
    const unionTypeValue = doc(
      {
        '/x': {
          get: operation({
            '200': mapResponse({ type: ['string', 'null'] }),
          }),
        },
      },
      '3.1.0',
    );

    for (const candidate of [duplicateMedia, composedValue, arrayValue, unionTypeValue]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('throws on invalid, cyclic or oversized input', () => {
    const valid = doc({
      '/x': { get: operation({ '200': mapResponse({ type: 'string' }) }) },
    });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;

    expect(() => compare(cyclic, valid)).toThrow('invalid or oversized input');
    expect(() => compare(valid, Number.NaN)).toThrow('invalid or oversized input');
    expect(() => compare(valid, { openapi: '3.0.3', paths: { '/x': undefined } })).toThrow(
      'invalid or oversized input',
    );
  });

  it('emits diagnostics in deterministic order across reordered documents', () => {
    const before1 = doc({
      '/z': {
        post: operation({
          '400': mapResponse({ type: 'boolean' }),
          '200': mapResponse({ type: 'integer' }),
        }),
      },
      '/a': { get: operation({ '200': mapResponse({ type: 'string' }) }) },
    });
    const before2 = doc({
      '/a': { get: operation({ '200': mapResponse({ type: 'string' }) }) },
      '/z': {
        post: operation({
          '200': mapResponse({ type: 'integer' }),
          '400': mapResponse({ type: 'boolean' }),
        }),
      },
    });
    const after = doc({
      '/z': {
        post: operation({
          '200': mapResponse({ type: 'number' }),
          '400': mapResponse({ type: 'string' }),
        }),
      },
      '/a': { get: operation({ '200': mapResponse({ type: 'boolean' }) }) },
    });

    const first = compare(before1, after);
    const second = compare(before2, after);
    expect(first).toEqual(second);
    expect(
      first.diagnostics.map((d) => ('path' in d ? `${d.path}:${d.method}:${d.status}` : '')),
    ).toEqual(['/a:get:200', '/z:post:200', '/z:post:400']);
  });
});
