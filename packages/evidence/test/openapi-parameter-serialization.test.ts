import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PARAMETER_SERIALIZATION_VERSION,
  compareOpenApiParameterSerialization,
} from '../src/openapi-parameter-serialization.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const queryArrayParam = (
  name: string,
  options: {
    style?: unknown;
    explode?: unknown;
    itemType?: string;
    required?: boolean;
  } = {},
) => ({
  name,
  in: 'query',
  ...(options.required !== undefined ? { required: options.required } : {}),
  ...(options.style !== undefined ? { style: options.style } : {}),
  ...(options.explode !== undefined ? { explode: options.explode } : {}),
  schema: { type: 'array', items: { type: options.itemType ?? 'string' } },
});

const compare = (before: unknown, after: unknown) =>
  compareOpenApiParameterSerialization(before, after);

describe('offline OpenAPI parameter serialization comparison', () => {
  it('treats implicit form style and explode default as equivalent to explicit settings', () => {
    const implicit = doc({
      '/items': { get: { parameters: [queryArrayParam('tags')] } },
    });
    const explicitForm = doc({
      '/items': { get: { parameters: [queryArrayParam('tags', { style: 'form' })] } },
    });
    const explicitExplode = doc({
      '/items': { get: { parameters: [queryArrayParam('tags', { explode: true })] } },
    });
    const explicitBoth = doc({
      '/items': {
        get: { parameters: [queryArrayParam('tags', { style: 'form', explode: true })] },
      },
    });
    for (const candidate of [explicitForm, explicitExplode, explicitBoth]) {
      expect(compare(implicit, candidate)).toEqual({
        validatorVersion: OPENAPI_PARAMETER_SERIALIZATION_VERSION,
        status: 'complete',
        diagnostics: [],
      });
      expect(compare(candidate, implicit)).toEqual({
        validatorVersion: OPENAPI_PARAMETER_SERIALIZATION_VERSION,
        status: 'complete',
        diagnostics: [],
      });
    }
  });

  it('treats implicit explode false for spaceDelimited and pipeDelimited as equivalent to explicit false', () => {
    for (const style of ['spaceDelimited', 'pipeDelimited'] as const) {
      const implicit = doc({
        '/items': { get: { parameters: [queryArrayParam('tags', { style })] } },
      });
      const explicit = doc({
        '/items': { get: { parameters: [queryArrayParam('tags', { style, explode: false })] } },
      });
      expect(compare(implicit, explicit)).toEqual({
        validatorVersion: OPENAPI_PARAMETER_SERIALIZATION_VERSION,
        status: 'complete',
        diagnostics: [],
      });
    }
  });

  it('reports form versus spaceDelimited changes with old and new effective settings', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [queryArrayParam('tags')],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [queryArrayParam('tags', { style: 'spaceDelimited' })],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_SERIALIZATION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-parameter-serialization',
          path: '/items',
          method: 'get',
          parameter: { name: 'tags', in: 'query' },
          before: { style: 'form', explode: true },
          after: { style: 'spaceDelimited', explode: false },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports explicit explode false versus implicit form true', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [queryArrayParam('ids', { itemType: 'integer' })],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [queryArrayParam('ids', { explode: false, itemType: 'integer' })],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_SERIALIZATION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-parameter-serialization',
          path: '/items',
          method: 'get',
          parameter: { name: 'ids', in: 'query' },
          before: { style: 'form', explode: true },
          after: { style: 'form', explode: false },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('resolves inherited path declarations and operation-level overrides', () => {
    const before = doc({
      '/items': {
        parameters: [queryArrayParam('tags')],
        get: {
          parameters: [queryArrayParam('tags', { style: 'pipeDelimited' })],
        },
        post: {},
      },
    });
    const after = doc({
      '/items': {
        parameters: [queryArrayParam('tags', { style: 'spaceDelimited' })],
        get: {
          parameters: [queryArrayParam('tags', { style: 'pipeDelimited', explode: false })],
        },
        post: {},
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_SERIALIZATION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-parameter-serialization',
          path: '/items',
          method: 'post',
          parameter: { name: 'tags', in: 'query' },
          before: { style: 'form', explode: true },
          after: { style: 'spaceDelimited', explode: false },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports a change when an operation removes its override and inherits a different path setting', () => {
    const before = doc({
      '/items': {
        parameters: [queryArrayParam('tags')],
        get: {
          parameters: [queryArrayParam('tags', { style: 'spaceDelimited' })],
        },
      },
    });
    const after = doc({
      '/items': {
        parameters: [queryArrayParam('tags')],
        get: {},
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_SERIALIZATION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-parameter-serialization',
          path: '/items',
          method: 'get',
          parameter: { name: 'tags', in: 'query' },
          before: { style: 'spaceDelimited', explode: false },
          after: { style: 'form', explode: true },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('treats query parameter names as case-sensitive', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [queryArrayParam('tags'), queryArrayParam('Tags')],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            queryArrayParam('tags', { style: 'form', explode: true }),
            queryArrayParam('Tags', { style: 'spaceDelimited' }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_SERIALIZATION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-parameter-serialization',
          path: '/items',
          method: 'get',
          parameter: { name: 'Tags', in: 'query' },
          before: { style: 'form', explode: true },
          after: { style: 'spaceDelimited', explode: false },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('compares retained parameters on matched operations only', () => {
    const before = doc({
      '/removed': { delete: { parameters: [queryArrayParam('old')] } },
      '/items': {
        get: {
          parameters: [queryArrayParam('dropped'), queryArrayParam('tags', { required: false })],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            queryArrayParam('tags', { required: true }),
            queryArrayParam('added', { style: 'spaceDelimited' }),
          ],
        },
        post: { parameters: [queryArrayParam('extra')] },
      },
      '/new': { get: { parameters: [queryArrayParam('filter')] } },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_SERIALIZATION_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('returns inconclusive for unsupported styles, duplicate parameters and reference objects', () => {
    const valid = doc({
      '/items': { get: { parameters: [queryArrayParam('tags')] } },
    });
    const inconclusiveCases = [
      doc({
        '/items': {
          get: { parameters: [queryArrayParam('tags', { style: 'deepObject' })] },
        },
      }),
      doc({
        '/items': {
          get: { parameters: [queryArrayParam('tags', { style: 'simple' })] },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [queryArrayParam('tags', { style: 'spaceDelimited', explode: true })],
          },
        },
      }),
      doc({
        '/items': {
          get: { parameters: [queryArrayParam('tags', { style: 'pipeDelimited', explode: true })] },
        },
      }),
      doc({
        '/items': {
          get: { parameters: [queryArrayParam('tags'), queryArrayParam('tags')] },
        },
      }),
      doc({
        '/items': {
          get: { parameters: [{ $ref: '#/components/parameters/Tags' }] },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              { name: 'tags', in: 'query', schema: { $ref: '#/components/schemas/Tags' } },
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              {
                name: 'tags',
                in: 'query',
                schema: { type: 'array', items: { $ref: '#/components/schemas/Tag' } },
              },
            ],
          },
        },
      }),
      doc({
        '/items': { $ref: '#/components/pathItems/Items' },
      }),
      doc({
        '/items': {
          get: {
            parameters: [{ name: 'tags', in: 'query', schema: { type: 'string' } }],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              {
                name: 'tags',
                in: 'query',
                content: { 'application/json': { schema: { type: 'array' } } },
              },
            ],
          },
        },
      }),
    ];
    for (const candidate of inconclusiveCases) {
      expect(compare(valid, candidate)).toEqual({
        validatorVersion: OPENAPI_PARAMETER_SERIALIZATION_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(candidate, valid)).toEqual({
        validatorVersion: OPENAPI_PARAMETER_SERIALIZATION_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
    const headerArray = doc({
      '/items': {
        get: {
          parameters: [
            {
              name: 'tags',
              in: 'header',
              schema: { type: 'array', items: { type: 'string' } },
            },
          ],
        },
      },
    });
    expect(compare(headerArray, headerArray)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_SERIALIZATION_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('ignores reserved headers while still comparing same-name query arrays', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            { name: 'Authorization', in: 'header', schema: { $ref: '#/components/schemas/Auth' } },
            queryArrayParam('Authorization'),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            { name: 'authorization', in: 'header', schema: { type: 'string' } },
            queryArrayParam('Authorization', { style: 'pipeDelimited' }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_SERIALIZATION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-parameter-serialization',
          path: '/items',
          method: 'get',
          parameter: { name: 'Authorization', in: 'query' },
          before: { style: 'form', explode: true },
          after: { style: 'pipeDelimited', explode: false },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('emits diagnostics in deterministic order and does not mutate inputs', () => {
    const beforeA = doc({
      '/z': {
        post: { parameters: [queryArrayParam('b'), queryArrayParam('a')] },
        get: { parameters: [queryArrayParam('k')] },
      },
      '/a': {
        get: { parameters: [queryArrayParam('p')] },
      },
    });
    const beforeB = doc({
      '/a': {
        get: { parameters: [queryArrayParam('p')] },
      },
      '/z': {
        get: { parameters: [queryArrayParam('k')] },
        post: { parameters: [queryArrayParam('a'), queryArrayParam('b')] },
      },
    });
    const after = doc({
      '/a': { get: { parameters: [queryArrayParam('p', { explode: false })] } },
      '/z': {
        get: { parameters: [queryArrayParam('k', { style: 'spaceDelimited' })] },
        post: {
          parameters: [
            queryArrayParam('a', { style: 'pipeDelimited' }),
            queryArrayParam('b', { explode: false }),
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
        code: 'changed-parameter-serialization',
        path: '/a',
        method: 'get',
        parameter: { name: 'p', in: 'query' },
        before: { style: 'form', explode: true },
        after: { style: 'form', explode: false },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-parameter-serialization',
        path: '/z',
        method: 'get',
        parameter: { name: 'k', in: 'query' },
        before: { style: 'form', explode: true },
        after: { style: 'spaceDelimited', explode: false },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-parameter-serialization',
        path: '/z',
        method: 'post',
        parameter: { name: 'a', in: 'query' },
        before: { style: 'form', explode: true },
        after: { style: 'pipeDelimited', explode: false },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-parameter-serialization',
        path: '/z',
        method: 'post',
        parameter: { name: 'b', in: 'query' },
        before: { style: 'form', explode: true },
        after: { style: 'form', explode: false },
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
        compare(doc({ '/a': { get: {} } }), {
          openapi: '3.0.3',
          paths: {},
          secret: 'sensitive data',
        }),
      ),
    ).not.toContain('sensitive data');
  });

  it('supports OpenAPI 3.1 documents', () => {
    const before = doc({ '/items': { get: { parameters: [queryArrayParam('tags')] } } }, '3.1.0');
    const after = doc(
      {
        '/items': {
          get: { parameters: [queryArrayParam('tags', { style: 'spaceDelimited' })] },
        },
      },
      '3.1.0',
    );
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_SERIALIZATION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-parameter-serialization',
          path: '/items',
          method: 'get',
          parameter: { name: 'tags', in: 'query' },
          before: { style: 'form', explode: true },
          after: { style: 'spaceDelimited', explode: false },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });
});
