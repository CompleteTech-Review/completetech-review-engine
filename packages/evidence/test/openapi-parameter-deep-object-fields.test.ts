import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PARAMETER_DEEP_OBJECT_FIELDS_VERSION,
  compareOpenApiParameterDeepObjectFields,
} from '../src/openapi-parameter-deep-object-fields.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const deepObjectParam = (
  name: string,
  schema: unknown,
  options: {
    required?: boolean;
    explode?: boolean;
  } = {},
) => ({
  name,
  in: 'query',
  style: 'deepObject',
  ...(options.explode !== undefined ? { explode: options.explode } : {}),
  ...(options.required !== undefined ? { required: options.required } : {}),
  schema,
});

const compare = (before: unknown, after: unknown) =>
  compareOpenApiParameterDeepObjectFields(before, after);

describe('offline OpenAPI deepObject query parameter field comparison', () => {
  it('reports an optional direct member becoming required even when the parameter stays optional', () => {
    const before = doc({
      '/orders': {
        get: {
          parameters: [
            deepObjectParam(
              'filter',
              {
                type: 'object',
                properties: {
                  status: { type: 'string' },
                  cursor: { type: 'string' },
                },
                required: ['cursor'],
              },
              { required: false, explode: true },
            ),
          ],
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          parameters: [
            deepObjectParam(
              'filter',
              {
                type: 'object',
                properties: {
                  status: { type: 'string' },
                  cursor: { type: 'string' },
                },
                required: ['cursor', 'status'],
              },
              { required: false, explode: true },
            ),
          ],
        },
      },
    });

    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_PARAMETER_DEEP_OBJECT_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-deep-object-field',
          path: '/orders',
          method: 'get',
          parameter: { name: 'filter', in: 'query' },
          field: 'status',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/parameter.*required|parameter.*mandatory/i);
  });

  it('reports no diagnostic for a newly added optional sibling member', () => {
    const before = doc({
      '/orders': {
        get: {
          parameters: [
            deepObjectParam('filter', {
              type: 'object',
              properties: { status: { type: 'string' } },
              required: ['status'],
            }),
          ],
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          parameters: [
            deepObjectParam('filter', {
              type: 'object',
              properties: {
                status: { type: 'string' },
                region: { type: 'string' },
              },
              required: ['status'],
            }),
          ],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_DEEP_OBJECT_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('treats reordered required arrays as equivalent', () => {
    const before = doc({
      '/orders': {
        get: {
          parameters: [
            deepObjectParam('filter', {
              type: 'object',
              properties: {
                status: { type: 'string' },
                region: { type: 'string' },
                tenant: { type: 'string' },
              },
              required: ['tenant', 'status', 'region'],
            }),
          ],
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          parameters: [
            deepObjectParam('filter', {
              type: 'object',
              properties: {
                status: { type: 'string' },
                region: { type: 'string' },
                tenant: { type: 'string' },
              },
              required: ['region', 'tenant', 'status'],
            }),
          ],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_DEEP_OBJECT_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('resolves inherited path declarations and operation-level overrides by name and location', () => {
    const before = doc({
      '/orders': {
        parameters: [
          deepObjectParam('filter', {
            type: 'object',
            properties: {
              status: { type: 'string' },
              region: { type: 'string' },
            },
          }),
        ],
        get: {
          parameters: [
            deepObjectParam('filter', {
              type: 'object',
              properties: {
                status: { type: 'string' },
                region: { type: 'string' },
              },
              required: ['status'],
            }),
          ],
        },
        post: {},
      },
    });
    const after = doc({
      '/orders': {
        parameters: [
          deepObjectParam('filter', {
            type: 'object',
            properties: {
              status: { type: 'string' },
              region: { type: 'string' },
            },
            required: ['region'],
          }),
        ],
        get: {
          parameters: [
            deepObjectParam('filter', {
              type: 'object',
              properties: {
                status: { type: 'string' },
                region: { type: 'string' },
              },
              required: ['status'],
            }),
          ],
        },
        post: {},
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_DEEP_OBJECT_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-deep-object-field',
          path: '/orders',
          method: 'post',
          parameter: { name: 'filter', in: 'query' },
          field: 'region',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('does not collide with or override header parameters that share the same name', () => {
    const before = doc({
      '/orders': {
        parameters: [
          {
            name: 'filter',
            in: 'header',
            schema: { type: 'string' },
          },
          deepObjectParam('filter', {
            type: 'object',
            properties: { status: { type: 'string' } },
          }),
        ],
        get: {
          parameters: [
            {
              name: 'FILTER',
              in: 'header',
              schema: { type: 'string' },
            },
          ],
        },
      },
    });
    const after = doc({
      '/orders': {
        parameters: [
          {
            name: 'filter',
            in: 'header',
            required: true,
            schema: { type: 'string' },
          },
          deepObjectParam('filter', {
            type: 'object',
            properties: { status: { type: 'string' } },
            required: ['status'],
          }),
        ],
        get: {
          parameters: [
            {
              name: 'FILTER',
              in: 'header',
              required: true,
              schema: { type: 'string' },
            },
          ],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_DEEP_OBJECT_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-deep-object-field',
          path: '/orders',
          method: 'get',
          parameter: { name: 'filter', in: 'query' },
          field: 'status',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('treats query parameter names as case-sensitive', () => {
    const before = doc({
      '/orders': {
        get: {
          parameters: [
            deepObjectParam('filter', {
              type: 'object',
              properties: { status: { type: 'string' } },
            }),
            deepObjectParam('Filter', {
              type: 'object',
              properties: { status: { type: 'string' } },
            }),
          ],
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          parameters: [
            deepObjectParam('filter', {
              type: 'object',
              properties: { status: { type: 'string' } },
            }),
            deepObjectParam('Filter', {
              type: 'object',
              properties: { status: { type: 'string' } },
              required: ['status'],
            }),
          ],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_DEEP_OBJECT_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-deep-object-field',
          path: '/orders',
          method: 'get',
          parameter: { name: 'Filter', in: 'query' },
          field: 'status',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores reserved headers while still comparing same-name deepObject query parameters', () => {
    const before = doc({
      '/orders': {
        get: {
          parameters: [
            { name: 'Authorization', in: 'header', schema: { $ref: '#/components/schemas/Auth' } },
            deepObjectParam('Authorization', {
              type: 'object',
              properties: { scope: { type: 'string' } },
            }),
          ],
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          parameters: [
            { name: 'authorization', in: 'header', schema: { type: 'string' } },
            deepObjectParam('Authorization', {
              type: 'object',
              properties: { scope: { type: 'string' } },
              required: ['scope'],
            }),
          ],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_DEEP_OBJECT_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-deep-object-field',
          path: '/orders',
          method: 'get',
          parameter: { name: 'Authorization', in: 'query' },
          field: 'scope',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('returns inconclusive when properties are missing for a required key or when properties is not an object', () => {
    const valid = doc({
      '/orders': {
        get: {
          parameters: [
            deepObjectParam('filter', {
              type: 'object',
              properties: { status: { type: 'string' } },
            }),
          ],
        },
      },
    });
    const missingProperties = doc({
      '/orders': {
        get: {
          parameters: [
            deepObjectParam('filter', {
              type: 'object',
              required: ['status'],
            }),
          ],
        },
      },
    });
    const undeclaredRequiredKey = doc({
      '/orders': {
        get: {
          parameters: [
            deepObjectParam('filter', {
              type: 'object',
              properties: { cursor: { type: 'string' } },
              required: ['status'],
            }),
          ],
        },
      },
    });
    const invalidProperties = doc({
      '/orders': {
        get: {
          parameters: [
            deepObjectParam('filter', {
              type: 'object',
              properties: ['status'],
            }),
          ],
        },
      },
    });

    for (const candidate of [missingProperties, undeclaredRequiredKey, invalidProperties]) {
      expect(compare(valid, candidate)).toEqual({
        validatorVersion: OPENAPI_PARAMETER_DEEP_OBJECT_FIELDS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(candidate, valid)).toEqual({
        validatorVersion: OPENAPI_PARAMETER_DEEP_OBJECT_FIELDS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('returns inconclusive for unresolved references, unsupported serialization, and duplicate declarations', () => {
    const valid = doc({
      '/orders': {
        get: {
          parameters: [
            deepObjectParam('filter', {
              type: 'object',
              properties: { status: { type: 'string' } },
            }),
          ],
        },
      },
    });
    const inconclusiveCases = [
      doc({
        '/orders': { get: { parameters: [{ $ref: '#/components/parameters/Filter' }] } },
      }),
      doc({
        '/orders': {
          get: {
            parameters: [deepObjectParam('filter', { $ref: '#/components/schemas/Filter' })],
          },
        },
      }),
      doc({
        '/orders': {
          get: {
            parameters: [
              deepObjectParam('filter', {
                type: 'object',
                properties: {
                  status: { $ref: '#/components/schemas/Status' },
                },
              }),
            ],
          },
        },
      }),
      doc({
        '/orders': { $ref: '#/components/pathItems/Orders' },
      }),
      doc({
        '/orders': {
          get: {
            parameters: [
              deepObjectParam(
                'filter',
                {
                  type: 'object',
                  properties: { status: { type: 'string' } },
                },
                { explode: false },
              ),
            ],
          },
        },
      }),
      doc({
        '/orders': {
          get: {
            parameters: [
              {
                name: 'filter',
                in: 'header',
                style: 'deepObject',
                schema: { type: 'object', properties: { status: { type: 'string' } } },
              },
            ],
          },
        },
      }),
      doc({
        '/orders': {
          get: {
            parameters: [
              deepObjectParam('filter', {
                type: 'object',
                properties: { status: { type: 'string' } },
              }),
              deepObjectParam('filter', {
                type: 'object',
                properties: { status: { type: 'string' } },
              }),
            ],
          },
        },
      }),
      doc({
        '/orders': {
          get: {
            parameters: [
              deepObjectParam('filter', {
                type: 'object',
                properties: { status: { type: 'string' } },
                required: ['status', 'status'],
              }),
            ],
          },
        },
      }),
    ];

    for (const candidate of inconclusiveCases) {
      expect(compare(valid, candidate)).toEqual({
        validatorVersion: OPENAPI_PARAMETER_DEEP_OBJECT_FIELDS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(candidate, valid)).toEqual({
        validatorVersion: OPENAPI_PARAMETER_DEEP_OBJECT_FIELDS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('compares only retained deepObject query parameters on matched operations', () => {
    const before = doc({
      '/removed': {
        get: {
          parameters: [
            deepObjectParam('filter', {
              type: 'object',
              properties: { a: { type: 'string' } },
            }),
          ],
        },
      },
      '/orders': {
        get: {
          parameters: [
            deepObjectParam('dropped', {
              type: 'object',
              properties: { a: { type: 'string' } },
            }),
            {
              name: 'filter',
              in: 'query',
              style: 'form',
              schema: { type: 'string' },
            },
          ],
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          parameters: [
            deepObjectParam('added', {
              type: 'object',
              properties: { a: { type: 'string' } },
              required: ['a'],
            }),
            deepObjectParam('filter', {
              type: 'object',
              properties: { a: { type: 'string' } },
              required: ['a'],
            }),
          ],
        },
        post: {
          parameters: [
            deepObjectParam('filter', {
              type: 'object',
              properties: { a: { type: 'string' } },
              required: ['a'],
            }),
          ],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_DEEP_OBJECT_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('emits diagnostics in deterministic order without mutating inputs and supports OpenAPI 3.1', () => {
    const before = doc(
      {
        '/z': {
          post: {
            parameters: [
              deepObjectParam('b', {
                type: 'object',
                properties: { x: { type: 'string' } },
              }),
              deepObjectParam('a', {
                type: 'object',
                properties: { y: { type: 'string' }, x: { type: 'string' } },
              }),
            ],
          },
        },
        '/a': {
          get: {
            parameters: [
              deepObjectParam('filter', {
                type: 'object',
                properties: { status: { type: 'string' } },
              }),
            ],
          },
        },
      },
      '3.1.0',
    );
    const after = doc(
      {
        '/a': {
          get: {
            parameters: [
              deepObjectParam('filter', {
                type: 'object',
                properties: { status: { type: 'string' } },
                required: ['status'],
              }),
            ],
          },
        },
        '/z': {
          post: {
            parameters: [
              deepObjectParam('a', {
                type: 'object',
                properties: { y: { type: 'string' }, x: { type: 'string' } },
                required: ['y', 'x'],
              }),
              deepObjectParam('b', {
                type: 'object',
                properties: { x: { type: 'string' } },
                required: ['x'],
              }),
            ],
          },
        },
      },
      '3.1.0',
    );

    const snapshot = structuredClone(before);
    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_PARAMETER_DEEP_OBJECT_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-deep-object-field',
          path: '/a',
          method: 'get',
          parameter: { name: 'filter', in: 'query' },
          field: 'status',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-required-deep-object-field',
          path: '/z',
          method: 'post',
          parameter: { name: 'a', in: 'query' },
          field: 'x',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-required-deep-object-field',
          path: '/z',
          method: 'post',
          parameter: { name: 'a', in: 'query' },
          field: 'y',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-required-deep-object-field',
          path: '/z',
          method: 'post',
          parameter: { name: 'b', in: 'query' },
          field: 'x',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(before).toEqual(snapshot);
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
});
