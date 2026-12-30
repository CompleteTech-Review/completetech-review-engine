import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_ARRAY_LIMITS_VERSION,
  compareOpenApiRequestArrayLimits,
} from '../src/openapi-request-array-limits.js';

const array = (limits: Record<string, unknown> = {}) => ({ type: 'array', ...limits });
const objectSchema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const operation = (schema: unknown) => ({
  requestBody: { content: { 'application/json': { schema } } },
});
const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestArrayLimits(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_REQUEST_ARRAY_LIMITS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request array limits', () => {
  it('reports a newly positive minimum and newly bounded maximum on retained arrays', () => {
    const before = doc({
      '/records': { post: operation(objectSchema({ tags: array(), scores: array() })) },
    });
    const after = doc({
      '/records': {
        post: operation(
          objectSchema({ tags: array({ minItems: 1 }), scores: array({ maxItems: 8 }) }),
        ),
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_ARRAY_LIMITS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'tightened-max-items',
          path: '/records',
          method: 'post',
          property: 'scores',
          afterLimit: 8,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'tightened-min-items',
          path: '/records',
          method: 'post',
          property: 'tags',
          afterLimit: 1,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('preserves zero and distinguishes relaxed, removed, and unchanged constraints', () => {
    const before = doc({
      '/records': {
        post: operation(
          objectSchema({
            zero: array({ maxItems: 5 }),
            min: array({ minItems: 3 }),
            gone: array(),
          }),
        ),
      },
    });
    const after = doc({
      '/records': {
        post: operation(
          objectSchema({
            zero: array({ maxItems: 0 }),
            min: array({ minItems: 0 }),
            same: array({ minItems: 0, maxItems: 0 }),
          }),
        ),
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'tightened-max-items',
        path: '/records',
        method: 'post',
        property: 'zero',
        beforeLimit: 5,
        afterLimit: 0,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('matches each method independently and ignores newly added optional properties', () => {
    const before = doc({
      '/records': {
        get: operation(objectSchema({ rows: array() })),
        post: operation(objectSchema({ rows: array() })),
      },
    });
    const after = doc({
      '/records': {
        get: operation(
          objectSchema({ rows: array({ maxItems: 4 }), added: array({ minItems: 1 }) }),
        ),
        post: operation(objectSchema({ rows: array({ minItems: 2 }) })),
        put: operation(objectSchema({ rows: array({ minItems: 7 }) })),
      },
    });

    expect(compare(before, after).diagnostics).toMatchObject([
      { code: 'tightened-max-items', method: 'get', property: 'rows' },
      { code: 'tightened-min-items', method: 'post', property: 'rows' },
    ]);
  });

  it('does not diagnose relaxed limits or array properties absent from either side', () => {
    const before = doc({
      '/records': {
        post: operation(
          objectSchema({
            lower: array({ minItems: 4 }),
            upper: array({ maxItems: 6 }),
            removed: array(),
          }),
        ),
      },
    });
    const after = doc({
      '/records': {
        post: operation(
          objectSchema({
            lower: array({ minItems: 2 }),
            upper: array({ maxItems: 9 }),
            added: array({ minItems: 1 }),
          }),
        ),
      },
    });
    expect(compare(before, after)).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('is inconclusive for invalid limits, contradictory ranges, references and composition', () => {
    const valid = doc({ '/a': { post: operation(objectSchema({ rows: array() })) } });
    const invalidSchemas = [
      array({ minItems: -1 }),
      array({ maxItems: 1.5 }),
      array({ minItems: Number.NaN }),
      array({ minItems: 4, maxItems: 3 }),
      { $ref: '#/components/schemas/Rows' },
      { allOf: [array()] },
      { oneOf: [array(), array({ minItems: 1 })] },
    ];

    for (const schema of invalidSchemas) {
      expect(
        compare(valid, doc({ '/a': { post: operation(objectSchema({ rows: schema })) } })),
      ).toEqual(inconclusive);
    }
  });

  it('rejects excessive nesting and suppresses partial diagnostics', () => {
    let nested: unknown = { type: 'string' };
    for (let index = 0; index < 12; index++) nested = { type: 'array', items: nested };
    const before = doc({ '/a': { post: operation(objectSchema({ changed: array() })) } });
    const after = doc({
      '/a': {
        post: operation(objectSchema({ changed: array({ minItems: 1 }), tooDeep: nested })),
      },
    });

    expect(compare(before, after)).toEqual(inconclusive);
  });
});
