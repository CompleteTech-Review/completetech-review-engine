import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PARAMETER_REMOVAL_VERSION,
  compareOpenApiParameterRemoval,
} from '../src/openapi-parameter-removal.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});
const param = (
  name: string,
  where: 'query' | 'header' | 'path' | 'cookie' = 'query',
  extra = {},
) => ({
  name,
  in: where,
  ...(where === 'path' ? { required: true } : {}),
  ...extra,
});
const compare = (before: unknown, after: unknown) => compareOpenApiParameterRemoval(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_PARAMETER_REMOVAL_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI parameter declaration removal', () => {
  it('reports removed query, cookie and header parameter declarations with static tool evidence', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            param('filter', 'query', { schema: { type: 'string' } }),
            param('session', 'cookie', { schema: { type: 'string' } }),
            param('X-Trace', 'header', { schema: { type: 'string' } }),
          ],
        },
      },
    });
    const after = doc({ '/items': { get: { parameters: [] } } });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_REMOVAL_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-parameter-declaration',
          path: '/items',
          method: 'get',
          parameter: { name: 'session', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-parameter-declaration',
          path: '/items',
          method: 'get',
          parameter: { name: 'X-Trace', in: 'header' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-parameter-declaration',
          path: '/items',
          method: 'get',
          parameter: { name: 'filter', in: 'query' },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports removed path parameters when required: true', () => {
    const before = doc({
      '/items/{id}': {
        get: { parameters: [param('id', 'path', { schema: { type: 'string' } })] },
      },
    });
    const after = doc({ '/items/{id}': { get: {} } });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_REMOVAL_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-parameter-declaration',
          path: '/items/{id}',
          method: 'get',
          parameter: { name: 'id', in: 'path' },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('resolves path-level parameters with operation overrides and ignores fallback to path definition', () => {
    const before = doc({
      '/items': {
        parameters: [
          param('mode', 'query', { schema: { type: 'string' } }),
          param('X-Tenant', 'header', { schema: { type: 'string' } }),
        ],
        get: {
          parameters: [
            param('mode', 'query', { schema: { type: 'integer' } }),
            param('onlyGet', 'cookie'),
          ],
        },
        post: {},
      },
    });
    const after = doc({
      '/items': {
        parameters: [param('mode', 'query', { schema: { type: 'string' } })],
        get: {},
        post: {},
      },
    });
    // `mode` on GET fell back from operation override to the path-level definition -> not removed.
    // `onlyGet` on GET was removed.
    // `X-Tenant` was removed from path level -> reported for both GET and POST.
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_REMOVAL_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-parameter-declaration',
          path: '/items',
          method: 'get',
          parameter: { name: 'onlyGet', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-parameter-declaration',
          path: '/items',
          method: 'get',
          parameter: { name: 'X-Tenant', in: 'header' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-parameter-declaration',
          path: '/items',
          method: 'post',
          parameter: { name: 'X-Tenant', in: 'header' },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('matches header names case-insensitively while preserving query and cookie case and ignoring standard headers', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            param('X-Client', 'header'),
            param('Accept', 'header'),
            param('Content-Type', 'header'),
            param('AUTHORIZATION', 'header'),
            param('Token', 'query'),
            param('Session', 'cookie'),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            param('x-client', 'header'),
            param('token', 'query'),
            param('session', 'cookie'),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_REMOVAL_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-parameter-declaration',
          path: '/items',
          method: 'get',
          parameter: { name: 'Session', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-parameter-declaration',
          path: '/items',
          method: 'get',
          parameter: { name: 'Token', in: 'query' },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('treats moving a parameter to another location as removal from the original location', () => {
    const before = doc({ '/items': { get: { parameters: [param('token', 'query')] } } });
    const after = doc({ '/items': { get: { parameters: [param('token', 'header')] } } });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_REMOVAL_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-parameter-declaration',
          path: '/items',
          method: 'get',
          parameter: { name: 'token', in: 'query' },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('distinguishes removal from dropped operations, changed types, and additions', () => {
    const before = doc({
      '/dropped': { get: { parameters: [param('q', 'query')] } },
      '/kept': {
        get: { parameters: [param('count', 'query', { schema: { type: 'integer' } })] },
        post: { parameters: [param('count', 'query', { schema: { type: 'integer' } })] },
      },
      '/other': { get: { parameters: [param('count', 'query')] } },
    });
    const after = doc({
      '/kept': {
        get: {
          parameters: [
            param('count', 'query', { schema: { type: 'string' } }),
            param('added', 'query', { required: true }),
          ],
        },
        post: { parameters: [param('count', 'query', { schema: { type: 'integer' } })] },
      },
      '/other': { get: { parameters: [param('count', 'query')] } },
      '/new': { get: { parameters: [param('x', 'query')] } },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_REMOVAL_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('keeps separate methods and paths distinct', () => {
    const before = doc({
      '/a': {
        get: { parameters: [param('q', 'query')] },
        post: { parameters: [param('q', 'query')] },
      },
      '/b': {
        get: { parameters: [param('q', 'query')] },
      },
    });
    const after = doc({
      '/a': {
        get: { parameters: [] },
        post: { parameters: [param('q', 'query')] },
      },
      '/b': {
        get: { parameters: [param('q', 'query')] },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'removed-parameter-declaration',
        path: '/a',
        method: 'get',
        parameter: { name: 'q', in: 'query' },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('produces deterministic output across reordering and does not mutate inputs', () => {
    const before = doc({
      '/z': {
        post: { parameters: [param('z', 'query'), param('a', 'cookie'), param('X-B', 'header')] },
      },
      '/a': {
        get: { parameters: [param('p', 'query')] },
      },
    });
    const reordered = doc({
      '/a': {
        get: { parameters: [param('p', 'query')] },
      },
      '/z': {
        post: { parameters: [param('X-B', 'header'), param('a', 'cookie'), param('z', 'query')] },
      },
    });
    const after = doc({
      '/z': { post: {} },
      '/a': { get: {} },
    });
    const snapshot = structuredClone(before);
    expect(compare(before, after)).toEqual(compare(reordered, after));
    expect(before).toEqual(snapshot);
  });

  it('supports OpenAPI 3.1 documents and rejects duplicate definitions as inconclusive', () => {
    const valid31 = doc({ '/items': { get: { parameters: [param('q', 'query')] } } }, '3.1.0');
    expect(compare(valid31, doc({ '/items': { get: {} } }, '3.1.0'))).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-parameter-declaration',
          path: '/items',
          method: 'get',
          parameter: { name: 'q', in: 'query' },
        },
      ],
    });

    const duplicates = [
      doc({
        '/items': { parameters: [param('q', 'query'), param('q', 'query')], get: {} },
      }),
      doc({
        '/items': {
          get: { parameters: [param('X-Id', 'header'), param('x-id', 'header')] },
        },
      }),
    ];
    const valid = doc({ '/items': { get: {} } });
    for (const candidate of duplicates) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('returns inconclusive for unresolved references, unsupported fields and malformed path params', () => {
    const valid = doc({ '/items': { get: {} } });
    const unsupported = [
      doc({ '/items': { parameters: [{ $ref: '#/components/parameters/Q' }], get: {} } }),
      doc({ '/items': { get: { parameters: [{ $ref: '#/components/parameters/Q' }] } } }),
      doc({ '/items': { $ref: '#/components/pathItems/Items' } }),
      doc({
        '/items': {
          get: {
            parameters: [
              {
                name: 'value',
                in: 'query',
                content: { 'application/json': { schema: { type: 'string' } } },
              },
            ],
          },
        },
      }),
      doc({ '/items/{id}': { get: { parameters: [{ name: 'id', in: 'path' }] } } }),
      doc({ '/items': { get: { parameters: null } } }),
      { openapi: '2.0', info: { title: 'Legacy', version: '1.0' }, paths: {} },
      { openapi: '3.0.3', paths: {}, components: {} },
    ];
    for (const candidate of unsupported) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('throws on invalid, cyclic, non-JSON or oversized inputs', () => {
    const valid = doc({ '/items': { get: {} } });
    const cyclic: Record<string, unknown> = doc({});
    cyclic.self = cyclic;
    expect(() => compare(cyclic, valid)).toThrow('invalid or oversized input');
    expect(() => compare(valid, { openapi: '3.0.3', paths: {}, bad: Number.NaN })).toThrow(
      'invalid or oversized input',
    );
    expect(() =>
      compare(valid, doc({ '/items': { get: { operationId: 'a'.repeat(513) } } })),
    ).toThrow('invalid or oversized input');
  });
});
