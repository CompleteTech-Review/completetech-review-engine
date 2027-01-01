import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PATH_TEMPLATE_PARITY_VERSION,
  compareOpenApiPathTemplateParity,
} from '../src/openapi-path-template-parity.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const param = (
  name: string,
  location: 'path' | 'query' | 'header' | 'cookie',
  required?: boolean,
) => (required === undefined ? { name, in: location } : { name, in: location, required });

const compare = (before: unknown, after: unknown) =>
  compareOpenApiPathTemplateParity(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_PATH_TEMPLATE_PARITY_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI path template parity', () => {
  it('reports complete empty diagnostics when templates and effective path parameters agree', () => {
    const spec = doc({
      '/health': { get: {} },
      '/orgs/{orgId}/items/{itemId}': {
        parameters: [param('orgId', 'path', true)],
        get: { parameters: [param('itemId', 'path', true)] },
        delete: { parameters: [param('itemId', 'path', true)] },
      },
      '/files/{name}.json': {
        get: { parameters: [param('name', 'path', true)] },
      },
    });
    expect(compare(spec, spec)).toEqual({
      validatorVersion: OPENAPI_PATH_TEMPLATE_PARITY_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('supports OpenAPI 3.1.x and all eight lowercase HTTP methods', () => {
    const spec = doc(
      {
        '/items/{id}': {
          get: { parameters: [param('id', 'path', true)] },
          put: { parameters: [param('id', 'path', true)] },
          post: { parameters: [param('id', 'path', true)] },
          delete: { parameters: [param('id', 'path', true)] },
          options: { parameters: [param('id', 'path', true)] },
          head: { parameters: [param('id', 'path', true)] },
          patch: { parameters: [param('id', 'path', true)] },
          trace: { parameters: [param('id', 'path', true)] },
        },
      },
      '3.1.0',
    );
    expect(compare(spec, spec)).toEqual({
      validatorVersion: OPENAPI_PATH_TEMPLATE_PARITY_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('identifies missing, stray and optional path parameter declarations', () => {
    const before = doc({
      '/users/{id}': {
        get: { parameters: [param('id', 'path', true)] },
      },
    });
    const after = doc({
      '/users/{id}': {
        get: { parameters: [param('otherId', 'path', true)] },
        post: { parameters: [param('id', 'path', false)] },
        put: { parameters: [param('id', 'path')] },
        delete: { parameters: [param('id', 'path', true), param('extra', 'path')] },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PATH_TEMPLATE_PARITY_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'path-template-parity-issue',
          change: 'added',
          path: '/users/{id}',
          method: 'delete',
          name: 'extra',
          issue: 'optional-path-parameter',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'path-template-parity-issue',
          change: 'added',
          path: '/users/{id}',
          method: 'delete',
          name: 'extra',
          issue: 'stray-path-parameter',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'path-template-parity-issue',
          change: 'added',
          path: '/users/{id}',
          method: 'get',
          name: 'id',
          issue: 'missing-path-parameter',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'path-template-parity-issue',
          change: 'added',
          path: '/users/{id}',
          method: 'get',
          name: 'otherId',
          issue: 'stray-path-parameter',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'path-template-parity-issue',
          change: 'added',
          path: '/users/{id}',
          method: 'post',
          name: 'id',
          issue: 'optional-path-parameter',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'path-template-parity-issue',
          change: 'added',
          path: '/users/{id}',
          method: 'put',
          name: 'id',
          issue: 'optional-path-parameter',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('distinguishes unchanged errors from added regressions and resolved errors across complete inventories', () => {
    const before = doc({
      '/kept-broken/{id}': { get: {} },
      '/fixed/{id}': { get: {} },
      '/removed-broken/{id}': { get: {} },
      '/regressed/{id}': { get: { parameters: [param('id', 'path', true)] } },
    });
    const after = doc({
      '/kept-broken/{id}': { get: {} },
      '/fixed/{id}': { get: { parameters: [param('id', 'path', true)] } },
      '/regressed/{id}': { get: {} },
      '/added-broken/{newId}': { post: {} },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PATH_TEMPLATE_PARITY_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'path-template-parity-issue',
          change: 'added',
          path: '/added-broken/{newId}',
          method: 'post',
          name: 'newId',
          issue: 'missing-path-parameter',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'path-template-parity-issue',
          change: 'resolved',
          path: '/fixed/{id}',
          method: 'get',
          name: 'id',
          issue: 'missing-path-parameter',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'path-template-parity-issue',
          change: 'unchanged',
          path: '/kept-broken/{id}',
          method: 'get',
          name: 'id',
          issue: 'missing-path-parameter',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'path-template-parity-issue',
          change: 'added',
          path: '/regressed/{id}',
          method: 'get',
          name: 'id',
          issue: 'missing-path-parameter',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'path-template-parity-issue',
          change: 'resolved',
          path: '/removed-broken/{id}',
          method: 'get',
          name: 'id',
          issue: 'missing-path-parameter',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('handles path versus operation overrides and removal of one inherited declaration', () => {
    const before = doc({
      '/tenants/{tenantId}/projects/{projectId}': {
        parameters: [param('tenantId', 'path', true), param('projectId', 'path', true)],
        get: {},
        post: { parameters: [param('projectId', 'path', true)] },
      },
    });
    const after = doc({
      '/tenants/{tenantId}/projects/{projectId}': {
        parameters: [param('tenantId', 'path', true)],
        get: {},
        post: { parameters: [param('projectId', 'path', true)] },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PATH_TEMPLATE_PARITY_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'path-template-parity-issue',
          change: 'added',
          path: '/tenants/{tenantId}/projects/{projectId}',
          method: 'get',
          name: 'projectId',
          issue: 'missing-path-parameter',
          evidenceLevel: 'static_tool',
        },
      ],
    });

    const overrideToOptional = doc({
      '/items/{id}': {
        parameters: [param('id', 'path', true)],
        get: { parameters: [param('id', 'path', false)] },
      },
    });
    expect(compare(overrideToOptional, overrideToOptional)).toEqual({
      validatorVersion: OPENAPI_PATH_TEMPLATE_PARITY_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'path-template-parity-issue',
          change: 'unchanged',
          path: '/items/{id}',
          method: 'get',
          name: 'id',
          issue: 'optional-path-parameter',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('does not satisfy path placeholders with same names in query, header or cookie', () => {
    const spec = doc({
      '/items/{id}': {
        get: {
          parameters: [
            param('id', 'query', true),
            param('id', 'header', true),
            param('id', 'cookie', true),
          ],
        },
      },
    });
    expect(compare(spec, spec)).toEqual({
      validatorVersion: OPENAPI_PATH_TEMPLATE_PARITY_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'path-template-parity-issue',
          change: 'unchanged',
          path: '/items/{id}',
          method: 'get',
          name: 'id',
          issue: 'missing-path-parameter',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('allows same names in query and header alongside a matching required path parameter', () => {
    const spec = doc({
      '/items/{id}': {
        get: {
          parameters: [
            param('id', 'path', true),
            param('id', 'query', false),
            param('id', 'header', false),
          ],
        },
      },
    });
    expect(compare(spec, spec)).toEqual({
      validatorVersion: OPENAPI_PATH_TEMPLATE_PARITY_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('ignores Accept, Content-Type and Authorization headers case-insensitively', () => {
    const spec = doc({
      '/items/{id}': {
        get: {
          parameters: [
            param('id', 'path', true),
            param('Accept', 'header', true),
            param('CONTENT-TYPE', 'header', true),
            param('authorization', 'header', true),
          ],
        },
      },
    });
    expect(compare(spec, spec)).toEqual({
      validatorVersion: OPENAPI_PATH_TEMPLATE_PARITY_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('matches path parameter names case-sensitively', () => {
    const spec = doc({
      '/users/{userId}': {
        get: { parameters: [param('userid', 'path', true)] },
      },
    });
    expect(compare(spec, spec)).toEqual({
      validatorVersion: OPENAPI_PATH_TEMPLATE_PARITY_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'path-template-parity-issue',
          change: 'unchanged',
          path: '/users/{userId}',
          method: 'get',
          name: 'userId',
          issue: 'missing-path-parameter',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'path-template-parity-issue',
          change: 'unchanged',
          path: '/users/{userId}',
          method: 'get',
          name: 'userid',
          issue: 'stray-path-parameter',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('checks multiple placeholders independently', () => {
    const before = doc({
      '/a/{first}/b/{second}/c/{third}': {
        get: {
          parameters: [
            param('first', 'path', true),
            param('second', 'path', true),
            param('third', 'path', true),
          ],
        },
      },
    });
    const after = doc({
      '/a/{first}/b/{second}/c/{third}': {
        get: {
          parameters: [
            param('first', 'path', true),
            param('second', 'path', false),
            param('fourth', 'path', true),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PATH_TEMPLATE_PARITY_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'path-template-parity-issue',
          change: 'added',
          path: '/a/{first}/b/{second}/c/{third}',
          method: 'get',
          name: 'third',
          issue: 'missing-path-parameter',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'path-template-parity-issue',
          change: 'added',
          path: '/a/{first}/b/{second}/c/{third}',
          method: 'get',
          name: 'second',
          issue: 'optional-path-parameter',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'path-template-parity-issue',
          change: 'added',
          path: '/a/{first}/b/{second}/c/{third}',
          method: 'get',
          name: 'fourth',
          issue: 'stray-path-parameter',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('returns inconclusive for references, duplicate identities and malformed templates', () => {
    const valid = doc({ '/items/{id}': { get: { parameters: [param('id', 'path', true)] } } });
    const cases = [
      // References
      doc({ '/items/{id}': { parameters: [{ $ref: '#/components/parameters/Id' }], get: {} } }),
      doc({ '/items/{id}': { get: { parameters: [{ $ref: '#/components/parameters/Id' }] } } }),
      // Duplicate parameter identities within one scope
      doc({
        '/items/{id}': {
          parameters: [param('id', 'path', true), param('id', 'path', true)],
          get: {},
        },
      }),
      doc({
        '/items/{id}': {
          get: { parameters: [param('id', 'path', true), param('id', 'path', false)] },
        },
      }),
      doc({
        '/items/{id}': {
          get: {
            parameters: [
              param('id', 'path', true),
              param('X-Id', 'header', false),
              param('x-id', 'header', true),
            ],
          },
        },
      }),
      // Duplicate placeholders in path template
      doc({ '/items/{id}/sub/{id}': { get: { parameters: [param('id', 'path', true)] } } }),
      // Malformed templates
      doc({ '/items/{id': { get: {} } }),
      doc({ '/items/id}': { get: {} } }),
      doc({ '/items/{}': { get: {} } }),
      doc({ '/items/{{id}}': { get: {} } }),
      doc({ '/items/{a{b}}': { get: {} } }),
      doc({ '/items/{-bad}': { get: {} } }),
      doc({ '/items/{a/b}': { get: {} } }),
      doc({ '/bad path/{id}': { get: {} } }),
      doc({ 'items/{id}': { get: {} } }),
      // Invalid flags and shapes
      doc({
        '/items/{id}': { get: { parameters: [{ name: 'id', in: 'path', required: 'yes' }] } },
      }),
      doc({ '/items/{id}': { get: { parameters: null } } }),
      doc({ '/items/{id}': { get: { parameters: [{ name: 'id', in: 'path', extra: true }] } } }),
      { openapi: '2.0', info: {}, paths: {} },
      { openapi: '3.0.3', paths: {}, servers: [] },
    ];
    for (const candidate of cases) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('rejects cyclic, oversized and non-JSON inputs with a fixed error', () => {
    const valid = doc({ '/health': { get: {} } });
    const cyclic: Record<string, unknown> = { openapi: '3.0.3', paths: {} };
    cyclic.info = cyclic;
    expect(() => compare(cyclic, valid)).toThrow('invalid or oversized input');
    expect(() => compare(valid, cyclic)).toThrow('invalid or oversized input');

    const longString = 'a'.repeat(513);
    expect(() => compare(doc({ '/health': { get: { operationId: longString } } }), valid)).toThrow(
      'invalid or oversized input',
    );
    expect(() =>
      compare(doc({ '/health': { get: { responses: { '200': Number.NaN } } } }), valid),
    ).toThrow('invalid or oversized input');
    expect(() =>
      compare(valid, doc({ '/health': { get: { responses: { '200': undefined } } } })),
    ).toThrow('invalid or oversized input');
  });

  it('is deterministic and does not mutate inputs', () => {
    const before = doc({
      '/z/{z}': { post: {} },
      '/a/{a}': { get: {} },
    });
    const after = doc({
      '/a/{a}': { get: {} },
      '/z/{z}': { post: { parameters: [param('z', 'path', false)] } },
    });
    const reorderedBefore = doc({
      '/a/{a}': { get: {} },
      '/z/{z}': { post: {} },
    });
    const snapshot = structuredClone(before);
    expect(compare(before, after)).toEqual(compare(reorderedBefore, after));
    expect(before).toEqual(snapshot);
  });
});
