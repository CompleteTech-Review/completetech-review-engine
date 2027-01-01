import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_TUPLE_WIDENING_VERSION,
  compareOpenApiResponseTupleWidening,
} from '../src/openapi-response-tuple-widening.js';

const tuple = (prefixItems: unknown[], minItems: number, items: unknown = true) => ({
  type: 'array',
  prefixItems,
  minItems,
  items,
});
const doc = (schema: unknown, status = '200') => ({
  openapi: '3.1.0',
  paths: {
    '/items': {
      get: {
        responses: {
          [status]: { content: { 'application/json': { schema } } },
        },
      },
    },
  },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseTupleWidening(before, after);
const complete = { validatorVersion: OPENAPI_RESPONSE_TUPLE_WIDENING_VERSION, status: 'complete' };
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_TUPLE_WIDENING_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response tuple widening', () => {
  it('reports lost guaranteed positions, widened types, and dropped positional constraints', () => {
    const result = compare(
      doc(tuple([{ type: 'string', minLength: 2 }, { type: 'integer' }, { type: 'boolean' }], 3)),
      doc(tuple([{ type: 'string' }, { type: 'number' }], 2)),
    );
    expect(result).toEqual({
      ...complete,
      diagnostics: [
        {
          code: 'lost-response-tuple-constraint',
          path: '/items',
          method: 'get',
          status: '200',
          index: 0,
          constraint: 'minLength',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'widened-response-tuple-type',
          path: '/items',
          method: 'get',
          status: '200',
          index: 1,
          beforeType: 'integer',
          afterType: 'number',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'lost-response-tuple-position',
          path: '/items',
          method: 'get',
          status: '200',
          index: 2,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('uses an equivalent trailing items schema before reporting loss', () => {
    expect(
      compare(
        doc(tuple([{ type: 'string', minLength: 2 }, { type: 'integer' }], 2)),
        doc(tuple([{ type: 'string' }], 2, { type: 'integer' })),
      ),
    ).toEqual({
      ...complete,
      diagnostics: [
        {
          code: 'lost-response-tuple-constraint',
          path: '/items',
          method: 'get',
          status: '200',
          index: 0,
          constraint: 'minLength',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('does not confuse reordered positions, optional suffixes, statuses, or request bodies', () => {
    const stable = doc(tuple([{ type: 'string' }, { type: 'integer' }], 1));
    const reordered = doc(tuple([{ type: 'integer' }, { type: 'string' }], 1));
    expect(compare(stable, reordered)).toEqual({ ...complete, diagnostics: [] });
    expect(
      compare(
        doc(tuple([{ type: 'string' }, { type: 'integer' }], 1)),
        doc(tuple([{ type: 'string' }], 1)),
      ),
    ).toEqual({ ...complete, diagnostics: [] });
    expect(compare(stable, doc(tuple([{ type: 'string' }], 1), '201'))).toEqual({
      ...complete,
      diagnostics: [],
    });
  });

  it('returns inconclusive for composed schemas and malformed tuple declarations', () => {
    for (const schema of [
      { ...tuple([{ type: 'string' }], 1), anyOf: [] },
      tuple([{ oneOf: [] }], 1),
      tuple([{ type: 'string' }], 2, false),
      { type: 'array', prefixItems: [{ type: 'string' }], minItems: 1 },
    ]) {
      expect(compare(doc(tuple([{ type: 'string' }], 1)), doc(schema))).toEqual(inconclusive);
    }
  });
});
