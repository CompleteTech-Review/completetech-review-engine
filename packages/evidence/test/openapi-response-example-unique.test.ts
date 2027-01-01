import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_EXAMPLE_UNIQUE_VERSION,
  compareOpenApiResponseExampleUnique,
} from '../src/openapi-response-example-unique.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const schema = (uniqueItems: boolean) => ({
  type: 'object',
  properties: { values: { type: 'array', uniqueItems, items: {} } },
});
const response = (uniqueItems: boolean, value: unknown, name = 'sample') => ({
  description: 'OK',
  content: { 'application/json': { schema: schema(uniqueItems), examples: { [name]: { value } } } },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseExampleUnique(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_EXAMPLE_UNIQUE_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response example uniqueItems evidence', () => {
  it('reports the first duplicate pair for unchanged retained examples with unordered object keys', () => {
    const before = doc({
      '/x': {
        get: {
          responses: {
            '200': response(false, {
              values: [{ a: 1, b: [null, true] }, 'x', { b: [null, true], a: 1 }],
            }),
          },
        },
      },
    });
    const after = doc({
      '/x': {
        get: {
          responses: {
            '200': response(true, {
              values: [{ b: [null, true], a: 1 }, 'x', { a: 1, b: [null, true] }],
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_UNIQUE_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'duplicate-response-example-array-items',
          path: '/x',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          exampleName: 'sample',
          property: 'values',
          firstIndex: 0,
          duplicateIndex: 2,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('preserves nested array order and JSON scalar types while matching nulls and repeated zero', () => {
    const values = [0, 'secret-zero', false, 0, [1, 2], [2, 1], null, null];
    const result = compare(
      doc({ '/x': { post: { responses: { '201': response(false, { values }) } } } }),
      doc({ '/x': { post: { responses: { '201': response(true, { values }) } } } }),
    );
    expect(result.diagnostics).toMatchObject([
      { firstIndex: 0, duplicateIndex: 3, property: 'values' },
    ]);
    expect(JSON.stringify(result)).not.toContain('secret-zero');
    const nestedOrder = compare(
      doc({
        '/x': {
          get: {
            responses: {
              '200': response(false, {
                values: [
                  [1, 2],
                  [2, 1],
                ],
              }),
            },
          },
        },
      }),
      doc({
        '/x': {
          get: {
            responses: {
              '200': response(true, {
                values: [
                  [1, 2],
                  [2, 1],
                ],
              }),
            },
          },
        },
      }),
    );
    expect(nestedOrder.diagnostics).toEqual([]);
  });

  it('ignores empty arrays, preexisting violations, and changed or renamed examples', () => {
    const before = doc({
      '/x': {
        get: {
          responses: {
            '200': response(true, { values: [1, 1] }),
            '201': response(false, { values: [] }, 'empty'),
          },
        },
      },
    });
    const after = doc({
      '/x': {
        get: {
          responses: {
            '200': response(true, { values: [1, 1] }),
            '201': response(true, { values: [] }, 'empty'),
            '202': response(true, { values: [2, 2] }, 'new'),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_UNIQUE_VERSION,
      status: 'complete',
      diagnostics: [],
    });
    const changed = compare(
      doc({ '/x': { get: { responses: { '200': response(false, { values: [1, 2] }) } } } }),
      doc({ '/x': { get: { responses: { '200': response(true, { values: [1, 1] }) } } } }),
    );
    expect(changed.diagnostics).toEqual([]);
  });

  it('returns inconclusive for cyclic and oversized inputs', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(compare(cyclic, doc({}))).toEqual(inconclusive);
    expect(
      compare(
        doc({
          '/x': { get: { responses: { '200': response(false, { values: ['x'.repeat(513)] }) } } },
        }),
        doc({}),
      ),
    ).toEqual(inconclusive);
  });
});
