import { describe, expect, it } from 'vitest';
import { compareOpenApiRequestNumberLimits } from '../src/openapi-request-number-limits.js';
import { compareOpenApiResponseNumberBounds } from '../src/openapi-response-number-bounds.js';

const request = (properties: Record<string, unknown>) => ({
  openapi: '3.1.0',
  paths: {
    '/items': {
      post: {
        requestBody: {
          content: { 'application/json': { schema: { type: 'object', properties } } },
        },
      },
    },
  },
});
const response = (properties: Record<string, unknown>) => ({
  openapi: '3.1.0',
  paths: {
    '/items': {
      get: {
        responses: {
          '200': {
            content: { 'application/json': { schema: { type: 'object', properties } } },
          },
        },
      },
    },
  },
});
const requestCompare = (before: unknown, after: unknown) =>
  compareOpenApiRequestNumberLimits(before, after);
const responseCompare = (before: unknown, after: unknown) =>
  compareOpenApiResponseNumberBounds(before, after);
const integer = (bounds: Record<string, number>) => ({ type: 'integer', ...bounds });
const number = (bounds: Record<string, number>) => ({ type: 'number', ...bounds });
const inconclusive = { status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] };

describe('OpenAPI empty integer domains', () => {
  it('allows fractional and single integer intervals but rejects empty integer intervals in requests', () => {
    const baseline = request({});
    const valid = request({
      negativeFraction: integer({ minimum: -2.5, maximum: -1.5 }),
      oneValue: integer({ minimum: 4, maximum: 4 }),
      safeLarge: integer({
        minimum: Number.MAX_SAFE_INTEGER - 1,
        maximum: Number.MAX_SAFE_INTEGER,
      }),
      numberControl: number({ exclusiveMinimum: 0, exclusiveMaximum: 1 }),
    });
    expect(requestCompare(baseline, valid).status).toBe('complete');
    for (const empty of [
      integer({ exclusiveMinimum: 0, exclusiveMaximum: 1 }),
      integer({ exclusiveMinimum: 1, exclusiveMaximum: 2 }),
      integer({ minimum: -1.9, maximum: -1.1 }),
      integer({ exclusiveMinimum: Number.MAX_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }),
    ]) {
      expect(requestCompare(baseline, request({ empty }))).toMatchObject(inconclusive);
      expect(requestCompare(request({ empty }), baseline)).toMatchObject(inconclusive);
    }
  });

  it('does not emit request findings beside an empty integer domain', () => {
    const before = request({ amount: integer({ minimum: 0, maximum: 10 }) });
    const after = request({
      amount: integer({ minimum: 2, maximum: 8 }),
      impossible: integer({ exclusiveMinimum: 0, exclusiveMaximum: 1 }),
    });
    expect(requestCompare(before, after)).toMatchObject(inconclusive);
    expect(
      requestCompare(
        request({
          amount: integer({ minimum: 0, maximum: 10 }),
          impossible: integer({ exclusiveMinimum: 0, exclusiveMaximum: 1 }),
        }),
        before,
      ),
    ).toMatchObject(inconclusive);
  });

  it('allows valid response intervals and rejects empty integer intervals in either document', () => {
    const baseline = response({
      negativeFraction: integer({ minimum: -3, maximum: 3 }),
      oneValue: integer({ minimum: 0, maximum: 10 }),
      safeLarge: integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
      numberControl: number({ minimum: -1, maximum: 2 }),
    });
    const valid = response({
      negativeFraction: integer({ minimum: -2.5, maximum: -1.5 }),
      oneValue: integer({ minimum: 4, maximum: 4 }),
      safeLarge: integer({
        minimum: Number.MAX_SAFE_INTEGER - 1,
        maximum: Number.MAX_SAFE_INTEGER,
      }),
      numberControl: number({ exclusiveMinimum: 0, exclusiveMaximum: 1 }),
    });
    expect(responseCompare(baseline, valid).status).toBe('complete');
    for (const empty of [
      integer({ exclusiveMinimum: 0, exclusiveMaximum: 1 }),
      integer({ exclusiveMinimum: 1, exclusiveMaximum: 2 }),
      integer({ minimum: -1.9, maximum: -1.1 }),
      integer({ exclusiveMinimum: Number.MAX_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }),
    ]) {
      const unsupported = response({
        negativeFraction: integer({ minimum: -3, maximum: 3 }),
        oneValue: integer({ minimum: 0, maximum: 10 }),
        safeLarge: integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
        numberControl: number({ minimum: -1, maximum: 2 }),
        checked: empty,
      });
      const matching = response({ checked: integer({ minimum: -2, maximum: 2 }) });
      expect(responseCompare(matching, unsupported)).toMatchObject(inconclusive);
      expect(responseCompare(unsupported, matching)).toMatchObject(inconclusive);
    }
  });

  it('does not emit response findings beside an empty integer domain', () => {
    const before = response({
      amount: integer({ minimum: 0, maximum: 10 }),
      other: integer({ minimum: 0, maximum: 10 }),
    });
    const after = response({
      amount: integer({ minimum: 2, maximum: 8 }),
      other: integer({ exclusiveMinimum: 0, exclusiveMaximum: 1 }),
    });
    expect(responseCompare(before, after)).toMatchObject(inconclusive);
    expect(
      responseCompare(
        response({
          amount: integer({ minimum: 0, maximum: 10 }),
          other: integer({ exclusiveMinimum: 0, exclusiveMaximum: 1 }),
        }),
        before,
      ),
    ).toMatchObject(inconclusive);
  });

  it('returns inconclusive when a two-sided integer interval exceeds safe integer arithmetic', () => {
    const unsupported = integer({
      exclusiveMinimum: Number.MAX_SAFE_INTEGER + 2,
      maximum: Number.MAX_SAFE_INTEGER + 4,
    });
    expect(requestCompare(request({}), request({ unsupported }))).toMatchObject(inconclusive);
    expect(
      responseCompare(
        response({ unsupported: integer({ minimum: 0, maximum: 10 }) }),
        response({ unsupported }),
      ),
    ).toMatchObject(inconclusive);
  });

  it('keeps inclusive comparisons with large endpoints conclusive on both sides', () => {
    const large = Number.MAX_SAFE_INTEGER + 2;
    expect(
      requestCompare(
        request({ amount: integer({ minimum: 0, maximum: large }) }),
        request({ amount: integer({ minimum: 0, maximum: 100 }) }),
      ),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'tightened-request-number-limit',
          property: 'amount',
          limit: 'maximum',
          value: 100,
        },
      ],
    });

    expect(
      responseCompare(
        response({ amount: integer({ minimum: 0, maximum: 100 }) }),
        response({ amount: integer({ minimum: 0, maximum: large }) }),
      ),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'relaxed-response-number-bound',
          property: 'amount',
          bound: 'maximum',
          after: { value: large, exclusive: false },
        },
      ],
    });
  });
});
