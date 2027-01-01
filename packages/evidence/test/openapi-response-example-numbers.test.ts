import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_EXAMPLE_NUMBERS_VERSION,
  compareOpenApiResponseExampleNumbers,
} from '../src/openapi-response-example-numbers.js';

const doc = (paths: unknown, openapi = '3.1.0') => ({ openapi, paths });
const make = (properties: Record<string, unknown>, value: Record<string, unknown>) =>
  doc({
    '/orders': {
      get: {
        responses: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: { type: 'object', properties },
                examples: { sample: { value } },
              },
            },
          },
        },
      },
    },
  });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseExampleNumbers(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_EXAMPLE_NUMBERS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response example numeric bounds', () => {
  it('reports inclusive and exclusive violations, including equality, negative and zero bounds', () => {
    const before = make(
      {
        low: { type: 'number', minimum: -5 },
        high: { type: 'integer', maximum: 10 },
        zero: { type: 'number', exclusiveMinimum: -1 },
      },
      { low: 0, high: 0, zero: 0 },
    );
    const after = make(
      {
        low: { type: 'number', minimum: 0 },
        high: { type: 'integer', exclusiveMaximum: 0 },
        zero: { type: 'number', exclusiveMinimum: 0 },
      },
      { low: 0, high: 0, zero: 0 },
    );
    expect(compare(before, after).diagnostics).toEqual([
      expect.objectContaining({
        code: 'invalid-response-example-number',
        property: 'high',
        keyword: 'exclusiveMaximum',
        location:
          '/paths/~1orders/get/responses/200/content/application~1json/schema/properties/high/exclusiveMaximum',
      }),
      expect.objectContaining({
        code: 'invalid-response-example-number',
        property: 'zero',
        keyword: 'exclusiveMinimum',
      }),
    ]);
  });

  it('allows equality at inclusive bounds and reports a strict inequality violation', () => {
    const before = make({ n: { type: 'number', minimum: -4, maximum: 4 } }, { n: -4 });
    const after = make(
      { n: { type: 'number', minimum: -4, maximum: 4, exclusiveMinimum: -3 } },
      { n: -4 },
    );
    expect(compare(before, after).diagnostics).toEqual([
      expect.objectContaining({ property: 'n', keyword: 'exclusiveMinimum' }),
    ]);
  });

  it('reports only unchanged values that were valid before', () => {
    const before = make(
      {
        kept: { type: 'number', minimum: -20 },
        oldBad: { type: 'number', minimum: 5 },
        edited: { type: 'number', minimum: -20 },
      },
      { kept: 0, oldBad: 0, edited: 0 },
    );
    const after = make(
      {
        kept: { type: 'number', minimum: 1 },
        oldBad: { type: 'number', minimum: 10 },
        edited: { type: 'number', minimum: 1 },
      },
      { kept: 0, oldBad: 0, edited: 1 },
    );
    expect(compare(before, after).diagnostics).toEqual([
      expect.objectContaining({ property: 'kept', keyword: 'minimum' }),
    ]);
  });

  it('checks simultaneous bounds and identifies each violated keyword', () => {
    const before = make({ n: { type: 'number', minimum: -10, maximum: 10 } }, { n: 0 });
    const after = make({ n: { type: 'number', minimum: 1, maximum: -1 } }, { n: 0 });
    // Contradictory constraints are ambiguous and suppress all findings.
    expect(compare(before, after)).toEqual(inconclusive);
    const two = make({ n: { type: 'number', minimum: 1, exclusiveMinimum: 2 } }, { n: 0 });
    expect(compare(before, two).diagnostics).toEqual([
      expect.objectContaining({ keyword: 'minimum' }),
      expect.objectContaining({ keyword: 'exclusiveMinimum' }),
    ]);
  });

  it('does not report when the example value changed or was absent before', () => {
    const before = make(
      { n: { type: 'number', minimum: -10 }, added: { type: 'number', minimum: -10 } },
      { n: 0 },
    );
    const after = make(
      { n: { type: 'number', minimum: 1 }, added: { type: 'number', minimum: 1 } },
      { n: 2, added: 0 },
    );
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('matches response statuses independently', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { n: { type: 'number', minimum: -1 } } },
                  examples: { sample: { value: { n: 0 } } },
                },
              },
            },
            '201': {
              description: 'Created',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { n: { type: 'number', minimum: -1 } } },
                  examples: { sample: { value: { n: 0 } } },
                },
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { n: { type: 'number', minimum: 1 } } },
                  examples: { sample: { value: { n: 0 } } },
                },
              },
            },
            '201': {
              description: 'Created',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { n: { type: 'number', minimum: -1 } } },
                  examples: { sample: { value: { n: 0 } } },
                },
              },
            },
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      expect.objectContaining({ status: '200', property: 'n' }),
    ]);
  });

  it('returns inconclusive for unsupported dialects, references and ambiguous bounds', () => {
    const before = make({ n: { type: 'number', minimum: -1 } }, { n: 0 });
    expect(compare({ ...before, openapi: '3.0.3' }, before)).toEqual(inconclusive);
    expect(compare(before, make({ n: { $ref: '#/components/schemas/N' } }, { n: 0 }))).toEqual(
      inconclusive,
    );
    expect(
      compare(before, make({ n: { type: 'number', minimum: 2, maximum: 1 } }, { n: 0 })),
    ).toEqual(inconclusive);
  });

  it('labels findings static_tool and omits sample values', () => {
    const before = make({ n: { type: 'number', minimum: -1 } }, { n: 0 });
    const after = make({ n: { type: 'number', minimum: 5 } }, { n: 0 });
    const result = compare(before, after);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ evidenceLevel: 'static_tool', keyword: 'minimum' }),
    ]);
    expect(JSON.stringify(result)).not.toContain('"n":0');
  });
});
