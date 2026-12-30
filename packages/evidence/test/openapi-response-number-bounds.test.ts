import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_NUMBER_BOUNDS_VERSION,
  compareOpenApiResponseNumberBounds,
} from '../src/openapi-response-number-bounds.js';

const doc = (properties: Record<string, unknown>, status = '200', openapi = '3.1.0') => ({
  openapi,
  paths: {
    '/items': {
      get: {
        responses: {
          [status]: {
            description: 'OK',
            content: { 'application/json': { schema: { type: 'object', properties } } },
          },
        },
      },
    },
  },
});
const schema = (type: 'number' | 'integer', bounds: Record<string, unknown> = {}) => ({
  type,
  ...bounds,
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseNumberBounds(before, after);
const complete = { validatorVersion: OPENAPI_RESPONSE_NUMBER_BOUNDS_VERSION, status: 'complete' };
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_NUMBER_BOUNDS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response number bounds', () => {
  it('reports relaxed and removed lower and upper bounds with static evidence', () => {
    const result = compare(
      doc({ lower: schema('number', { minimum: 0 }), upper: schema('integer', { maximum: 10 }) }),
      doc({ lower: schema('number', { minimum: -2 }), upper: schema('integer') }),
    );
    expect(result).toEqual({
      ...complete,
      diagnostics: [
        {
          code: 'relaxed-response-number-bound',
          path: '/items',
          method: 'get',
          status: '200',
          property: 'lower',
          bound: 'minimum',
          before: { value: 0, exclusive: false },
          after: { value: -2, exclusive: false },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-response-number-bound',
          path: '/items',
          method: 'get',
          status: '200',
          property: 'upper',
          bound: 'maximum',
          before: { value: 10, exclusive: false },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('handles zero, negative values and equal endpoints changing exclusivity', () => {
    const result = compare(
      doc({
        low: schema('number', { exclusiveMinimum: 0 }),
        high: schema('number', { exclusiveMaximum: -1 }),
      }),
      doc({ low: schema('number', { minimum: 0 }), high: schema('number', { maximum: -1 }) }),
    );
    expect(result.diagnostics).toMatchObject([
      {
        property: 'high',
        bound: 'maximum',
        before: { value: -1, exclusive: true },
        after: { value: -1, exclusive: false },
      },
      {
        property: 'low',
        bound: 'minimum',
        before: { value: 0, exclusive: true },
        after: { value: 0, exclusive: false },
      },
    ]);
  });

  it('does not report tightened or unchanged ranges', () => {
    expect(
      compare(
        doc({ x: schema('number', { minimum: -1, maximum: 10 }) }),
        doc({ x: schema('number', { minimum: 0, maximum: 9 }) }),
      ),
    ).toEqual({ ...complete, diagnostics: [] });
  });

  it('pairs retained operations, success statuses and JSON media types only', () => {
    const before = {
      ...doc({ x: schema('number', { minimum: 0 }) }),
      paths: {
        '/items': {
          get: {
            responses: {
              '200': {
                content: {
                  'application/json': {
                    schema: { type: 'object', properties: { x: schema('number', { minimum: 0 }) } },
                  },
                },
              },
              '400': {
                content: {
                  'application/json': {
                    schema: { type: 'object', properties: { x: schema('number', { minimum: 0 }) } },
                  },
                },
              },
            },
          },
        },
      },
    };
    const after = {
      ...doc({ x: schema('number', { minimum: -1 }) }),
      paths: {
        '/items': {
          get: {
            responses: {
              '201': {
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: { x: schema('number', { minimum: -1 }) },
                    },
                  },
                },
              },
              '400': {
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: { x: schema('number', { minimum: -1 }) },
                    },
                  },
                },
              },
              '200': { content: { 'text/plain': { schema: {} } } },
            },
          },
        },
      },
    };
    expect(compare(before, after)).toEqual({ ...complete, diagnostics: [] });
  });

  it('returns inconclusive for missing types, contradictory bounds, and references', () => {
    for (const candidate of [
      doc({ x: { minimum: 0 } }),
      doc({ x: schema('number', { minimum: 5, maximum: 4 }) }),
      doc({ x: schema('number', { exclusiveMinimum: 4, maximum: 4 }) }),
      doc({ x: { $ref: '#/components/schemas/Number' } }),
    ]) {
      expect(compare(doc({ x: schema('number', { minimum: 0 }) }), candidate)).toEqual(
        inconclusive,
      );
      expect(compare(candidate, doc({ x: schema('number', { minimum: 0 }) }))).toEqual(
        inconclusive,
      );
    }
  });

  it('marks unsupported exclusivity semantics and malformed bounds inconclusive', () => {
    expect(
      compare(
        doc({ x: schema('number', { minimum: 0 }) }, '200', '3.0.3'),
        doc({ x: schema('number', { exclusiveMinimum: true, minimum: 0 }) }, '200', '3.0.3'),
      ),
    ).toEqual(inconclusive);
    expect(
      compare(
        doc({ x: schema('number', { minimum: 0 }) }),
        doc({ x: schema('number', { minimum: '0' }) }),
      ),
    ).toEqual(inconclusive);
  });

  it('marks non-numeric composition and conditional schemas inconclusive in both directions', () => {
    const negatedTen = doc({ x: { not: { type: 'number', maximum: 10 } } });
    const negatedFive = doc({ x: { not: { type: 'number', maximum: 5 } } });
    expect(compare(negatedTen, negatedFive)).toEqual(inconclusive);
    expect(compare(negatedFive, negatedTen)).toEqual(inconclusive);
    for (const keyword of [
      'allOf',
      'anyOf',
      'oneOf',
      'not',
      'if',
      'then',
      'else',
      'dependentSchemas',
    ]) {
      for (const type of [undefined, 'string']) {
        const composed = doc({ x: { ...(type ? { type } : {}), [keyword]: {} } });
        const plain = doc({ x: { type: 'string' } });
        expect(compare(composed, plain)).toEqual(inconclusive);
        expect(compare(plain, composed)).toEqual(inconclusive);
      }
    }
  });
});
