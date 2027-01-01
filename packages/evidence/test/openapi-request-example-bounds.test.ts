import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_EXAMPLE_BOUNDS_VERSION,
  compareOpenApiRequestExampleBounds,
} from '../src/openapi-request-example-bounds.js';

const doc = (paths: unknown, openapi = '3.1.0') => ({ openapi, paths });
const jsonRequest = (
  properties: Record<string, unknown>,
  examples?: Record<string, unknown>,
  extra?: Record<string, unknown>,
) => ({
  requestBody: {
    content: {
      'application/json': {
        schema: {
          type: 'object',
          properties,
          ...extra,
        },
        ...(examples !== undefined ? { examples } : {}),
      },
    },
  },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestExampleBounds(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_REQUEST_EXAMPLE_BOUNDS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request example bounds', () => {
  it('reports examples invalidated by inclusive and exclusive minimum/maximum tightening in 3.1', () => {
    const before = doc({
      '/items': {
        post: jsonRequest(
          {
            minInclusive: { type: 'number', minimum: 5 },
            minExclusive: { type: 'number', minimum: 5 },
            maxInclusive: { type: 'number', maximum: 10 },
            maxExclusive: { type: 'number', maximum: 10 },
            stillOk: { type: 'integer', minimum: 1, maximum: 10 },
          },
          {
            boundary: {
              summary: 'sensitive-summary-value',
              description: 'sensitive-description-value',
              value: {
                minInclusive: 5,
                minExclusive: 5,
                maxInclusive: 10,
                maxExclusive: 10,
                stillOk: 5,
              },
            },
          },
        ),
      },
    });
    const after = doc({
      '/items': {
        post: jsonRequest(
          {
            minInclusive: { type: 'number', minimum: 6 },
            minExclusive: { type: 'number', exclusiveMinimum: 5 },
            maxInclusive: { type: 'number', maximum: 9 },
            maxExclusive: { type: 'number', exclusiveMaximum: 10 },
            stillOk: { type: 'integer', minimum: 5, maximum: 5 },
          },
          {
            boundary: {
              value: {
                minInclusive: 5,
                minExclusive: 5,
                maxInclusive: 10,
                maxExclusive: 10,
                stillOk: 5,
              },
            },
          },
        ),
      },
    });

    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-request-example-bound',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          exampleName: 'boundary',
          property: 'maxExclusive',
          keyword: 'exclusiveMaximum',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'invalid-request-example-bound',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          exampleName: 'boundary',
          property: 'maxInclusive',
          keyword: 'maximum',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'invalid-request-example-bound',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          exampleName: 'boundary',
          property: 'minExclusive',
          keyword: 'exclusiveMinimum',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'invalid-request-example-bound',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          exampleName: 'boundary',
          property: 'minInclusive',
          keyword: 'minimum',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('sensitive-summary-value');
    expect(serialized).not.toContain('sensitive-description-value');
    expect(serialized).not.toContain('"value"');
  });

  it('supports OpenAPI 3.0 boolean exclusiveMinimum and exclusiveMaximum equality semantics', () => {
    const before = doc(
      {
        '/orders': {
          put: jsonRequest(
            {
              amount: { type: 'number', minimum: 10 },
              discount: { type: 'number', maximum: 50 },
            },
            {
              edge: { value: { amount: 10, discount: 50 } },
            },
          ),
        },
      },
      '3.0.3',
    );
    const after = doc(
      {
        '/orders': {
          put: jsonRequest(
            {
              amount: { type: 'number', minimum: 10, exclusiveMinimum: true },
              discount: { type: 'number', maximum: 50, exclusiveMaximum: true },
            },
            {
              edge: { value: { amount: 10, discount: 50 } },
            },
          ),
        },
      },
      '3.0.3',
    );

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-request-example-bound',
          path: '/orders',
          method: 'put',
          mediaType: 'application/json',
          exampleName: 'edge',
          property: 'amount',
          keyword: 'exclusiveMinimum',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'invalid-request-example-bound',
          path: '/orders',
          method: 'put',
          mediaType: 'application/json',
          exampleName: 'edge',
          property: 'discount',
          keyword: 'exclusiveMaximum',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('compares across 3.0 and 3.1 dialects when bounds remain valid or become invalid', () => {
    const before = doc(
      {
        '/migrate': {
          post: jsonRequest(
            { count: { type: 'integer', minimum: 1, exclusiveMinimum: false } },
            { one: { value: { count: 1 } } },
          ),
        },
      },
      '3.0.3',
    );
    const after = doc(
      {
        '/migrate': {
          post: jsonRequest(
            { count: { type: 'integer', exclusiveMinimum: 1 } },
            { one: { value: { count: 1 } } },
          ),
        },
      },
      '3.1.0',
    );

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-request-example-bound',
        path: '/migrate',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'one',
        property: 'count',
        keyword: 'exclusiveMinimum',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports changed examples that were valid before and are invalid now, and skips already-invalid examples', () => {
    const before = doc({
      '/items': {
        post: jsonRequest(
          { limit: { type: 'integer', minimum: 1, maximum: 100 } },
          {
            changedToInvalid: { value: { limit: 10 } },
            alreadyInvalid: { value: { limit: 0 } },
            changedToValid: { value: { limit: 50 } },
          },
        ),
      },
    });
    const after = doc({
      '/items': {
        post: jsonRequest(
          { limit: { type: 'integer', minimum: 5, maximum: 100 } },
          {
            changedToInvalid: { value: { limit: 2 } },
            alreadyInvalid: { value: { limit: 0 } },
            changedToValid: { value: { limit: 5 } },
          },
        ),
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-request-example-bound',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'changedToInvalid',
        property: 'limit',
        keyword: 'minimum',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('checks multiple examples independently in deterministic order and ignores unmatched names', () => {
    const before = doc({
      '/b': {
        post: jsonRequest(
          { n: { type: 'number', minimum: 0 } },
          {
            zeta: { value: { n: 1 } },
            alpha: { value: { n: 2 } },
            removed: { value: { n: 1 } },
          },
        ),
      },
      '/a': {
        post: jsonRequest(
          { n: { type: 'number', minimum: 0 } },
          {
            second: { value: { n: 1 } },
            first: { value: { n: 10 } },
          },
        ),
      },
    });
    const after = doc({
      '/a': {
        post: jsonRequest(
          { n: { type: 'number', minimum: 5 } },
          {
            first: { value: { n: 10 } },
            second: { value: { n: 1 } },
            added: { value: { n: 0 } },
          },
        ),
      },
      '/b': {
        post: jsonRequest(
          { n: { type: 'number', minimum: 5 } },
          {
            alpha: { value: { n: 2 } },
            zeta: { value: { n: 1 } },
            renamed: { value: { n: 1 } },
          },
        ),
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-request-example-bound',
        path: '/a',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'second',
        property: 'n',
        keyword: 'minimum',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-request-example-bound',
        path: '/b',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'alpha',
        property: 'n',
        keyword: 'minimum',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'invalid-request-example-bound',
        path: '/b',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'zeta',
        property: 'n',
        keyword: 'minimum',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('handles missing properties and newly added invalid properties', () => {
    const before = doc({
      '/items': {
        post: jsonRequest(
          {
            keptMissing: { type: 'number', minimum: 1 },
            newlyProvided: { type: 'number', minimum: 1 },
            droppedFromAfter: { type: 'number', minimum: 1 },
          },
          {
            sample: { value: { droppedFromAfter: 5 } },
          },
        ),
      },
    });
    const after = doc({
      '/items': {
        post: jsonRequest(
          {
            keptMissing: { type: 'number', minimum: 10 },
            newlyProvided: { type: 'number', minimum: 10 },
            droppedFromAfter: { type: 'number', minimum: 10 },
          },
          {
            sample: { value: { newlyProvided: 2 } },
          },
        ),
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-request-example-bound',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'newlyProvided',
        keyword: 'minimum',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not coerce nonnumeric inputs and ignores nonnumeric values without crashing', () => {
    const before = doc({
      '/items': {
        post: jsonRequest(
          {
            strBefore: { type: 'number', minimum: 1 },
            becameStr: { type: 'number', minimum: 1 },
            boolVal: { type: 'number', minimum: 0 },
            nullVal: { type: 'number', minimum: 0 },
            fracInt: { type: 'integer', minimum: 1 },
          },
          {
            sample: {
              value: {
                strBefore: '5',
                becameStr: 5,
                boolVal: true,
                nullVal: null,
                fracInt: 1.5,
              },
            },
          },
        ),
      },
    });
    const after = doc({
      '/items': {
        post: jsonRequest(
          {
            strBefore: { type: 'number', minimum: 10 },
            becameStr: { type: 'number', minimum: 10 },
            boolVal: { type: 'number', minimum: 10 },
            nullVal: { type: 'number', minimum: 10 },
            fracInt: { type: 'integer', minimum: 10 },
          },
          {
            sample: {
              value: {
                strBefore: 2,
                becameStr: '5',
                boolVal: true,
                nullVal: null,
                fracInt: 1.5,
              },
            },
          },
        ),
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('skips externalValue and example $ref entries without fetching', () => {
    const before = doc({
      '/items': {
        post: jsonRequest(
          { count: { type: 'integer', minimum: 1 } },
          {
            external: { externalValue: 'https://example.invalid/before.json' },
            ref: { $ref: '#/components/examples/Sample' },
            inline: { value: { count: 2 } },
          },
        ),
      },
    });
    const after = doc({
      '/items': {
        post: jsonRequest(
          { count: { type: 'integer', minimum: 5 } },
          {
            external: { externalValue: 'https://example.invalid/after.json' },
            ref: { $ref: '#/components/examples/Sample' },
            inline: { value: { count: 2 } },
          },
        ),
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-request-example-bound',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'inline',
        property: 'count',
        keyword: 'minimum',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('matches application/json case-insensitively and rejects duplicate case spellings', () => {
    const before = doc({
      '/items': {
        post: {
          requestBody: {
            content: {
              'Application/JSON': {
                schema: {
                  type: 'object',
                  properties: { n: { type: 'number', minimum: 0 } },
                },
                examples: { ex: { value: { n: 1 } } },
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/items': {
        post: jsonRequest({ n: { type: 'number', minimum: 5 } }, { ex: { value: { n: 1 } } }),
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'invalid-request-example-bound',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'ex',
        property: 'n',
        keyword: 'minimum',
        evidenceLevel: 'static_tool',
      },
    ]);

    const duplicate = doc({
      '/items': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: { type: 'object', properties: {} },
              },
              'Application/JSON': {
                schema: { type: 'object', properties: {} },
              },
            },
          },
        },
      },
    });
    expect(compare(duplicate, after)).toEqual(inconclusive);
  });

  it('returns inconclusive for unsupported composition, refs, contradictory ranges, and dialect mismatches', () => {
    const valid = doc({
      '/items': {
        post: jsonRequest({ n: { type: 'number', minimum: 1 } }, { ex: { value: { n: 2 } } }),
      },
    });
    const unsupportedProps: Record<string, unknown>[] = [
      { $ref: '#/components/schemas/Num' },
      { $dynamicRef: '#num' },
      { type: 'number', allOf: [{ minimum: 2 }] },
      { type: 'number', anyOf: [{ minimum: 2 }] },
      { type: 'number', oneOf: [{ minimum: 2 }] },
      { type: 'number', not: { minimum: 2 } },
      { type: 'number', minimum: 5, maximum: 2 },
      { type: 'number', minimum: 5, exclusiveMinimum: 5 },
      { type: 'number', maximum: 5, exclusiveMaximum: 5 },
      { type: 'number', exclusiveMinimum: true },
      { type: 'integer', exclusiveMinimum: 1, exclusiveMaximum: 2 },
    ];
    for (const prop of unsupportedProps) {
      expect(
        compare(
          valid,
          doc({
            '/items': { post: jsonRequest({ n: prop }, { ex: { value: { n: 2 } } }) },
          }),
        ),
      ).toEqual(inconclusive);
    }

    // In 3.0.x, numeric exclusiveMinimum and boolean exclusiveMinimum without minimum are inconclusive
    const valid30 = doc(
      {
        '/items': {
          post: jsonRequest({ n: { type: 'number', minimum: 1 } }, { ex: { value: { n: 2 } } }),
        },
      },
      '3.0.3',
    );
    for (const prop of [
      { type: 'number', exclusiveMinimum: 5 },
      { type: 'number', exclusiveMinimum: true },
      { type: 'number', exclusiveMaximum: false },
    ]) {
      expect(
        compare(
          valid30,
          doc(
            {
              '/items': { post: jsonRequest({ n: prop }, { ex: { value: { n: 2 } } }) },
            },
            '3.0.3',
          ),
        ),
      ).toEqual(inconclusive);
    }

    // Unsupported OpenAPI version
    expect(compare(doc({}, '2.0'), valid)).toEqual(inconclusive);
  });

  it('throws on invalid, cyclic, non-finite, non-plain, or oversized inputs', () => {
    const valid = doc({});
    expect(() =>
      compare(doc({ '/x': { post: jsonRequest({ n: { minimum: NaN } }) } }), valid),
    ).toThrow('invalid or oversized input');
    expect(() =>
      compare(doc({ '/x': { post: jsonRequest({ n: { minimum: Infinity } }) } }), valid),
    ).toThrow('invalid or oversized input');

    const cyclic: Record<string, unknown> = { openapi: '3.1.0', paths: {} };
    cyclic.info = cyclic;
    expect(() => compare(cyclic, valid)).toThrow('invalid or oversized input');

    const longString = doc({ '/x': { post: { operationId: 'a'.repeat(513) } } });
    expect(() => compare(longString, valid)).toThrow('invalid or oversized input');

    // Deep nesting
    let nested: unknown = 1;
    for (let i = 0; i < 18; i++) nested = { a: nested };
    expect(() => compare({ openapi: '3.1.0', paths: {}, info: nested }, valid)).toThrow(
      'invalid or oversized input',
    );
  });

  it('does not mutate frozen inputs and caps evidence at static_tool', () => {
    const before = Object.freeze(
      doc({
        '/items': Object.freeze({
          post: Object.freeze(
            jsonRequest(
              Object.freeze({ n: Object.freeze({ type: 'number', minimum: 1 }) }),
              Object.freeze({ ex: Object.freeze({ value: Object.freeze({ n: 2 }) }) }),
            ),
          ),
        }),
      }),
    );
    const after = Object.freeze(
      doc({
        '/items': Object.freeze({
          post: Object.freeze(
            jsonRequest(
              Object.freeze({ n: Object.freeze({ type: 'number', minimum: 3 }) }),
              Object.freeze({ ex: Object.freeze({ value: Object.freeze({ n: 2 }) }) }),
            ),
          ),
        }),
      }),
    );
    const result = compare(before, after);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({ evidenceLevel: 'static_tool' });
  });
});
