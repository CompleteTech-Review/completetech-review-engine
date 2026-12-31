import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_PROPERTY_NAMES_VERSION,
  compareOpenApiResponsePropertyNames,
} from '../src/openapi-response-property-names.js';

const map = (propertyNames?: unknown, additionalProperties: unknown = { type: 'string' }) => ({
  type: 'object',
  ...(propertyNames === undefined ? {} : { propertyNames }),
  additionalProperties,
});
const doc = (schema: unknown, mediaType = 'application/json', status = '200') => ({
  openapi: '3.1.0',
  paths: {
    '/items': {
      get: {
        responses: {
          [status]: { description: 'OK', content: { [mediaType]: { schema } } },
        },
      },
    },
  },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponsePropertyNames(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_PROPERTY_NAMES_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response property names', () => {
  it('reports newly permitted names and ignores enum reordering', () => {
    const before = doc(map({ enum: ['alpha', 'beta'] }));
    const reordered = doc(map({ enum: ['beta', 'alpha'] }));
    const widened = doc(map({ enum: ['gamma', 'beta', 'alpha', 'delta'] }));
    expect(compare(before, reordered)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_PROPERTY_NAMES_VERSION,
      status: 'complete',
      diagnostics: [],
    });
    expect(compare(before, widened).diagnostics).toEqual([
      {
        code: 'widened-response-property-names',
        path: '/items',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        propertyNames: ['delta', 'gamma'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores tightening and reports removal of a finite restriction', () => {
    const finite = doc(map({ enum: ['a', 'b', 'c'] }));
    expect(compare(finite, doc(map({ enum: ['a'] }))).diagnostics).toEqual([]);
    expect(compare(finite, doc(map())).diagnostics).toEqual([
      {
        code: 'unrestricted-response-property-names',
        path: '/items',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        propertyNames: ['a', 'b', 'c'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('matches only retained operations, successful statuses and media types', () => {
    const before = {
      openapi: '3.1.0',
      paths: {
        '/items': {
          get: {
            responses: {
              '200': { content: { 'application/json': { schema: map({ enum: ['a'] }) } } },
              '201': { content: { 'application/json': { schema: map({ enum: ['b'] }) } } },
              '400': { content: { 'application/json': { schema: map({ enum: ['c'] }) } } },
            },
          },
        },
      },
    };
    const after = {
      openapi: '3.1.0',
      paths: {
        '/items': {
          get: {
            responses: {
              '200': {
                content: {
                  'application/json': { schema: map({ enum: ['a', 'x'] }) },
                  'application/problem+json': { schema: map({ enum: ['a', 'y'] }) },
                },
              },
              '202': { content: { 'application/json': { schema: map({ enum: ['b', 'z'] }) } } },
              '400': { content: { 'application/json': { schema: map({ enum: ['c', 'q'] }) } } },
            },
          },
        },
      },
    };
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'widened-response-property-names',
        path: '/items',
        method: 'get',
        status: '200',
        mediaType: 'application/json',
        propertyNames: ['x'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not report changes to map values', () => {
    const before = doc(map({ enum: ['a'] }, { type: 'string' }));
    const after = doc(map({ enum: ['a'] }, { type: 'integer', minimum: 1 }));
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_PROPERTY_NAMES_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('returns inconclusive for OpenAPI 3.0 and unsupported or conflicting schemas', () => {
    const valid = doc(map({ enum: ['a'] }));
    const candidates = [
      { ...valid, openapi: '3.0.3' },
      doc({ ...map({ enum: ['a'] }), properties: { fixed: { type: 'string' } } }),
      doc({ ...map({ enum: ['a'] }), oneOf: [] }),
      doc({ ...map({ enum: ['a'] }), $ref: '#/components/schemas/Map' }),
      doc(map({ type: 'string', enum: ['a'] })),
      doc(map({ enum: ['a', 1] })),
      doc(map({ enum: [] })),
      doc(map({ enum: ['a', 'a'] })),
      doc(map({ enum: ['a'] }, false)),
      doc(map({ enum: ['a'] }, 'invalid')),
      doc(map({ enum: ['a'] }, { $ref: '#/components/schemas/Value' })),
      doc({ type: 'object', propertyNames: { enum: ['a'] }, additionalProperties: false }),
    ];
    for (const candidate of candidates) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('bounds inputs and emits deterministic diagnostics without mutating documents', () => {
    const before = doc(map({ enum: ['a', 'b'] }));
    const after = doc(map({ enum: ['z', 'c', 'a', 'b'] }));
    const snapshot = structuredClone(before);
    expect(compare(before, after)).toEqual(
      compare(before, doc(map({ enum: ['b', 'a', 'c', 'z'] }))),
    );
    expect(before).toEqual(snapshot);

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, before)).toThrow('invalid or oversized input');
    const longName = 'x'.repeat(513);
    expect(() => compare(before, doc(map({ enum: [longName] })))).toThrow(
      'invalid or oversized input',
    );
    expect(() => compare(before, { ...after, extra: Array(1001).fill(null) })).toThrow(
      'invalid or oversized input',
    );
  });
});
