import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PARAMETER_EXAMPLE_BOUNDS_VERSION,
  compareOpenApiParameterExampleBounds,
} from '../src/openapi-parameter-example-bounds.js';

const doc = (paths: unknown, openapi = '3.1.0') => ({ openapi, info: {}, paths });
const parameter = (name: string, example: unknown, schema: unknown) => ({
  name,
  in: 'query',
  example,
  schema,
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiParameterExampleBounds(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_PARAMETER_EXAMPLE_BOUNDS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI query parameter example bounds', () => {
  it('reports changed inclusive and exclusive bounds crossed by a retained unchanged example', () => {
    expect(
      compare(
        doc({
          '/items': {
            get: {
              parameters: [
                parameter('low', 2, { type: 'integer', minimum: 1 }),
                parameter('high', 8.5, { type: 'number', maximum: 9 }),
                parameter('exclusive', 3, { type: 'number', exclusiveMinimum: 2 }),
              ],
            },
          },
        }),
        doc({
          '/items': {
            get: {
              parameters: [
                parameter('low', 2, { type: 'integer', minimum: 2 }),
                parameter('high', 8.5, { type: 'number', maximum: 8 }),
                parameter('exclusive', 3, { type: 'number', exclusiveMinimum: 3 }),
              ],
            },
          },
        }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'parameter-example-out-of-bounds',
          path: '/items',
          method: 'get',
          parameter: { name: 'exclusive', in: 'query' },
          keyword: 'exclusiveMinimum',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'parameter-example-out-of-bounds',
          path: '/items',
          method: 'get',
          parameter: { name: 'high', in: 'query' },
          keyword: 'maximum',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('uses effective path and operation declarations, including removal of an override', () => {
    expect(
      compare(
        doc({
          '/items': {
            parameters: [parameter('q', -0.5, { type: 'number', minimum: -1 })],
            get: { parameters: [parameter('q', -0.5, { type: 'number', minimum: -2 })] },
            post: {},
          },
        }),
        doc({
          '/items': {
            parameters: [parameter('q', -0.5, { type: 'number', minimum: 0 })],
            get: {},
            post: {},
          },
        }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'parameter-example-out-of-bounds',
        path: '/items',
        method: 'get',
        parameter: { name: 'q', in: 'query' },
        keyword: 'minimum',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'parameter-example-out-of-bounds',
        path: '/items',
        method: 'post',
        parameter: { name: 'q', in: 'query' },
        keyword: 'minimum',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('handles negative values, zero, unchanged or non-crossing examples, and sibling methods independently', () => {
    const before = doc({
      '/n': {
        get: { parameters: [parameter('q', -3, { type: 'number', minimum: -4 })] },
        post: { parameters: [parameter('q', 0, { type: 'number', maximum: 1 })] },
      },
    });
    const after = doc({
      '/n': {
        get: { parameters: [parameter('q', -3, { type: 'number', minimum: -2 })] },
        post: { parameters: [parameter('q', 0, { type: 'number', maximum: -1 })] },
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { method: 'get', keyword: 'minimum' },
      { method: 'post', keyword: 'maximum' },
    ]);
    expect(
      compare(
        doc({ '/n': { get: { parameters: [parameter('q', 4, { type: 'number', maximum: 5 })] } } }),
        doc({ '/n': { get: { parameters: [parameter('q', 4, { type: 'number', maximum: 4 })] } } }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('does not report changed example values, added/removed parameters or removed operations', () => {
    expect(
      compare(
        doc({ '/n': { get: { parameters: [parameter('q', 2, { type: 'number', minimum: 1 })] } } }),
        doc({ '/n': { get: { parameters: [parameter('q', 0, { type: 'number', minimum: 1 })] } } }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('returns inconclusive for unsupported versions, references, and incompatible numeric forms', () => {
    const good = doc({ '/n': { get: {} } });
    const cases = [
      doc({ '/n': { get: {} } }, '3.0.3'),
      doc({ '/n': { get: { parameters: [{ $ref: '#/components/parameters/Q' }] } } }),
      doc({ '/n': { get: { parameters: [parameter('q', 2, { type: 'number', minimum: '1' })] } } }),
      doc({ '/n': { get: { parameters: [parameter('q', '2', { type: 'number', minimum: 1 })] } } }),
      doc({
        '/n': {
          get: { parameters: [parameter('q', 2, { type: 'number', exclusiveMinimum: true })] },
        },
      }),
      doc({
        '/n': { get: { parameters: [parameter('q', 2, { $ref: '#/components/schemas/Q' })] } },
      }),
    ];
    for (const candidate of cases) {
      expect(compare(good, candidate)).toEqual(inconclusive);
      expect(compare(candidate, good)).toEqual(inconclusive);
    }
    expect(
      compare(
        doc({ '/n': { get: { parameters: [parameter('q', 2, { type: 'number', minimum: 1 })] } } }),
        doc({
          '/n': { get: { parameters: [parameter('q', 2, { type: 'integer', minimum: 1 })] } },
        }),
      ),
    ).toEqual(inconclusive);
  });
});
