import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PARAMETER_BOUNDS_VERSION,
  compareOpenApiParameterBounds,
} from '../src/openapi-parameter-bounds.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const param = (
  name: string,
  schema: Record<string, unknown>,
  where = 'query',
  required?: boolean,
) => ({
  name,
  in: where,
  ...(required !== undefined ? { required } : {}),
  schema,
});

const compare = (before: unknown, after: unknown) => compareOpenApiParameterBounds(before, after);

describe('offline OpenAPI parameter bound narrowing', () => {
  it('distinguishes newly imposed bounds from stricter existing bounds for numeric parameters', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            param('limit', { type: 'integer', maximum: 100 }),
            param('weight', { type: 'number', minimum: 0.5, maximum: 10.5 }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            param('limit', { type: 'integer', minimum: 1, maximum: 50 }),
            param('weight', { type: 'number', minimum: 1.5, maximum: 10.25 }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'narrowed-parameter-bound',
          path: '/items',
          method: 'get',
          parameter: { name: 'limit', in: 'query' },
          schemaType: 'integer',
          bound: 'minimum',
          change: 'added',
          previousBound: null,
          nextBound: 1,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'narrowed-parameter-bound',
          path: '/items',
          method: 'get',
          parameter: { name: 'limit', in: 'query' },
          schemaType: 'integer',
          bound: 'maximum',
          change: 'stricter',
          previousBound: 100,
          nextBound: 50,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'narrowed-parameter-bound',
          path: '/items',
          method: 'get',
          parameter: { name: 'weight', in: 'query' },
          schemaType: 'number',
          bound: 'minimum',
          change: 'stricter',
          previousBound: 0.5,
          nextBound: 1.5,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'narrowed-parameter-bound',
          path: '/items',
          method: 'get',
          parameter: { name: 'weight', in: 'query' },
          schemaType: 'number',
          bound: 'maximum',
          change: 'stricter',
          previousBound: 10.5,
          nextBound: 10.25,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('distinguishes newly imposed bounds from stricter existing bounds for string parameters', () => {
    const before = doc({
      '/search': {
        get: {
          parameters: [
            param('q', { type: 'string' }),
            param('tag', { type: 'string', minLength: 2, maxLength: 32 }),
          ],
        },
      },
    });
    const after = doc({
      '/search': {
        get: {
          parameters: [
            param('q', { type: 'string', minLength: 1, maxLength: 64 }),
            param('tag', { type: 'string', minLength: 3, maxLength: 16 }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'narrowed-parameter-bound',
          path: '/search',
          method: 'get',
          parameter: { name: 'q', in: 'query' },
          schemaType: 'string',
          bound: 'minLength',
          change: 'added',
          previousBound: null,
          nextBound: 1,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'narrowed-parameter-bound',
          path: '/search',
          method: 'get',
          parameter: { name: 'q', in: 'query' },
          schemaType: 'string',
          bound: 'maxLength',
          change: 'added',
          previousBound: null,
          nextBound: 64,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'narrowed-parameter-bound',
          path: '/search',
          method: 'get',
          parameter: { name: 'tag', in: 'query' },
          schemaType: 'string',
          bound: 'minLength',
          change: 'stricter',
          previousBound: 2,
          nextBound: 3,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'narrowed-parameter-bound',
          path: '/search',
          method: 'get',
          parameter: { name: 'tag', in: 'query' },
          schemaType: 'string',
          bound: 'maxLength',
          change: 'stricter',
          previousBound: 32,
          nextBound: 16,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores unchanged bounds and all widening including removed bounds', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            param('limit', { type: 'integer', minimum: 10, maximum: 50 }),
            param('offset', { type: 'integer', minimum: 0, maximum: 100 }),
            param('q', { type: 'string', minLength: 3, maxLength: 20 }),
            param('code', { type: 'string', minLength: 2, maxLength: 8 }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            param('limit', { type: 'integer', minimum: 1, maximum: 100 }),
            param('offset', { type: 'integer' }),
            param('q', { type: 'string', minLength: 1, maxLength: 40 }),
            param('code', { type: 'string', minLength: 2, maxLength: 8 }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('handles zero bounds accurately and normalizes negative zero', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            param('addMin', { type: 'integer' }),
            param('addMax', { type: 'number' }),
            param('tightMin', { type: 'integer', minimum: -5 }),
            param('tightMax', { type: 'number', maximum: 5 }),
            param('sameZero', { type: 'number', minimum: -0, maximum: 0 }),
            param('strMin', { type: 'string' }),
            param('strMax', { type: 'string', maxLength: 10 }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            param('addMin', { type: 'integer', minimum: 0 }),
            param('addMax', { type: 'number', maximum: 0 }),
            param('tightMin', { type: 'integer', minimum: 0 }),
            param('tightMax', { type: 'number', maximum: 0 }),
            param('sameZero', { type: 'number', minimum: 0, maximum: -0 }),
            param('strMin', { type: 'string', minLength: 0 }),
            param('strMax', { type: 'string', maxLength: 0 }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'narrowed-parameter-bound',
          path: '/items',
          method: 'get',
          parameter: { name: 'addMax', in: 'query' },
          schemaType: 'number',
          bound: 'maximum',
          change: 'added',
          previousBound: null,
          nextBound: 0,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'narrowed-parameter-bound',
          path: '/items',
          method: 'get',
          parameter: { name: 'addMin', in: 'query' },
          schemaType: 'integer',
          bound: 'minimum',
          change: 'added',
          previousBound: null,
          nextBound: 0,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'narrowed-parameter-bound',
          path: '/items',
          method: 'get',
          parameter: { name: 'strMax', in: 'query' },
          schemaType: 'string',
          bound: 'maxLength',
          change: 'stricter',
          previousBound: 10,
          nextBound: 0,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'narrowed-parameter-bound',
          path: '/items',
          method: 'get',
          parameter: { name: 'strMin', in: 'query' },
          schemaType: 'string',
          bound: 'minLength',
          change: 'added',
          previousBound: null,
          nextBound: 0,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'narrowed-parameter-bound',
          path: '/items',
          method: 'get',
          parameter: { name: 'tightMax', in: 'query' },
          schemaType: 'number',
          bound: 'maximum',
          change: 'stricter',
          previousBound: 5,
          nextBound: 0,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'narrowed-parameter-bound',
          path: '/items',
          method: 'get',
          parameter: { name: 'tightMin', in: 'query' },
          schemaType: 'integer',
          bound: 'minimum',
          change: 'stricter',
          previousBound: -5,
          nextBound: 0,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('respects path-level inheritance and operation-level overrides', () => {
    const before = doc({
      '/items': {
        parameters: [param('limit', { type: 'integer', maximum: 100 })],
        get: {
          parameters: [param('limit', { type: 'integer', maximum: 20 })],
        },
        post: {},
      },
    });
    const after = doc({
      '/items': {
        parameters: [param('limit', { type: 'integer', maximum: 50 })],
        get: {
          parameters: [param('limit', { type: 'integer', maximum: 30 })],
        },
        post: {},
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'narrowed-parameter-bound',
          path: '/items',
          method: 'post',
          parameter: { name: 'limit', in: 'query' },
          schemaType: 'integer',
          bound: 'maximum',
          change: 'stricter',
          previousBound: 100,
          nextBound: 50,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('matches headers case-insensitively and other locations case-sensitively', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            param('X-Retry-After', { type: 'integer', maximum: 60 }, 'header'),
            param('limit', { type: 'integer', maximum: 100 }, 'query'),
            param('Limit', { type: 'integer', maximum: 100 }, 'query'),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            param('x-retry-after', { type: 'integer', maximum: 30 }, 'header'),
            param('limit', { type: 'integer', maximum: 100 }, 'query'),
            param('Limit', { type: 'integer', maximum: 50 }, 'query'),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'narrowed-parameter-bound',
          path: '/items',
          method: 'get',
          parameter: { name: 'x-retry-after', in: 'header' },
          schemaType: 'integer',
          bound: 'maximum',
          change: 'stricter',
          previousBound: 60,
          nextBound: 30,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'narrowed-parameter-bound',
          path: '/items',
          method: 'get',
          parameter: { name: 'Limit', in: 'query' },
          schemaType: 'integer',
          bound: 'maximum',
          change: 'stricter',
          previousBound: 100,
          nextBound: 50,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('distinguishes same names in different locations and ignores reserved headers', () => {
    const before = doc({
      '/items/{id}': {
        get: {
          parameters: [
            param('id', { type: 'string', minLength: 1 }, 'path', true),
            param('id', { type: 'string', minLength: 1 }, 'query'),
            param('id', { type: 'integer', minimum: 1 }, 'cookie'),
            param('id', { type: 'integer', minimum: 1 }, 'header'),
            { name: 'Authorization', in: 'header', schema: { $ref: '#/components/schemas/Auth' } },
            param('Authorization', { type: 'string', maxLength: 100 }, 'query'),
          ],
        },
      },
    });
    const after = doc({
      '/items/{id}': {
        get: {
          parameters: [
            param('id', { type: 'string', minLength: 4 }, 'path', true),
            param('id', { type: 'string', minLength: 1 }, 'query'),
            param('id', { type: 'integer', minimum: 10 }, 'cookie'),
            param('id', { type: 'integer', minimum: 1 }, 'header'),
            { name: 'authorization', in: 'header', schema: { type: 'string' } },
            param('Authorization', { type: 'string', maxLength: 50 }, 'query'),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'narrowed-parameter-bound',
          path: '/items/{id}',
          method: 'get',
          parameter: { name: 'id', in: 'cookie' },
          schemaType: 'integer',
          bound: 'minimum',
          change: 'stricter',
          previousBound: 1,
          nextBound: 10,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'narrowed-parameter-bound',
          path: '/items/{id}',
          method: 'get',
          parameter: { name: 'id', in: 'path' },
          schemaType: 'string',
          bound: 'minLength',
          change: 'stricter',
          previousBound: 1,
          nextBound: 4,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'narrowed-parameter-bound',
          path: '/items/{id}',
          method: 'get',
          parameter: { name: 'Authorization', in: 'query' },
          schemaType: 'string',
          bound: 'maxLength',
          change: 'stricter',
          previousBound: 100,
          nextBound: 50,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores unchanged, removed, and added operations as well as dropped and added parameters', () => {
    const before = doc({
      '/removed': { delete: { parameters: [param('id', { type: 'integer', minimum: 1 })] } },
      '/items': {
        get: {
          parameters: [
            param('dropped', { type: 'string', minLength: 1 }),
            param('limit', { type: 'integer', minimum: 1, maximum: 50 }, 'query', false),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            param('limit', { type: 'integer', minimum: 1, maximum: 50 }, 'query', true),
            { name: 'tenant', in: 'query', required: true },
          ],
        },
        post: { parameters: [param('count', { type: 'integer', minimum: 1 })] },
      },
      '/added': { get: { parameters: [param('view', { type: 'string', maxLength: 10 })] } },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('returns inconclusive for composition, refs, contradictory intervals, ambiguous duplicates, type changes, and body schemas', () => {
    const valid = doc({
      '/items': {
        get: {
          parameters: [param('limit', { type: 'integer', minimum: 1, maximum: 10 })],
        },
      },
    });
    const cases = [
      doc({
        '/items': {
          get: {
            parameters: [{ $ref: '#/components/parameters/Limit' }],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              { name: 'limit', in: 'query', schema: { $ref: '#/components/schemas/Limit' } },
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              { name: 'limit', in: 'query', schema: { oneOf: [{ type: 'integer', minimum: 1 }] } },
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              { name: 'limit', in: 'query', schema: { anyOf: [{ type: 'integer', minimum: 1 }] } },
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              { name: 'limit', in: 'query', schema: { allOf: [{ type: 'integer', minimum: 1 }] } },
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              {
                name: 'limit',
                in: 'query',
                schema: { type: 'integer', minimum: 1, not: { maximum: 0 } },
              },
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [param('limit', { type: 'integer', minimum: 10, maximum: 1 })],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [param('limit', { type: 'string', minLength: 5, maxLength: 2 })],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [param('limit', { type: 'string', minLength: -1 })],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [param('limit', { type: 'string', maxLength: 2.5 })],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [param('limit', { type: 'integer', minimum: 1, exclusiveMinimum: true })],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [param('limit', { type: 'integer', minimum: 1, nullable: true })],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [param('limit', { type: 'number', minimum: 1, maximum: 10 })],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [param('limit', { type: 'string', minLength: 1, maxLength: 10 })],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [{ name: 'limit', in: 'query' }],
          },
        },
      }),
      doc({
        '/items': {
          parameters: [
            param('X-Limit', { type: 'integer', minimum: 1 }, 'header'),
            param('x-limit', { type: 'integer', minimum: 2 }, 'header'),
          ],
          get: {},
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              param('limit', { type: 'integer', minimum: 1 }),
              param('limit', { type: 'integer', minimum: 2 }),
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [param('limit', { type: 'integer', minimum: 1, maximum: 10 })],
            requestBody: {},
          },
        },
      }),
      doc({
        '/items/{id}': {
          get: {
            parameters: [param('id', { type: 'string', minLength: 1 }, 'path', false)],
          },
        },
      }),
      { openapi: '2.0', info: { title: 'Legacy', version: '1.0' }, paths: {} },
    ];
    for (const candidate of cases) {
      expect(compare(valid, candidate)).toEqual({
        validatorVersion: OPENAPI_PARAMETER_BOUNDS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(candidate, valid)).toEqual({
        validatorVersion: OPENAPI_PARAMETER_BOUNDS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('produces deterministic ordering across reordered inputs and does not mutate inputs', () => {
    const beforeA = doc({
      '/z': {
        post: {
          parameters: [
            param('b', { type: 'integer', minimum: 1, maximum: 10 }),
            param('a', { type: 'string', maxLength: 20 }),
          ],
        },
        get: { parameters: [param('k', { type: 'integer' })] },
      },
      '/a': {
        get: { parameters: [param('p', { type: 'string', minLength: 1 })] },
      },
    });
    const beforeB = doc({
      '/a': {
        get: { parameters: [param('p', { type: 'string', minLength: 1 })] },
      },
      '/z': {
        get: { parameters: [param('k', { type: 'integer' })] },
        post: {
          parameters: [
            param('a', { type: 'string', maxLength: 20 }),
            param('b', { type: 'integer', minimum: 1, maximum: 10 }),
          ],
        },
      },
    });
    const after = doc({
      '/a': { get: { parameters: [param('p', { type: 'string', minLength: 3 })] } },
      '/z': {
        get: { parameters: [param('k', { type: 'integer', minimum: 2 })] },
        post: {
          parameters: [
            param('a', { type: 'string', maxLength: 10 }),
            param('b', { type: 'integer', minimum: 2, maximum: 8 }),
          ],
        },
      },
    });
    const snapshot = structuredClone(beforeA);
    const resultA = compare(beforeA, after);
    const resultB = compare(beforeB, after);
    expect(resultA).toEqual(resultB);
    expect(resultA.diagnostics).toHaveLength(5);
    expect(beforeA).toEqual(snapshot);
  });

  it('enforces resource limits, rejects malformed non-JSON graphs, and never echoes sensitive data', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    expect(() =>
      compare(
        doc(Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`/p${i}`, {}]))),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');

    let deep: unknown = 1;
    for (let i = 0; i < 13; i++) deep = { nested: deep };
    expect(() => compare(deep, doc({}))).toThrow('invalid or oversized input');

    const longString = 'a'.repeat(513);
    expect(() => compare(doc({ [`/${longString}`]: {} }), doc({}))).toThrow(
      'invalid or oversized input',
    );

    const wide = Object.fromEntries(
      Array.from({ length: 21 }, (_, i) => [
        `/p${i}`,
        {
          get: {
            responses: Object.fromEntries(Array.from({ length: 999 }, (_, j) => [`r${j}`, j])),
          },
        },
      ]),
    );
    expect(() => compare(doc(wide), doc({}))).toThrow('invalid or oversized input');

    expect(() =>
      compare(
        doc({
          '/items': { get: { parameters: [param('n', { type: 'number', minimum: Number.NaN })] } },
        }),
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
      {
        '/items': {
          get: { parameters: [param('tier', { type: 'integer', minimum: 1 }, 'cookie')] },
        },
      },
      '3.1.0',
    );
    const after = doc(
      {
        '/items': {
          get: { parameters: [param('tier', { type: 'integer', minimum: 2 }, 'cookie')] },
        },
      },
      '3.1.0',
    );
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_BOUNDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'narrowed-parameter-bound',
          path: '/items',
          method: 'get',
          parameter: { name: 'tier', in: 'cookie' },
          schemaType: 'integer',
          bound: 'minimum',
          change: 'stricter',
          previousBound: 1,
          nextBound: 2,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });
});
