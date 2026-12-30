import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PARAMETER_ENUMS_VERSION,
  compareOpenApiParameterEnums,
} from '../src/openapi-parameter-enums.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const enumParam = (name: string, values: string[], where = 'query', required?: boolean) => ({
  name,
  in: where,
  ...(required !== undefined ? { required } : {}),
  schema: { type: 'string', enum: values },
});

const compare = (before: unknown, after: unknown) => compareOpenApiParameterEnums(before, after);

describe('offline OpenAPI parameter enum narrowing', () => {
  it('returns complete with no diagnostics for reordered and expanded enums', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [enumParam('status', ['open', 'closed', 'pending'])],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [enumParam('status', ['pending', 'archived', 'open', 'closed'])],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports removed values in sorted order for a partial removal on a retained parameter', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [enumParam('status', ['zeta', 'open', 'alpha', 'closed'])],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [enumParam('status', ['open', 'closed'])],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'narrowed-parameter-enum',
          path: '/items',
          method: 'get',
          parameter: { name: 'status', in: 'query' },
          removedValues: ['alpha', 'zeta'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('respects path-level inheritance and operation-level overrides', () => {
    const before = doc({
      '/items': {
        parameters: [enumParam('mode', ['fast', 'slow', 'safe'])],
        get: {
          parameters: [enumParam('mode', ['fast', 'safe'])],
        },
        post: {},
      },
    });
    const after = doc({
      '/items': {
        parameters: [enumParam('mode', ['fast', 'safe'])],
        get: {
          parameters: [enumParam('mode', ['fast', 'safe', 'turbo'])],
        },
        post: {},
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'narrowed-parameter-enum',
          path: '/items',
          method: 'post',
          parameter: { name: 'mode', in: 'query' },
          removedValues: ['slow'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('matches names by location: case-insensitive for headers, case-sensitive for query', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            enumParam('X-Mode', ['v1', 'v2'], 'header'),
            enumParam('mode', ['a', 'b'], 'query'),
            enumParam('Mode', ['x', 'y'], 'query'),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            enumParam('x-mode', ['v1'], 'header'),
            enumParam('mode', ['a', 'b'], 'query'),
            enumParam('Mode', ['x'], 'query'),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'narrowed-parameter-enum',
          path: '/items',
          method: 'get',
          parameter: { name: 'x-mode', in: 'header' },
          removedValues: ['v2'],
          evidenceLevel: 'static_tool',
        },
        {
          code: 'narrowed-parameter-enum',
          path: '/items',
          method: 'get',
          parameter: { name: 'Mode', in: 'query' },
          removedValues: ['y'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('distinguishes matching names in query and header locations', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            enumParam('format', ['json', 'xml'], 'query'),
            enumParam('format', ['compact', 'pretty'], 'header'),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            enumParam('format', ['json'], 'query'),
            enumParam('format', ['compact', 'pretty'], 'header'),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'narrowed-parameter-enum',
          path: '/items',
          method: 'get',
          parameter: { name: 'format', in: 'query' },
          removedValues: ['xml'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores reserved headers while comparing same-name query parameters', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            { name: 'Authorization', in: 'header', schema: { $ref: '#/components/schemas/Auth' } },
            enumParam('Authorization', ['bearer', 'basic'], 'query'),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            { name: 'authorization', in: 'header', schema: { type: 'string' } },
            enumParam('Authorization', ['bearer'], 'query'),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'narrowed-parameter-enum',
          path: '/items',
          method: 'get',
          parameter: { name: 'Authorization', in: 'query' },
          removedValues: ['basic'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('compares only matched operations and retained parameters, keeping new required parameters outside', () => {
    const before = doc({
      '/removed': { delete: { parameters: [enumParam('scope', ['one', 'two'])] } },
      '/items': {
        get: {
          parameters: [
            enumParam('dropped', ['a', 'b']),
            enumParam('status', ['open', 'closed'], 'query', false),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            enumParam('status', ['open', 'closed'], 'query', true),
            { name: 'tenant', in: 'query', required: true },
          ],
        },
        post: {
          parameters: [enumParam('kind', ['note'])],
        },
      },
      '/added': {
        get: { parameters: [enumParam('view', ['summary'])] },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('distinguishes unknown schemas from unchanged sets, including refs, duplicates and composition', () => {
    const valid = doc({
      '/items': { get: { parameters: [enumParam('status', ['open', 'closed'])] } },
    });
    const unknownCases = [
      doc({
        '/items': {
          get: {
            parameters: [
              { name: 'status', in: 'query', schema: { $ref: '#/components/schemas/S' } },
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [enumParam('status', ['open', 'open'])],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              {
                name: 'status',
                in: 'query',
                schema: { oneOf: [{ type: 'string', enum: ['open'] }] },
              },
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              {
                name: 'status',
                in: 'query',
                schema: { anyOf: [{ type: 'string', enum: ['open'] }] },
              },
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              {
                name: 'status',
                in: 'query',
                schema: { allOf: [{ type: 'string', enum: ['open', 'closed'] }] },
              },
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              {
                name: 'status',
                in: 'query',
                schema: { type: 'string', enum: ['open', 'closed'], not: { enum: ['closed'] } },
              },
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [{ name: 'status', in: 'query', schema: { enum: ['open', 'closed'] } }],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [{ name: 'status', in: 'query', schema: { type: 'string', enum: [] } }],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              { name: 'status', in: 'query', schema: { type: 'string', enum: ['open', 1] } },
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [{ name: 'status', in: 'query', schema: { type: 'string' } }],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [{ name: 'status', in: 'query' }],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              {
                name: 'status',
                in: 'query',
                schema: { type: 'string', enum: ['open', 'closed'], nullable: true },
              },
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [enumParam('status', ['open', 'closed'])],
            requestBody: {},
          },
        },
      }),
    ];
    for (const candidate of unknownCases) {
      expect(compare(valid, candidate)).toEqual({
        validatorVersion: OPENAPI_PARAMETER_ENUMS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(candidate, valid)).toEqual({
        validatorVersion: OPENAPI_PARAMETER_ENUMS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('produces stable ordering across reordered inputs and does not mutate inputs', () => {
    const beforeA = doc({
      '/z': {
        post: { parameters: [enumParam('b', ['1', '2']), enumParam('a', ['x', 'y'])] },
        get: { parameters: [enumParam('k', ['m', 'n'])] },
      },
      '/a': {
        get: { parameters: [enumParam('p', ['r', 'q'])] },
      },
    });
    const beforeB = doc({
      '/a': {
        get: { parameters: [enumParam('p', ['q', 'r'])] },
      },
      '/z': {
        get: { parameters: [enumParam('k', ['n', 'm'])] },
        post: { parameters: [enumParam('a', ['y', 'x']), enumParam('b', ['2', '1'])] },
      },
    });
    const after = doc({
      '/a': { get: { parameters: [enumParam('p', ['r'])] } },
      '/z': {
        get: { parameters: [enumParam('k', ['n'])] },
        post: { parameters: [enumParam('a', ['x']), enumParam('b', ['2'])] },
      },
    });
    const snapshot = structuredClone(beforeA);
    const resultA = compare(beforeA, after);
    const resultB = compare(beforeB, after);
    expect(resultA).toEqual(resultB);
    expect(resultA.diagnostics).toEqual([
      {
        code: 'narrowed-parameter-enum',
        path: '/a',
        method: 'get',
        parameter: { name: 'p', in: 'query' },
        removedValues: ['q'],
        evidenceLevel: 'static_tool',
      },
      {
        code: 'narrowed-parameter-enum',
        path: '/z',
        method: 'get',
        parameter: { name: 'k', in: 'query' },
        removedValues: ['m'],
        evidenceLevel: 'static_tool',
      },
      {
        code: 'narrowed-parameter-enum',
        path: '/z',
        method: 'post',
        parameter: { name: 'a', in: 'query' },
        removedValues: ['y'],
        evidenceLevel: 'static_tool',
      },
      {
        code: 'narrowed-parameter-enum',
        path: '/z',
        method: 'post',
        parameter: { name: 'b', in: 'query' },
        removedValues: ['1'],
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
    const before = doc(
      { '/items': { get: { parameters: [enumParam('tier', ['free', 'pro'], 'cookie')] } } },
      '3.1.0',
    );
    const after = doc(
      { '/items': { get: { parameters: [enumParam('tier', ['pro'], 'cookie')] } } },
      '3.1.0',
    );
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'narrowed-parameter-enum',
          path: '/items',
          method: 'get',
          parameter: { name: 'tier', in: 'cookie' },
          removedValues: ['free'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });
});
