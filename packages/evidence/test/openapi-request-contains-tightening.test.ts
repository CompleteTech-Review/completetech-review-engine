import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_CONTAINS_TIGHTENING_VERSION,
  compareOpenApiRequestContainsTightening,
} from '../src/openapi-request-contains-tightening.js';

const doc = (paths: unknown, openapi = '3.1.0') => ({ openapi, paths });
const arrayBody = (schema: Record<string, unknown>) => ({
  requestBody: {
    content: {
      'application/json': { schema: { type: 'array', ...schema } },
    },
  },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestContainsTightening(before, after);

describe('offline OpenAPI 3.1 request contains tightening', () => {
  it('detects a new mandatory match using the default minimum of 1', () => {
    const before = doc({ '/items': { post: arrayBody({}) } });
    const after = doc({
      '/items': { post: arrayBody({ contains: { type: 'string' } }) },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_CONTAINS_TIGHTENING_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-mandatory-contains',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          matcherType: 'string',
          beforeInterval: { min: 0, max: null },
          afterInterval: { min: 1, max: null },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('handles zero minimum and omitted maximum without false positives', () => {
    const noContains = doc({ '/items': { post: arrayBody({}) } });
    const zeroMin = doc({
      '/items': { post: arrayBody({ contains: { type: 'string' }, minContains: 0 }) },
    });
    const defaultMin = doc({
      '/items': { post: arrayBody({ contains: { type: 'string' } }) },
    });

    expect(compare(noContains, zeroMin)).toEqual({
      validatorVersion: OPENAPI_REQUEST_CONTAINS_TIGHTENING_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    expect(compare(zeroMin, defaultMin)).toEqual({
      validatorVersion: OPENAPI_REQUEST_CONTAINS_TIGHTENING_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'raised-min-contains',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          matcherType: 'string',
          beforeInterval: { min: 0, max: null },
          afterInterval: { min: 1, max: null },
          evidenceLevel: 'static_tool',
        },
      ],
    });

    // Widening from default min 1 to min 0 produces no finding.
    expect(compare(defaultMin, zeroMin).diagnostics).toEqual([]);
  });

  it('detects simultaneous raised minimum and reduced maximum in deterministic order', () => {
    const before = doc({
      '/items': {
        post: arrayBody({ contains: { type: 'integer' }, minContains: 1, maxContains: 5 }),
      },
    });
    const after = doc({
      '/items': {
        post: arrayBody({ contains: { type: 'integer' }, minContains: 2, maxContains: 3 }),
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_CONTAINS_TIGHTENING_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'raised-min-contains',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          matcherType: 'integer',
          beforeInterval: { min: 1, max: 5 },
          afterInterval: { min: 2, max: 3 },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'reduced-max-contains',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          matcherType: 'integer',
          beforeInterval: { min: 1, max: 5 },
          afterInterval: { min: 2, max: 3 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('suppresses reduced maximum when previous maxItems or uniqueItems already prevented violation', () => {
    const boundedByMaxItems = doc({
      '/items': { post: arrayBody({ maxItems: 2 }) },
    });
    const sameMaxContains = doc({
      '/items': {
        post: arrayBody({ contains: { type: 'string' }, minContains: 0, maxContains: 2 }),
      },
    });
    expect(compare(boundedByMaxItems, sameMaxContains).diagnostics).toEqual([]);

    const tighterMaxContains = doc({
      '/items': {
        post: arrayBody({ contains: { type: 'string' }, minContains: 0, maxContains: 1 }),
      },
    });
    expect(compare(boundedByMaxItems, tighterMaxContains).diagnostics).toEqual([
      {
        code: 'reduced-max-contains',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        matcherType: 'string',
        beforeInterval: { min: 0, max: 2 },
        afterInterval: { min: 0, max: 1 },
        evidenceLevel: 'static_tool',
      },
    ]);

    const uniqueBooleans = doc({
      '/flags': {
        post: arrayBody({ uniqueItems: true, contains: { type: 'boolean' }, minContains: 0 }),
      },
    });
    const maxTwoBooleans = doc({
      '/flags': {
        post: arrayBody({
          uniqueItems: true,
          contains: { type: 'boolean' },
          minContains: 0,
          maxContains: 2,
        }),
      },
    });
    expect(compare(uniqueBooleans, maxTwoBooleans).diagnostics).toEqual([]);
  });

  it('ignores unrelated array limit changes when the contains interval is unchanged', () => {
    const before = doc({
      '/items': {
        post: arrayBody({
          minItems: 1,
          maxItems: 10,
          uniqueItems: false,
          contains: { type: 'number' },
          minContains: 1,
          maxContains: 4,
        }),
      },
    });
    const after = doc({
      '/items': {
        post: arrayBody({
          minItems: 2,
          maxItems: 8,
          uniqueItems: true,
          contains: { type: 'number' },
          minContains: 1,
          maxContains: 4,
        }),
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_CONTAINS_TIGHTENING_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('detects new mandatory match and reduced maximum together when contains is introduced with maxContains', () => {
    const before = doc({ '/items': { post: arrayBody({ maxItems: 5 }) } });
    const after = doc({
      '/items': { post: arrayBody({ contains: { type: 'string' }, maxContains: 2 }) },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'new-mandatory-contains',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        matcherType: 'string',
        beforeInterval: { min: 0, max: 5 },
        afterInterval: { min: 1, max: 2 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'reduced-max-contains',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        matcherType: 'string',
        beforeInterval: { min: 0, max: 5 },
        afterInterval: { min: 1, max: 2 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores removed contains, added/removed operations, non-array schemas and non-json media', () => {
    const before = doc({
      '/items': {
        post: arrayBody({ contains: { type: 'string' }, minContains: 2 }),
        get: {
          requestBody: {
            content: {
              'application/json': { schema: { type: 'object', properties: {} } },
            },
          },
        },
        put: {
          requestBody: {
            content: {
              'text/plain': { schema: { type: 'array' } },
            },
          },
        },
      },
      '/removed': { post: arrayBody({ contains: { type: 'string' } }) },
    });
    const after = doc({
      '/items': {
        post: arrayBody({}),
        get: {
          requestBody: {
            content: {
              'application/json': { schema: { type: 'object', properties: {} } },
            },
          },
        },
        put: {
          requestBody: {
            content: {
              'text/plain': { schema: { type: 'array', contains: { type: 'string' } } },
            },
          },
        },
      },
      '/added': { post: arrayBody({ contains: { type: 'string' }, minContains: 3 }) },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_CONTAINS_TIGHTENING_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    // Lowering maxItems or turning on uniqueItems without setting maxContains does not emit reduced-max-contains.
    const looserMaxItems = doc({
      '/items': { post: arrayBody({ maxItems: 5, contains: { type: 'boolean' }, minContains: 0 }) },
    });
    const tighterMaxItemsNoMaxContains = doc({
      '/items': {
        post: arrayBody({
          maxItems: 2,
          uniqueItems: true,
          contains: { type: 'boolean' },
          minContains: 0,
        }),
      },
    });
    expect(compare(looserMaxItems, tighterMaxItemsNoMaxContains).diagnostics).toEqual([]);
  });

  it('returns inconclusive for changed matchers and OpenAPI 3.0 documents', () => {
    const strContains = doc({ '/items': { post: arrayBody({ contains: { type: 'string' } }) } });
    const numContains = doc({ '/items': { post: arrayBody({ contains: { type: 'number' } }) } });
    expect(compare(strContains, numContains)).toEqual({
      validatorVersion: OPENAPI_REQUEST_CONTAINS_TIGHTENING_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });

    const v30 = doc({ '/items': { post: arrayBody({}) } }, '3.0.3');
    expect(compare(v30, strContains)).toEqual({
      validatorVersion: OPENAPI_REQUEST_CONTAINS_TIGHTENING_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(compare(strContains, v30).status).toBe('inconclusive');
  });

  it('returns inconclusive when items makes nonmatching elements infeasible or intersection ambiguous', () => {
    const noItems = doc({ '/items': { post: arrayBody({ contains: { type: 'string' } }) } });
    const sameItems = doc({
      '/items': { post: arrayBody({ items: { type: 'string' }, contains: { type: 'string' } }) },
    });
    const subsetItems = doc({
      '/items': { post: arrayBody({ items: { type: 'integer' }, contains: { type: 'number' } }) },
    });
    const disjointItems = doc({
      '/items': { post: arrayBody({ items: { type: 'boolean' }, contains: { type: 'string' } }) },
    });
    for (const candidate of [sameItems, subsetItems, disjointItems]) {
      expect(compare(noItems, candidate).status).toBe('inconclusive');
      expect(compare(candidate, noItems).status).toBe('inconclusive');
    }

    // Integer matcher inside number items leaves non-integer numbers feasible as nonmatching elements.
    const numItemsIntContains1 = doc({
      '/items': { post: arrayBody({ items: { type: 'number' }, contains: { type: 'integer' } }) },
    });
    const numItemsIntContains2 = doc({
      '/items': {
        post: arrayBody({
          items: { type: 'number' },
          contains: { type: 'integer' },
          minContains: 2,
        }),
      },
    });
    expect(compare(numItemsIntContains1, numItemsIntContains2)).toMatchObject({
      status: 'complete',
      diagnostics: [{ code: 'raised-min-contains', matcherType: 'integer' }],
    });
  });

  it('returns inconclusive for malformed, incomplete, contradictory and unsupported inputs', () => {
    const valid = doc({ '/items': { post: arrayBody({}) } });
    const invalidDocs: unknown[] = [
      { openapi: '3.1.0' },
      doc({ '/items': { post: { requestBody: { $ref: '#/components/requestBodies/A' } } } }),
      doc({ '/items': { post: arrayBody({ allOf: [{ contains: { type: 'string' } }] }) } }),
      doc({ '/items': { post: arrayBody({ contains: { type: 'object' } }) } }),
      doc({ '/items': { post: arrayBody({ contains: { type: 'string', pattern: '^a' } }) } }),
      doc({ '/items': { post: arrayBody({ contains: { type: 'string' }, minContains: -1 }) } }),
      doc({ '/items': { post: arrayBody({ contains: { type: 'string' }, maxContains: 1.5 }) } }),
      doc({ '/items': { post: arrayBody({ contains: { type: 'string' }, maxContains: 0 }) } }),
      doc({
        '/items': {
          post: arrayBody({ contains: { type: 'string' }, minContains: 3, maxContains: 2 }),
        },
      }),
      doc({
        '/items': {
          post: arrayBody({ contains: { type: 'string' }, minContains: 3, maxItems: 2 }),
        },
      }),
      doc({
        '/items': {
          post: arrayBody({ contains: { type: 'null' }, uniqueItems: true, minContains: 2 }),
        },
      }),
      doc({ '/items': { post: arrayBody({ minItems: 5, maxItems: 2 }) } }),
      doc({ '/items': { post: { requestBody: { content: { 'application/json': {} } } } } }),
    ];

    for (const candidate of invalidDocs) {
      expect(compare(valid, candidate)).toEqual({
        validatorVersion: OPENAPI_REQUEST_CONTAINS_TIGHTENING_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(candidate, valid).status).toBe('inconclusive');
    }
  });

  it('bounds inputs, rejects cycles and returns deterministic ordering', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
    expect(() =>
      compare(doc({ '/a': { post: arrayBody({ minItems: Number.NaN }) } }), doc({})),
    ).toThrow('invalid or oversized input');

    const before = doc({
      '/z': { post: arrayBody({}) },
      '/a': {
        put: arrayBody({}),
        post: arrayBody({}),
      },
    });
    const after = doc({
      '/a': {
        post: arrayBody({ contains: { type: 'string' } }),
        put: arrayBody({ contains: { type: 'string' } }),
      },
      '/z': { post: arrayBody({ contains: { type: 'string' } }) },
    });

    const first = compare(before, after);
    expect(first.diagnostics.map((d) => ('path' in d ? `${d.method} ${d.path}` : d.code))).toEqual([
      'post /a',
      'put /a',
      'post /z',
    ]);
    expect(compare(structuredClone(before), structuredClone(after))).toEqual(first);
  });

  it('ignores minContains and maxContains when contains is absent', () => {
    const before = doc({ '/items': { post: arrayBody({ minContains: 3, maxContains: 1 }) } });
    const after = doc({ '/items': { post: arrayBody({}) } });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_CONTAINS_TIGHTENING_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('returns inconclusive when diagnostics exceed the output bound', () => {
    const beforePaths: Record<string, unknown> = {};
    const afterPaths: Record<string, unknown> = {};
    for (let i = 0; i < 201; i++) {
      const path = `/item-${String(i).padStart(3, '0')}`;
      beforePaths[path] = { post: arrayBody({}) };
      afterPaths[path] = { post: arrayBody({ contains: { type: 'string' } }) };
    }
    expect(compare(doc(beforePaths), doc(afterPaths))).toEqual({
      validatorVersion: OPENAPI_REQUEST_CONTAINS_TIGHTENING_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
