import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
  compareOpenApiPathArraySerialization,
} from '../src/openapi-path-array-serialization.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const pathArrayParam = (
  name: string,
  options: {
    style?: unknown;
    explode?: unknown;
    itemType?: string;
    required?: boolean;
  } = {},
) => ({
  name,
  in: 'path',
  required: options.required ?? true,
  ...(options.style !== undefined ? { style: options.style } : {}),
  ...(options.explode !== undefined ? { explode: options.explode } : {}),
  schema: { type: 'array', items: { type: options.itemType ?? 'string' } },
});

const compare = (before: unknown, after: unknown) =>
  compareOpenApiPathArraySerialization(before, after);

describe('offline OpenAPI path array serialization comparison', () => {
  it('treats omitted simple style and explode defaults as equivalent to explicit defaults', () => {
    const implicit = doc({
      '/items/{ids}': { get: { parameters: [pathArrayParam('ids')] } },
    });
    const explicitSimple = doc({
      '/items/{ids}': { get: { parameters: [pathArrayParam('ids', { style: 'simple' })] } },
    });
    const explicitExplodeFalse = doc({
      '/items/{ids}': { get: { parameters: [pathArrayParam('ids', { explode: false })] } },
    });
    const explicitBoth = doc({
      '/items/{ids}': {
        get: { parameters: [pathArrayParam('ids', { style: 'simple', explode: false })] },
      },
    });
    for (const candidate of [explicitSimple, explicitExplodeFalse, explicitBoth]) {
      expect(compare(implicit, candidate)).toEqual({
        validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
        status: 'complete',
        diagnostics: [],
      });
      expect(compare(candidate, implicit)).toEqual({
        validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
        status: 'complete',
        diagnostics: [],
      });
    }
  });

  it('treats simple explode true and false as encoding-equivalent for arrays', () => {
    const implicit = doc({
      '/items/{ids}': { get: { parameters: [pathArrayParam('ids')] } },
    });
    const simpleExplodeFalse = doc({
      '/items/{ids}': {
        get: { parameters: [pathArrayParam('ids', { style: 'simple', explode: false })] },
      },
    });
    const simpleExplodeTrue = doc({
      '/items/{ids}': {
        get: { parameters: [pathArrayParam('ids', { style: 'simple', explode: true })] },
      },
    });
    const implicitExplodeTrue = doc({
      '/items/{ids}': {
        get: { parameters: [pathArrayParam('ids', { explode: true })] },
      },
    });
    for (const left of [implicit, simpleExplodeFalse]) {
      for (const right of [simpleExplodeTrue, implicitExplodeTrue]) {
        expect(compare(left, right)).toEqual({
          validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
          status: 'complete',
          diagnostics: [],
        });
        expect(compare(right, left)).toEqual({
          validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
          status: 'complete',
          diagnostics: [],
        });
      }
    }
  });

  it('flags matrix explode changes between single comma-separated and repeated keys', () => {
    const singleKey = doc({
      '/items/{ids}': {
        get: { parameters: [pathArrayParam('ids', { style: 'matrix' })] },
      },
    });
    const explicitFalse = doc({
      '/items/{ids}': {
        get: { parameters: [pathArrayParam('ids', { style: 'matrix', explode: false })] },
      },
    });
    const repeatedKeys = doc({
      '/items/{ids}': {
        get: { parameters: [pathArrayParam('ids', { style: 'matrix', explode: true })] },
      },
    });
    expect(compare(singleKey, explicitFalse)).toEqual({
      validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
      status: 'complete',
      diagnostics: [],
    });
    expect(compare(singleKey, repeatedKeys)).toEqual({
      validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-path-array-serialization',
          path: '/items/{ids}',
          method: 'get',
          parameter: { name: 'ids', in: 'path' },
          before: { style: 'matrix', explode: false },
          after: { style: 'matrix', explode: true },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('flags label explode changes between comma and dot separators', () => {
    const commaSeparated = doc({
      '/items/{ids}': {
        get: { parameters: [pathArrayParam('ids', { style: 'label' })] },
      },
    });
    const explicitFalse = doc({
      '/items/{ids}': {
        get: { parameters: [pathArrayParam('ids', { style: 'label', explode: false })] },
      },
    });
    const dotSeparated = doc({
      '/items/{ids}': {
        get: { parameters: [pathArrayParam('ids', { style: 'label', explode: true })] },
      },
    });
    expect(compare(commaSeparated, explicitFalse)).toEqual({
      validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
      status: 'complete',
      diagnostics: [],
    });
    expect(compare(commaSeparated, dotSeparated)).toEqual({
      validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-path-array-serialization',
          path: '/items/{ids}',
          method: 'get',
          parameter: { name: 'ids', in: 'path' },
          before: { style: 'label', explode: false },
          after: { style: 'label', explode: true },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('distinguishes simple, label and matrix style changes without request samples', () => {
    const before = doc({
      '/items/{ids}': {
        get: { parameters: [pathArrayParam('ids', { style: 'label' })] },
      },
    });
    const after = doc({
      '/items/{ids}': {
        get: { parameters: [pathArrayParam('ids', { style: 'matrix' })] },
      },
    });
    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-path-array-serialization',
          path: '/items/{ids}',
          method: 'get',
          parameter: { name: 'ids', in: 'path' },
          before: { style: 'label', explode: false },
          after: { style: 'matrix', explode: false },
          evidenceLevel: 'static_tool',
        },
      ],
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('blue');
    expect(serialized).not.toContain('sample');
    expect(serialized).not.toContain('example');
  });

  it('respects operation overrides alongside an unaffected sibling operation', () => {
    const before = doc({
      '/items/{ids}': {
        parameters: [pathArrayParam('ids', { style: 'simple' })],
        get: {
          parameters: [pathArrayParam('ids', { style: 'matrix', explode: false })],
        },
        delete: {},
      },
    });
    const after = doc({
      '/items/{ids}': {
        parameters: [pathArrayParam('ids', { style: 'simple' })],
        get: {
          parameters: [pathArrayParam('ids', { style: 'matrix', explode: true })],
        },
        delete: {},
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-path-array-serialization',
          path: '/items/{ids}',
          method: 'get',
          parameter: { name: 'ids', in: 'path' },
          before: { style: 'matrix', explode: false },
          after: { style: 'matrix', explode: true },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports path-level changes on an inheriting sibling while keeping an overriding operation quiet', () => {
    const before = doc({
      '/items/{ids}': {
        parameters: [pathArrayParam('ids')],
        get: {
          parameters: [pathArrayParam('ids', { style: 'label', explode: true })],
        },
        post: {},
      },
    });
    const after = doc({
      '/items/{ids}': {
        parameters: [pathArrayParam('ids', { style: 'label' })],
        get: {
          parameters: [pathArrayParam('ids', { style: 'label', explode: true })],
        },
        post: {},
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-path-array-serialization',
          path: '/items/{ids}',
          method: 'post',
          parameter: { name: 'ids', in: 'path' },
          before: { style: 'simple', explode: false },
          after: { style: 'label', explode: false },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('returns a diagnostic when an operation drops its override and inherits a different path style', () => {
    const before = doc({
      '/items/{ids}': {
        parameters: [pathArrayParam('ids')],
        get: {
          parameters: [pathArrayParam('ids', { style: 'matrix', explode: true })],
        },
      },
    });
    const after = doc({
      '/items/{ids}': {
        parameters: [pathArrayParam('ids')],
        get: {},
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-path-array-serialization',
          path: '/items/{ids}',
          method: 'get',
          parameter: { name: 'ids', in: 'path' },
          before: { style: 'matrix', explode: true },
          after: { style: 'simple', explode: false },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('treats path parameter names as case-sensitive and ignores unmatched operations or parameters', () => {
    const before = doc({
      '/removed/{ids}': { delete: { parameters: [pathArrayParam('ids')] } },
      '/items/{ids}/{Ids}': {
        get: {
          parameters: [
            pathArrayParam('ids'),
            pathArrayParam('Ids', { itemType: 'integer' }),
            pathArrayParam('dropped'),
          ],
        },
      },
    });
    const after = doc({
      '/items/{ids}/{Ids}': {
        get: {
          parameters: [
            pathArrayParam('ids', { style: 'simple', explode: true }),
            pathArrayParam('Ids', { style: 'label', explode: true, itemType: 'integer' }),
            pathArrayParam('added', { style: 'matrix' }),
          ],
        },
        post: { parameters: [pathArrayParam('extra')] },
      },
      '/new/{ids}': { get: { parameters: [pathArrayParam('ids')] } },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-path-array-serialization',
          path: '/items/{ids}/{Ids}',
          method: 'get',
          parameter: { name: 'Ids', in: 'path' },
          before: { style: 'simple', explode: false },
          after: { style: 'label', explode: true },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('returns inconclusive for duplicate declarations, external references and unsupported schemas or styles', () => {
    const valid = doc({
      '/items/{ids}': { get: { parameters: [pathArrayParam('ids')] } },
    });
    const inconclusiveCases = [
      doc({
        '/items/{ids}': {
          get: { parameters: [pathArrayParam('ids'), pathArrayParam('ids')] },
        },
      }),
      doc({
        '/items/{ids}': {
          parameters: [pathArrayParam('ids'), pathArrayParam('ids', { style: 'label' })],
          get: {},
        },
      }),
      doc({
        '/items/{ids}': {
          get: { parameters: [{ $ref: 'https://example.com/params.json#/ids' }] },
        },
      }),
      doc({
        '/items/{ids}': {
          get: { parameters: [{ $ref: './common.yaml#/components/parameters/Ids' }] },
        },
      }),
      doc({
        '/items/{ids}': {
          get: {
            parameters: [
              {
                name: 'ids',
                in: 'path',
                required: true,
                schema: { $ref: 'https://example.com/schemas.json#/Ids' },
              },
            ],
          },
        },
      }),
      doc({
        '/items/{ids}': {
          get: {
            parameters: [
              {
                name: 'ids',
                in: 'path',
                required: true,
                schema: { type: 'array', items: { $ref: '#/components/schemas/Id' } },
              },
            ],
          },
        },
      }),
      doc({
        '/items/{ids}': { $ref: 'https://example.com/paths.json#/items' },
      }),
      doc({
        '/items/{ids}': {
          get: { parameters: [pathArrayParam('ids', { style: 'form' })] },
        },
      }),
      doc({
        '/items/{ids}': {
          get: { parameters: [pathArrayParam('ids', { style: 'spaceDelimited' })] },
        },
      }),
      doc({
        '/items/{ids}': {
          get: { parameters: [pathArrayParam('ids', { style: 'pipeDelimited' })] },
        },
      }),
      doc({
        '/items/{ids}': {
          get: { parameters: [pathArrayParam('ids', { style: 'deepObject' })] },
        },
      }),
      doc({
        '/items/{ids}': {
          get: { parameters: [pathArrayParam('ids', { required: false })] },
        },
      }),
      doc({
        '/items/{ids}': {
          get: {
            parameters: [{ name: 'ids', in: 'path', required: true, schema: { type: 'string' } }],
          },
        },
      }),
      doc({
        '/items/{ids}': {
          get: {
            parameters: [
              {
                name: 'ids',
                in: 'path',
                required: true,
                schema: {
                  type: 'array',
                  items: { type: 'array', items: { type: 'string' } },
                },
              },
            ],
          },
        },
      }),
      doc({
        '/items/{ids}': {
          get: {
            parameters: [
              {
                name: 'ids',
                in: 'path',
                required: true,
                schema: { type: 'array', items: { type: 'string' }, minItems: 1 },
              },
            ],
          },
        },
      }),
      doc({
        '/items/{ids}': {
          get: {
            parameters: [
              {
                name: 'ids',
                in: 'path',
                required: true,
                content: { 'application/json': { schema: { type: 'array' } } },
              },
            ],
          },
        },
      }),
    ];
    for (const candidate of inconclusiveCases) {
      expect(compare(valid, candidate)).toEqual({
        validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(candidate, valid)).toEqual({
        validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
    const queryArray = doc({
      '/items/{ids}': {
        get: {
          parameters: [
            {
              name: 'ids',
              in: 'query',
              schema: { type: 'array', items: { type: 'string' } },
            },
          ],
        },
      },
    });
    expect(compare(queryArray, queryArray)).toEqual({
      validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('ignores reserved headers while comparing path arrays', () => {
    const before = doc({
      '/items/{ids}': {
        get: {
          parameters: [
            { name: 'Authorization', in: 'header', schema: { $ref: '#/components/schemas/Auth' } },
            pathArrayParam('ids'),
          ],
        },
      },
    });
    const after = doc({
      '/items/{ids}': {
        get: {
          parameters: [
            { name: 'authorization', in: 'header', schema: { type: 'string' } },
            pathArrayParam('ids', { style: 'matrix', explode: true }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-path-array-serialization',
          path: '/items/{ids}',
          method: 'get',
          parameter: { name: 'ids', in: 'path' },
          before: { style: 'simple', explode: false },
          after: { style: 'matrix', explode: true },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('emits diagnostics in deterministic order and does not mutate inputs', () => {
    const beforeA = doc({
      '/z/{b}/{a}': {
        post: { parameters: [pathArrayParam('b'), pathArrayParam('a')] },
        get: { parameters: [pathArrayParam('k')] },
      },
      '/a/{p}': {
        get: { parameters: [pathArrayParam('p')] },
      },
    });
    const beforeB = doc({
      '/a/{p}': {
        get: { parameters: [pathArrayParam('p')] },
      },
      '/z/{b}/{a}': {
        get: { parameters: [pathArrayParam('k')] },
        post: { parameters: [pathArrayParam('a'), pathArrayParam('b')] },
      },
    });
    const after = doc({
      '/a/{p}': { get: { parameters: [pathArrayParam('p', { style: 'label' })] } },
      '/z/{b}/{a}': {
        get: { parameters: [pathArrayParam('k', { style: 'matrix', explode: true })] },
        post: {
          parameters: [
            pathArrayParam('a', { style: 'label', explode: true }),
            pathArrayParam('b', { style: 'matrix' }),
          ],
        },
      },
    });
    const snapshot = structuredClone(beforeA);
    const resultA = compare(beforeA, after);
    const resultB = compare(beforeB, after);
    expect(resultA).toEqual(resultB);
    expect(resultA.diagnostics).toEqual([
      {
        code: 'changed-path-array-serialization',
        path: '/a/{p}',
        method: 'get',
        parameter: { name: 'p', in: 'path' },
        before: { style: 'simple', explode: false },
        after: { style: 'label', explode: false },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-path-array-serialization',
        path: '/z/{b}/{a}',
        method: 'get',
        parameter: { name: 'k', in: 'path' },
        before: { style: 'simple', explode: false },
        after: { style: 'matrix', explode: true },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-path-array-serialization',
        path: '/z/{b}/{a}',
        method: 'post',
        parameter: { name: 'a', in: 'path' },
        before: { style: 'simple', explode: false },
        after: { style: 'label', explode: true },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-path-array-serialization',
        path: '/z/{b}/{a}',
        method: 'post',
        parameter: { name: 'b', in: 'path' },
        before: { style: 'simple', explode: false },
        after: { style: 'matrix', explode: false },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(beforeA).toEqual(snapshot);
  });

  it('bounds inputs, rejects cycles and non-JSON graphs, and never echoes sensitive data', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
    expect(() =>
      compare(
        doc(Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`/p${i}`, {}]))),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');
    expect(
      JSON.stringify(
        compare(doc({ '/a/{ids}': { get: {} } }), {
          openapi: '3.0.3',
          paths: {},
          secret: 'sensitive data',
        }),
      ),
    ).not.toContain('sensitive data');
  });

  it('supports OpenAPI 3.1 documents', () => {
    const before = doc(
      { '/items/{ids}': { get: { parameters: [pathArrayParam('ids')] } } },
      '3.1.0',
    );
    const after = doc(
      {
        '/items/{ids}': {
          get: { parameters: [pathArrayParam('ids', { style: 'matrix', explode: true })] },
        },
      },
      '3.1.0',
    );
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-path-array-serialization',
          path: '/items/{ids}',
          method: 'get',
          parameter: { name: 'ids', in: 'path' },
          before: { style: 'simple', explode: false },
          after: { style: 'matrix', explode: true },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });
});
