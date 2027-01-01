import { describe, expect, it } from 'vitest';
import {
  OPENAPI_QUERY_NAME_EXPANSION_VERSION,
  compareOpenApiQueryNameExpansion,
} from '../src/openapi-query-name-expansion.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const scalarQuery = (
  name: string,
  type: 'string' | 'number' | 'integer' | 'boolean' = 'string',
  extra: Record<string, unknown> = {},
) => ({
  name,
  in: 'query',
  schema: { type },
  ...extra,
});

const objectQuery = (
  name: string,
  properties: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) => ({
  name,
  in: 'query',
  schema: { type: 'object', properties },
  ...extra,
});

const headerParam = (name: string, type = 'string') => ({
  name,
  in: 'header',
  schema: { type },
});

const compare = (before: unknown, after: unknown) =>
  compareOpenApiQueryNameExpansion(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_QUERY_NAME_EXPANSION_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI query name expansion collisions', () => {
  it('defaults omitted style to form and omitted explode to true', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            objectQuery('filter', { status: { type: 'string' } }),
            scalarQuery('page', 'integer'),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            objectQuery('filter', { status: { type: 'string' }, page: { type: 'integer' } }),
            scalarQuery('page', 'integer'),
          ],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_QUERY_NAME_EXPANSION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-query-name-expansion-collision',
          path: '/items',
          method: 'get',
          objectParameter: { name: 'filter', in: 'query', origin: 'operation' },
          peerParameter: { name: 'page', in: 'query', origin: 'operation' },
          key: 'page',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('treats explicit form style with explode true the same as defaults', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            objectQuery('filter', { status: { type: 'string' } }, { style: 'form', explode: true }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            objectQuery('filter', { status: { type: 'string' } }, { style: 'form', explode: true }),
            scalarQuery('status', 'string'),
          ],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_QUERY_NAME_EXPANSION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-query-name-expansion-collision',
          path: '/items',
          method: 'get',
          objectParameter: { name: 'filter', in: 'query', origin: 'operation' },
          peerParameter: { name: 'status', in: 'query', origin: 'operation' },
          key: 'status',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('does not report collisions when explode is disabled', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [scalarQuery('page', 'integer')],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            objectQuery('filter', { page: { type: 'integer' } }, { style: 'form', explode: false }),
            scalarQuery('page', 'integer'),
          ],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_QUERY_NAME_EXPANSION_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports a collision when explode changes from false to true', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            objectQuery('filter', { page: { type: 'integer' } }, { explode: false }),
            scalarQuery('page', 'integer'),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            objectQuery('filter', { page: { type: 'integer' } }, { explode: true }),
            scalarQuery('page', 'integer'),
          ],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_QUERY_NAME_EXPANSION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-query-name-expansion-collision',
          path: '/items',
          method: 'get',
          objectParameter: { name: 'filter', in: 'query', origin: 'operation' },
          peerParameter: { name: 'page', in: 'query', origin: 'operation' },
          key: 'page',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('does not collide with a header parameter that has the same name', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [headerParam('tenant')],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            objectQuery('filter', { tenant: { type: 'string' } }),
            headerParam('tenant'),
          ],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_QUERY_NAME_EXPANSION_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('resolves two operations sharing path parameters independently', () => {
    const before = doc({
      '/items': {
        parameters: [scalarQuery('limit', 'integer')],
        get: {},
        post: {},
      },
    });
    const after = doc({
      '/items': {
        parameters: [
          scalarQuery('limit', 'integer'),
          objectQuery('filter', { limit: { type: 'integer' } }),
        ],
        get: {},
        post: {
          parameters: [objectQuery('filter', { status: { type: 'string' } })],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_QUERY_NAME_EXPANSION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-query-name-expansion-collision',
          path: '/items',
          method: 'get',
          objectParameter: { name: 'filter', in: 'query', origin: 'path' },
          peerParameter: { name: 'limit', in: 'query', origin: 'path' },
          key: 'limit',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('respects operation-level overridden schemas when comparing base and head', () => {
    const before = doc({
      '/items': {
        parameters: [objectQuery('filter', { status: { type: 'string' } })],
        get: {
          parameters: [scalarQuery('page', 'integer')],
        },
        delete: {
          parameters: [scalarQuery('page', 'integer')],
        },
      },
    });
    const after = doc({
      '/items': {
        parameters: [objectQuery('filter', { status: { type: 'string' } })],
        get: {
          parameters: [
            objectQuery('filter', { status: { type: 'string' }, page: { type: 'integer' } }),
            scalarQuery('page', 'integer'),
          ],
        },
        delete: {
          parameters: [scalarQuery('filter', 'string'), scalarQuery('page', 'integer')],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_QUERY_NAME_EXPANSION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-query-name-expansion-collision',
          path: '/items',
          method: 'get',
          objectParameter: { name: 'filter', in: 'query', origin: 'operation' },
          peerParameter: { name: 'page', in: 'query', origin: 'operation' },
          key: 'page',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('marks unresolved references inconclusive', () => {
    const valid = doc({ '/items': { get: {} } });
    const cases = [
      doc({
        '/items': {
          parameters: [{ $ref: '#/components/parameters/Filter' }],
          get: {},
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [{ $ref: '#/components/parameters/Filter' }],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              { name: 'filter', in: 'query', schema: { $ref: '#/components/schemas/Filter' } },
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              objectQuery('filter', { status: { $ref: '#/components/schemas/Status' } }),
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              { name: 'X-Trace', in: 'header', schema: { $ref: '#/components/schemas/Trace' } },
            ],
          },
        },
      }),
    ];

    for (const candidate of cases) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('ignores preexisting collisions and repaired collisions', () => {
    const colliding = doc({
      '/items': {
        get: {
          parameters: [
            objectQuery('filter', { page: { type: 'integer' } }),
            scalarQuery('page', 'integer'),
          ],
        },
      },
    });
    const stillColliding = doc({
      '/items': {
        get: {
          parameters: [
            objectQuery('filter', { page: { type: 'integer' }, extra: { type: 'string' } }),
            scalarQuery('page', 'integer'),
          ],
        },
      },
    });
    const repaired = doc({
      '/items': {
        get: {
          parameters: [
            objectQuery('filter', { status: { type: 'string' } }),
            scalarQuery('page', 'integer'),
          ],
        },
      },
    });

    expect(compare(colliding, stillColliding)).toEqual({
      validatorVersion: OPENAPI_QUERY_NAME_EXPANSION_VERSION,
      status: 'complete',
      diagnostics: [],
    });
    expect(compare(colliding, repaired)).toEqual({
      validatorVersion: OPENAPI_QUERY_NAME_EXPANSION_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports collisions on newly added operations and caps evidence at static_tool', () => {
    const before = doc({ '/existing': { get: {} } });
    const after = doc({
      '/existing': { get: {} },
      '/added': {
        post: {
          parameters: [
            objectQuery('opts', { dryRun: { type: 'boolean' } }),
            scalarQuery('dryRun', 'boolean'),
          ],
        },
      },
    });

    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_QUERY_NAME_EXPANSION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-query-name-expansion-collision',
          path: '/added',
          method: 'post',
          objectParameter: { name: 'opts', in: 'query', origin: 'operation' },
          peerParameter: { name: 'dryRun', in: 'query', origin: 'operation' },
          key: 'dryRun',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('returns inconclusive for open objects, missing schemas, non-form styles, and non-scalar collisions', () => {
    const valid = doc({ '/items': { get: {} } });
    const cases = [
      doc({
        '/items': {
          get: {
            parameters: [
              {
                name: 'filter',
                in: 'query',
                schema: {
                  type: 'object',
                  properties: { page: { type: 'integer' } },
                  additionalProperties: true,
                },
              },
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [{ name: 'filter', in: 'query', schema: { type: 'object' } }],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [{ name: 'filter', in: 'query' }],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              objectQuery('filter', { page: { type: 'integer' } }, { style: 'deepObject' }),
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              objectQuery('filter', {
                nested: { type: 'object', properties: { a: { type: 'string' } } },
              }),
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              objectQuery('filter', { sort: { type: 'string' } }),
              objectQuery('sort', { dir: { type: 'string' } }),
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              objectQuery('filter', { tag: { type: 'string' } }),
              objectQuery('other', { tag: { type: 'string' } }),
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [scalarQuery('page'), scalarQuery('page')],
          },
        },
      }),
      doc({ '/items': { get: {} }, '/bad path': { get: {} } }),
      { openapi: '3.0.3', paths: {}, extra: true },
    ];

    for (const candidate of cases) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('throws on cyclic or oversized inputs', () => {
    const cyclic: Record<string, unknown> = { openapi: '3.0.3', paths: {} };
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    const longString = 'a'.repeat(513);
    expect(() => compare(doc({ '/items': { get: { operationId: longString } } }), doc({}))).toThrow(
      'invalid or oversized input',
    );
  });

  it('produces deterministic diagnostics and does not mutate inputs', () => {
    const before = doc({ '/z': { post: {} }, '/a': { get: {} } });
    const after = doc({
      '/z': {
        post: {
          parameters: [
            scalarQuery('b'),
            scalarQuery('a'),
            objectQuery('filter', { b: { type: 'string' }, a: { type: 'string' } }),
          ],
        },
      },
      '/a': {
        get: {
          parameters: [scalarQuery('x'), objectQuery('q', { x: { type: 'string' } })],
        },
      },
    });
    const reorderedAfter = doc({
      '/a': {
        get: {
          parameters: [objectQuery('q', { x: { type: 'string' } }), scalarQuery('x')],
        },
      },
      '/z': {
        post: {
          parameters: [
            objectQuery('filter', { a: { type: 'string' }, b: { type: 'string' } }),
            scalarQuery('a'),
            scalarQuery('b'),
          ],
        },
      },
    });
    const snapshot = structuredClone(after);

    const first = compare(before, after);
    expect(first).toEqual(compare(before, reorderedAfter));
    expect(first.diagnostics).toEqual([
      {
        code: 'new-query-name-expansion-collision',
        path: '/a',
        method: 'get',
        objectParameter: { name: 'q', in: 'query', origin: 'operation' },
        peerParameter: { name: 'x', in: 'query', origin: 'operation' },
        key: 'x',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'new-query-name-expansion-collision',
        path: '/z',
        method: 'post',
        objectParameter: { name: 'filter', in: 'query', origin: 'operation' },
        peerParameter: { name: 'a', in: 'query', origin: 'operation' },
        key: 'a',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'new-query-name-expansion-collision',
        path: '/z',
        method: 'post',
        objectParameter: { name: 'filter', in: 'query', origin: 'operation' },
        peerParameter: { name: 'b', in: 'query', origin: 'operation' },
        key: 'b',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(after).toEqual(snapshot);
  });
});
