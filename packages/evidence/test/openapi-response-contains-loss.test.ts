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
  predicate: unknown = { type: 'string' },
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

  it('keeps removal of an unconstrained contains silent', () => {
    expect(compare(doc(contains({ minContains: 0 })), doc({ type: 'array' }))).toEqual({
      ...complete,
      diagnostics: [],
    });
  });

  it('reports only the maximum when contains with zero minimum is removed', () => {
    for (const maximum of [0, 4]) {
      expect(
        compare(doc(contains({ minContains: 0, maxContains: maximum })), doc({ type: 'array' })),
      ).toEqual({
        ...complete,
        diagnostics: [
          {
            code: 'removed-response-contains-bound',
            path: '/items',
            method: 'get',
            status: '200',
            property: 'items',
            bound: 'maxContains',
            before: maximum,
            evidenceLevel: 'static_tool',
          },
        ],
      });
    }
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

  it('compares nested object and array predicates without losing structural ordering', () => {
    for (const predicate of [
      { type: 'string', enum: ['a', 'b'] },
      { type: 'object', properties: { id: { type: 'string' } } },
    ]) {
      expect(
        compare(doc(contains({ minContains: 2 }, predicate)), doc(contains({}, predicate))),
      ).toMatchObject({
        status: 'complete',
        diagnostics: [{ bound: 'minContains', before: 2, after: 1 }],
      });
    }
    expect(
      compare(
        doc(contains({ minContains: 2 }, { enum: ['a', 'b'] })),
        doc(contains({}, { enum: ['b', 'a'] })),
      ),
    ).toEqual({ ...complete, diagnostics: [] });
  });

  it('accepts predicate depth 12 and returns inconclusive at depth 13', () => {
    const nested = (depth: number): Record<string, unknown> => {
      let value: Record<string, unknown> = {};
      for (let i = 0; i < depth; i++) value = { child: value };
      return value;
    };
    const supported = doc(contains({}, nested(12)));
    const unsupported = doc(contains({}, nested(13)));
    expect(compare(supported, supported)).toEqual({ ...complete, diagnostics: [] });
    expect(compare(unsupported, unsupported)).toEqual(inconclusive);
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
    for (const predicate of ['not-a-schema', 123, [], null]) {
      expect(
        compare(doc(contains({ minContains: 2 })), doc(contains({ minContains: 1 }, predicate))),
      ).toEqual(inconclusive);
      expect(compare(doc(contains({}, predicate)), doc(contains({}, predicate)))).toEqual(
        inconclusive,
      );
    }
    expect(
      compare(doc(contains({ minContains: 2 }, false)), doc(contains({ minContains: 1 }, false))),
    ).toMatchObject({ status: 'complete', diagnostics: [{ bound: 'minContains', before: 2 }] });
    expect(compare(doc(contains(), '200', '3.0.3'), doc(contains({ minContains: 0 })))).toEqual(
      inconclusive,
    );
  });
});
