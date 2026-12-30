import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_DIVISIBILITY_VERSION,
  compareOpenApiResponseDivisibility,
} from '../src/openapi-response-divisibility.js';

const doc = (properties: Record<string, unknown>, status = '200') => ({
  openapi: '3.1.0',
  paths: {
    '/items': {
      get: {
        responses: {
          [status]: {
            description: 'OK',
            content: {
              'application/json': { schema: { type: 'object', properties } },
              'text/plain': { schema: {} },
            },
          },
        },
      },
    },
  },
});
const number = (multipleOf?: unknown) => ({
  type: 'number',
  ...(multipleOf === undefined ? {} : { multipleOf }),
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseDivisibility(before, after);
const complete = { validatorVersion: OPENAPI_RESPONSE_DIVISIBILITY_VERSION, status: 'complete' };
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_DIVISIBILITY_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response divisibility', () => {
  it('uses exact decimal arithmetic and recognizes a whole multiple as preserved', () => {
    expect(compare(doc({ tenth: number(0.1) }), doc({ tenth: number(0.3) }))).toEqual({
      ...complete,
      diagnostics: [],
    });
  });

  it('reports incompatible steps that allow previously disallowed values', () => {
    expect(compare(doc({ x: number(0.3) }), doc({ x: number(0.2) }))).toEqual({
      ...complete,
      diagnostics: [
        {
          code: 'relaxed-response-multiple-of',
          path: '/items',
          method: 'get',
          status: '200',
          property: 'x',
          before: 0.3,
          after: 0.2,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('distinguishes removal and does not report additions or tightening', () => {
    expect(
      compare(
        doc({ removed: number(2), added: number() }),
        doc({ removed: number(), added: number(2) }),
      ),
    ).toEqual({
      ...complete,
      diagnostics: [
        {
          code: 'removed-response-multiple-of',
          path: '/items',
          method: 'get',
          status: '200',
          property: 'removed',
          before: 2,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores omitted properties, changed statuses and non-success responses', () => {
    expect(compare(doc({ x: number(2) }), doc({}, '201'))).toEqual({
      ...complete,
      diagnostics: [],
    });
    expect(compare(doc({ x: number(2) }), doc({}))).toEqual({ ...complete, diagnostics: [] });
  });

  it('returns inconclusive for zero and unsupported numeric semantics on retained properties', () => {
    const valid = doc({ x: number(2) });
    for (const property of [
      number(0),
      number(-0),
      { type: 'integer', multipleOf: 2 },
      { type: 'number', multipleOf: 2, minimum: 0 },
      { type: 'number', multipleOf: '0.2' },
    ]) {
      expect(compare(valid, doc({ x: property }))).toEqual(inconclusive);
      expect(compare(doc({ x: property }), valid)).toEqual(inconclusive);
    }
  });

  it('keeps diagnostics deterministic across property insertion order', () => {
    expect(
      compare(
        doc({ z: number(3), a: number(5) }),
        doc({ z: number(2), a: number(4) }),
      ).diagnostics.map((d) => ('property' in d ? d.property : '')),
    ).toEqual(['a', 'z']);
  });
});
