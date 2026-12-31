import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_CONTAINS_LOSS_VERSION,
  compareOpenApiResponseContainsLoss,
} from '../src/openapi-response-contains-loss.js';

const doc = (property: Record<string, unknown>, status = '200', openapi = '3.1.0') => ({
  openapi,
  paths: {
    '/items': {
      get: {
        responses: {
          [status]: {
            description: 'OK',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { items: { type: 'array', ...property } } },
              },
            },
          },
        },
      },
    },
  },
});
const contains = (
  bounds: Record<string, unknown> = {},
  predicate: Record<string, unknown> = { type: 'string' },
) => ({
  contains: predicate,
  ...bounds,
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseContainsLoss(before, after);
const complete = {
  validatorVersion: OPENAPI_RESPONSE_CONTAINS_LOSS_VERSION,
  status: 'complete',
};
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_CONTAINS_LOSS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response contains loss', () => {
  it('reports a relaxed minimum, including the default minimum and zero', () => {
    expect(compare(doc(contains()), doc(contains({ minContains: 0 })))).toEqual({
      ...complete,
      diagnostics: [
        {
          code: 'relaxed-response-contains-bound',
          path: '/items',
          method: 'get',
          status: '200',
          property: 'items',
          bound: 'minContains',
          before: 1,
          after: 0,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('treats the default minimum as equivalent to an explicit one', () => {
    expect(compare(doc(contains()), doc(contains({ minContains: 1 })))).toEqual({
      ...complete,
      diagnostics: [],
    });
  });

  it('reports relaxed and removed finite maximum guarantees', () => {
    expect(
      compare(doc(contains({ maxContains: 4 })), doc(contains({ maxContains: 8 }))),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [
        { code: 'relaxed-response-contains-bound', bound: 'maxContains', before: 4, after: 8 },
      ],
    });
    expect(compare(doc(contains({ maxContains: 4 })), doc(contains()))).toMatchObject({
      diagnostics: [{ code: 'removed-response-contains-bound', bound: 'maxContains', before: 4 }],
    });
  });

  it('reports contains removal and keeps tightening silent', () => {
    expect(compare(doc(contains()), doc({ type: 'array' }))).toMatchObject({
      diagnostics: [{ code: 'removed-response-contains', bound: 'minContains', before: 1 }],
    });
    expect(
      compare(
        doc(contains({ minContains: 2, maxContains: 8 })),
        doc(contains({ minContains: 3, maxContains: 6 })),
      ),
    ).toEqual({ ...complete, diagnostics: [] });
  });

  it('pairs by response status and reports mixed tightening and relaxation', () => {
    const before = doc(contains({ minContains: 1, maxContains: 5 }));
    const after = doc(contains({ minContains: 2, maxContains: 7 }));
    expect(compare(before, after)).toMatchObject({
      diagnostics: [{ bound: 'maxContains', before: 5, after: 7 }],
    });
    expect(compare(before, doc(contains({ minContains: 0, maxContains: 9 }), '201'))).toEqual({
      ...complete,
      diagnostics: [],
    });
  });

  it('does not compare changed predicates', () => {
    expect(
      compare(
        doc(contains({ minContains: 3 }, { type: 'string', minLength: 2 })),
        doc(contains({ minContains: 0 }, { type: 'string', minLength: 1 })),
      ),
    ).toEqual({ ...complete, diagnostics: [] });
  });

  it('returns inconclusive for malformed ranges, unsupported schemas and unresolved references', () => {
    for (const range of [
      { minContains: -1 },
      { maxContains: 1.5 },
      { minContains: 4, maxContains: 3 },
    ]) {
      expect(compare(doc(contains()), doc(contains(range)))).toEqual(inconclusive);
    }
    for (const predicate of [{ $ref: '#/components/schemas/Item' }, { anyOf: [] }]) {
      expect(compare(doc(contains()), doc(contains({ minContains: 0 }, predicate)))).toEqual(
        inconclusive,
      );
    }
    expect(compare(doc(contains(), '200', '3.0.3'), doc(contains({ minContains: 0 })))).toEqual(
      inconclusive,
    );
  });
});
