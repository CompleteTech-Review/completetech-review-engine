import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_TYPES_VERSION,
  compareOpenApiResponseTypes,
} from '../src/openapi-response-types.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const response = (properties: Record<string, unknown>, required?: string[]) => ({
  description: 'OK',
  content: {
    'application/json': {
      schema: { type: 'object', properties, ...(required ? { required } : {}) },
    },
  },
});
const operation = (responses: Record<string, unknown>) => ({ responses });
const compare = (before: unknown, after: unknown) => compareOpenApiResponseTypes(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_TYPES_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response primitive types', () => {
  it('reports changed retained property types with exact locations', () => {
    expect(
      compare(
        doc({ '/items': { get: operation({ '200': response({ count: { type: 'integer' } }) }) } }),
        doc({ '/items': { get: operation({ '200': response({ count: { type: 'string' } }) }) } }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_RESPONSE_TYPES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-response-property-type',
          path: '/items',
          method: 'get',
          status: '200',
          property: 'count',
          beforeType: 'integer',
          afterType: 'string',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores unchanged and added properties and requiredness changes', () => {
    const before = doc({
      '/x': {
        get: operation({
          '200': response({ same: { type: 'string' }, gone: { type: 'boolean' } }, ['same']),
        }),
      },
    });
    const after = doc({
      '/x': {
        get: operation({
          '200': response({ same: { type: 'string' }, added: { type: 'number' } }, [
            'same',
            'added',
          ]),
        }),
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_TYPES_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('matches exact response codes and ignores removed statuses and responses', () => {
    const before = doc({
      '/x': {
        get: operation({
          '200': response({ value: { type: 'integer' } }),
          '201': response({ value: { type: 'integer' } }),
          '404': response({ value: { type: 'integer' } }),
        }),
      },
    });
    const after = doc({
      '/x': {
        get: operation({
          '200': response({ value: { type: 'string' } }),
          '202': response({ value: { type: 'string' } }),
        }),
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { status: '200', beforeType: 'integer', afterType: 'string' },
    ]);
  });

  it('is stable when paths, statuses and properties are reordered', () => {
    const before1 = doc({
      '/z': {
        post: operation({ '201': response({ z: { type: 'boolean' }, a: { type: 'number' } }) }),
      },
      '/a': { get: operation({ '200': response({ x: { type: 'string' } }) }) },
    });
    const before2 = doc({
      '/a': { get: operation({ '200': response({ x: { type: 'string' } }) }) },
      '/z': {
        post: operation({ '201': response({ a: { type: 'number' }, z: { type: 'boolean' } }) }),
      },
    });
    const after = doc({
      '/z': {
        post: operation({ '201': response({ z: { type: 'string' }, a: { type: 'integer' } }) }),
      },
      '/a': { get: operation({ '200': response({ x: { type: 'boolean' } }) }) },
    });
    expect(compare(before1, after)).toEqual(compare(before2, after));
    expect(
      compare(before1, after).diagnostics.map((d) => ('property' in d ? d.property : '')),
    ).toEqual(['x', 'a', 'z']);
  });

  it('is inconclusive for references, composition, missing types and unsupported shapes', () => {
    const valid = doc({
      '/x': { get: operation({ '200': response({ value: { type: 'string' } }) }) },
    });
    for (const property of [
      { $ref: '#/components/schemas/X' },
      { allOf: [] },
      { type: 'array' },
      {},
      { type: ['string', 'null'] },
    ]) {
      const candidate = doc({
        '/x': { get: operation({ '200': response({ value: property }) }) },
      });
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
    const missingSchema = doc({
      '/x': {
        get: operation({
          '200': { content: { 'application/json': {} } },
        }),
      },
    });
    expect(compare(valid, missingSchema)).toEqual(inconclusive);
  });

  it('is inconclusive for identical properties with an OpenAPI 3.1 type array', () => {
    const document = {
      openapi: '3.1.0',
      paths: {
        '/x': {
          get: operation({ '200': response({ value: { type: ['integer'] } }) }),
        },
      },
    };
    expect(compare(document, document)).toEqual(inconclusive);
  });
});
