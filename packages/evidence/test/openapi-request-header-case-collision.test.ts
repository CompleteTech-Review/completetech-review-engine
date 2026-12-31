import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_HEADER_CASE_COLLISION_VERSION,
  compareOpenApiRequestHeaderCaseCollisions,
} from '../src/openapi-request-header-case-collision.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const parameter = (name: string, location: 'query' | 'header', required = false) => ({
  name,
  in: location,
  required,
});

const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestHeaderCaseCollisions(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_REQUEST_HEADER_CASE_COLLISION_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request header case collisions', () => {
  it('reports newly colliding operation-level header spellings with static evidence', () => {
    const before = doc({
      '/items': {
        get: { parameters: [parameter('X-Tenant', 'header')] },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [parameter('x-tenant', 'header'), parameter('X-Tenant', 'header', true)],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_HEADER_CASE_COLLISION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-request-header-case-collision',
          path: '/items',
          method: 'get',
          normalizedName: 'x-tenant',
          headers: [
            { name: 'X-Tenant', origin: 'operation' },
            { name: 'x-tenant', origin: 'operation' },
          ],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('detects inherited path-level collisions and mixed path/operation collisions with origins', () => {
    const before = doc({
      '/items': {
        parameters: [parameter('X-Tenant', 'header')],
        get: {},
        post: { parameters: [parameter('X-Trace', 'header')] },
      },
    });
    const after = doc({
      '/items': {
        parameters: [parameter('X-Tenant', 'header'), parameter('x-tenant', 'header')],
        get: {},
        post: {
          parameters: [parameter('X-Tenant', 'header'), parameter('x-tenant', 'header')],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_HEADER_CASE_COLLISION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-request-header-case-collision',
          path: '/items',
          method: 'get',
          normalizedName: 'x-tenant',
          headers: [
            { name: 'X-Tenant', origin: 'path' },
            { name: 'x-tenant', origin: 'path' },
          ],
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-request-header-case-collision',
          path: '/items',
          method: 'post',
          normalizedName: 'x-tenant',
          headers: [
            { name: 'X-Tenant', origin: 'operation' },
            { name: 'x-tenant', origin: 'operation' },
          ],
          evidenceLevel: 'static_tool',
        },
      ],
    });

    const mixedAfter = doc({
      '/items': {
        parameters: [parameter('X-Tenant', 'header')],
        get: { parameters: [parameter('x-tenant', 'header')] },
      },
    });
    expect(compare(before, mixedAfter)).toEqual({
      validatorVersion: OPENAPI_REQUEST_HEADER_CASE_COLLISION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-request-header-case-collision',
          path: '/items',
          method: 'get',
          normalizedName: 'x-tenant',
          headers: [
            { name: 'X-Tenant', origin: 'path' },
            { name: 'x-tenant', origin: 'operation' },
          ],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('applies exact path-level overrides before grouping by ASCII case', () => {
    const before = doc({
      '/items': {
        parameters: [parameter('X-Tenant', 'header')],
        get: {},
      },
    });
    const exactOverride = doc({
      '/items': {
        parameters: [parameter('X-Tenant', 'header')],
        get: { parameters: [parameter('X-Tenant', 'header', true)] },
      },
    });
    expect(compare(before, exactOverride)).toEqual({
      validatorVersion: OPENAPI_REQUEST_HEADER_CASE_COLLISION_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    const partialOverride = doc({
      '/items': {
        parameters: [parameter('X-Tenant', 'header'), parameter('x-tenant', 'header')],
        get: { parameters: [parameter('X-Tenant', 'header', true)] },
      },
    });
    expect(compare(before, partialOverride)).toEqual({
      validatorVersion: OPENAPI_REQUEST_HEADER_CASE_COLLISION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-request-header-case-collision',
          path: '/items',
          method: 'get',
          normalizedName: 'x-tenant',
          headers: [
            { name: 'X-Tenant', origin: 'operation' },
            { name: 'x-tenant', origin: 'path' },
          ],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores case-only edits of a single surviving header', () => {
    const before = doc({
      '/items': {
        get: { parameters: [parameter('X-Request-Id', 'header')] },
      },
    });
    const after = doc({
      '/items': {
        get: { parameters: [parameter('x-request-id', 'header', true)] },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_HEADER_CASE_COLLISION_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('ignores preexisting and repaired collisions', () => {
    const colliding = doc({
      '/items': {
        get: {
          parameters: [parameter('X-Tenant', 'header'), parameter('x-tenant', 'header')],
        },
      },
    });
    const stillColliding = doc({
      '/items': {
        get: {
          parameters: [parameter('X-TENANT', 'header'), parameter('x-tenant', 'header')],
        },
      },
    });
    const repaired = doc({
      '/items': {
        get: { parameters: [parameter('X-Tenant', 'header')] },
      },
    });

    expect(compare(colliding, stillColliding)).toEqual({
      validatorVersion: OPENAPI_REQUEST_HEADER_CASE_COLLISION_VERSION,
      status: 'complete',
      diagnostics: [],
    });
    expect(compare(colliding, repaired)).toEqual({
      validatorVersion: OPENAPI_REQUEST_HEADER_CASE_COLLISION_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('ignores reserved headers excluded by OpenAPI', () => {
    const before = doc({ '/items': { get: {} } });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            parameter('Accept', 'header'),
            parameter('accept', 'header'),
            parameter('Content-Type', 'header'),
            parameter('CONTENT-TYPE', 'header'),
            parameter('Authorization', 'header'),
            parameter('authorization', 'header'),
          ],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_HEADER_CASE_COLLISION_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('allows query parameters differing by case and independent operations with different header casing', () => {
    const before = doc({ '/a': { get: {} }, '/b': { get: {} } });
    const after = doc({
      '/a': {
        get: {
          parameters: [
            parameter('Token', 'query'),
            parameter('token', 'query'),
            parameter('X-Id', 'header'),
          ],
        },
        post: {
          parameters: [parameter('x-id', 'header')],
        },
      },
      '/b': {
        get: {
          parameters: [parameter('X-ID', 'header')],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_HEADER_CASE_COLLISION_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports collisions on newly added operations and leaves response headers untouched', () => {
    const before = doc({ '/items': { get: {} } });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': {
              description: 'ok',
              headers: {
                'X-Rate-Limit': { schema: { type: 'integer' } },
                'x-rate-limit': { schema: { type: 'string' } },
              },
            },
          },
        },
      },
      '/added': {
        post: {
          parameters: [parameter('X-Key', 'header'), parameter('x-key', 'header')],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_HEADER_CASE_COLLISION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-request-header-case-collision',
          path: '/added',
          method: 'post',
          normalizedName: 'x-key',
          headers: [
            { name: 'X-Key', origin: 'operation' },
            { name: 'x-key', origin: 'operation' },
          ],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('marks ambiguous exact duplicates, references, and unsupported shapes inconclusive', () => {
    const valid = doc({ '/items': { get: {} } });
    const cases = [
      doc({
        '/items': {
          parameters: [parameter('X-Id', 'header'), parameter('X-Id', 'header')],
          get: {},
        },
      }),
      doc({
        '/items': {
          get: { parameters: [parameter('X-Id', 'header'), parameter('X-Id', 'header')] },
        },
      }),
      doc({
        '/items': {
          get: { parameters: [parameter('page', 'query'), parameter('page', 'query')] },
        },
      }),
      doc({ '/items': { parameters: [{ $ref: '#/components/parameters/H' }], get: {} } }),
      doc({ '/items': { get: { parameters: [{ $ref: '#/components/parameters/H' }] } } }),
      doc({
        '/items': {
          get: { parameters: [parameter('id', 'header'), { name: 'id', in: 'path' }] },
        },
      }),
      doc({ '/items': { get: { parameters: null } } }),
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

  it('is deterministic and does not mutate inputs', () => {
    const before = doc({ '/z': { post: {} }, '/a': { get: {} } });
    const after = doc({
      '/z': {
        post: {
          parameters: [parameter('x-b', 'header'), parameter('X-B', 'header')],
        },
      },
      '/a': {
        get: {
          parameters: [parameter('x-a', 'header'), parameter('X-A', 'header')],
        },
      },
    });
    const reorderedAfter = doc({
      '/a': {
        get: {
          parameters: [parameter('X-A', 'header'), parameter('x-a', 'header')],
        },
      },
      '/z': {
        post: {
          parameters: [parameter('X-B', 'header'), parameter('x-b', 'header')],
        },
      },
    });
    const snapshot = structuredClone(after);

    expect(compare(before, after)).toEqual(compare(before, reorderedAfter));
    expect(after).toEqual(snapshot);
  });
});
