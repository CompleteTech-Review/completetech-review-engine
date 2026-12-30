import { describe, expect, it } from 'vitest';
import { compareOpenApiRequestNumberLimits } from '../src/openapi-request-number-limits.js';

const operation = (properties: Record<string, unknown>) => ({
  requestBody: {
    content: { 'application/json': { schema: { type: 'object', properties } } },
  },
});
const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestNumberLimits(before, after);

describe('offline OpenAPI request numeric limits', () => {
  it('reports newly introduced and tightened inclusive and exclusive bounds', () => {
    const before = doc({
      '/values': {
        post: operation({
          count: { type: 'integer', minimum: -10, maximum: 10 },
          ratio: { type: 'number', minimum: 0 },
          same: { type: 'number', minimum: 5 },
        }),
      },
    });
    const after = doc({
      '/values': {
        post: operation({
          count: { type: 'integer', minimum: -2, maximum: 4 },
          ratio: { type: 'number', exclusiveMinimum: 0, maximum: 2 },
          same: { type: 'number', exclusiveMinimum: 5 },
        }),
      },
    });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        { code: 'tightened-request-number-limit', property: 'count', limit: 'minimum', value: -2 },
        { code: 'tightened-request-number-limit', property: 'count', limit: 'maximum', value: 4 },
        {
          code: 'tightened-request-number-limit',
          property: 'ratio',
          limit: 'minimum',
          value: 0,
          exclusive: true,
        },
        { code: 'new-request-number-limit', property: 'ratio', limit: 'maximum', value: 2 },
        {
          code: 'tightened-request-number-limit',
          property: 'same',
          limit: 'minimum',
          value: 5,
          exclusive: true,
        },
      ],
    });
  });

  it('ignores widened, unchanged, reordered and newly added properties and separates methods', () => {
    const before = doc({
      '/x': {
        post: operation({ n: { type: 'number', minimum: 1, maximum: 8 } }),
        get: operation({ n: { type: 'number', minimum: -5, maximum: 5 } }),
      },
    });
    const after = doc({
      '/x': {
        get: operation({ n: { maximum: 10, type: 'number', minimum: -10 } }),
        post: operation({
          n: { maximum: 9, minimum: 0, type: 'number' },
          added: { type: 'number', minimum: 4 },
        }),
      },
    });
    expect(compare(before, after)).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('compares only matching numeric types', () => {
    const before = doc({ '/x': { post: operation({ n: { type: 'integer', minimum: 1 } }) } });
    const after = doc({ '/x': { post: operation({ n: { type: 'number', minimum: 2 } }) } });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('treats both forms of a bound as inconclusive on either side', () => {
    const valid = doc({ '/x': { post: operation({ n: { type: 'number' } }) } });
    for (const property of [
      { type: 'number', minimum: 5, exclusiveMinimum: 5 },
      { type: 'integer', minimum: 2, exclusiveMinimum: 5 },
      { type: 'number', maximum: 5, exclusiveMaximum: 5 },
      { type: 'integer', maximum: 8, exclusiveMaximum: 5 },
    ]) {
      const unsupported = doc({ '/x': { post: operation({ n: property }) } });
      for (const [before, after] of [
        [valid, unsupported],
        [unsupported, valid],
      ]) {
        expect(compare(before, after)).toMatchObject({
          status: 'inconclusive',
          diagnostics: [{ code: 'inconclusive' }],
        });
      }
    }
  });

  it('is inconclusive for references, compositions, contradictory ranges and malformed documents', () => {
    const base = doc({ '/x': { post: operation({ n: { type: 'number', minimum: 1 } }) } });
    const unsupported = [
      { $ref: '#/components/schemas/N' },
      { type: 'number', allOf: [{ minimum: 2 }] },
      { type: 'number', minimum: 3, maximum: 2 },
      { type: 'number', exclusiveMinimum: true },
    ];
    for (const property of unsupported) {
      expect(compare(base, doc({ '/x': { post: operation({ n: property }) } }))).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
    expect(compare({ openapi: '3.0.3', paths: {} }, base)).toMatchObject({
      status: 'inconclusive',
    });
    const malformed = doc({
      '/x': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { n: { type: 'number', minimum: 2 } },
                  required: [3],
                },
              },
            },
          },
        },
      },
    });
    expect(compare(base, malformed)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
