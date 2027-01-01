import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PARAMETER_DEFAULTS_VERSION,
  compareOpenApiParameterDefaults,
} from '../src/openapi-parameter-defaults.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const queryParam = (
  name: string,
  schema: Record<string, unknown>,
  required?: boolean,
): Record<string, unknown> => ({
  name,
  in: 'query',
  ...(required !== undefined ? { required } : {}),
  schema,
});

const compare = (before: unknown, after: unknown) => compareOpenApiParameterDefaults(before, after);

describe('offline OpenAPI optional query parameter defaults', () => {
  it('reports added, removed and changed defaults without echoing values', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            queryParam('filter', { type: 'string' }),
            queryParam('cursor', { type: 'string', default: 'secret-old-cursor' }),
            queryParam('sort', { type: 'string', default: 'old-sort-example' }),
            queryParam('limit', { type: 'integer', default: 25 }),
            queryParam('ratio', { type: 'number', default: 0.5 }),
            queryParam('active', { type: 'boolean', default: true }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            queryParam('filter', { type: 'string', default: 'added-secret-value' }),
            queryParam('cursor', { type: 'string' }),
            queryParam('sort', { type: 'string', default: 'new-sort-example' }),
            queryParam('limit', { type: 'integer', default: 50 }),
            queryParam('ratio', { type: 'number', default: 1.25 }),
            queryParam('active', { type: 'boolean', default: false }),
          ],
        },
      },
    });
    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_PARAMETER_DEFAULTS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-parameter-default',
          change: 'changed',
          path: '/items',
          method: 'get',
          parameter: { name: 'active', in: 'query' },
          type: 'boolean',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-parameter-default',
          change: 'removed',
          path: '/items',
          method: 'get',
          parameter: { name: 'cursor', in: 'query' },
          type: 'string',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-parameter-default',
          change: 'added',
          path: '/items',
          method: 'get',
          parameter: { name: 'filter', in: 'query' },
          type: 'string',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-parameter-default',
          change: 'changed',
          path: '/items',
          method: 'get',
          parameter: { name: 'limit', in: 'query' },
          type: 'integer',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-parameter-default',
          change: 'changed',
          path: '/items',
          method: 'get',
          parameter: { name: 'ratio', in: 'query' },
          type: 'number',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-parameter-default',
          change: 'changed',
          path: '/items',
          method: 'get',
          parameter: { name: 'sort', in: 'query' },
          type: 'string',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    const serialized = JSON.stringify(result);
    for (const secret of [
      'secret-old-cursor',
      'added-secret-value',
      'old-sort-example',
      'new-sort-example',
      '25',
      '50',
      '0.5',
      '1.25',
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('distinguishes a missing default from false, zero and empty string', () => {
    const missing = doc({
      '/items': {
        get: {
          parameters: [
            queryParam('flag', { type: 'boolean' }),
            queryParam('count', { type: 'integer' }),
            queryParam('weight', { type: 'number' }),
            queryParam('prefix', { type: 'string' }),
          ],
        },
      },
    });
    const falsy = doc({
      '/items': {
        get: {
          parameters: [
            queryParam('flag', { type: 'boolean', default: false }),
            queryParam('count', { type: 'integer', default: 0 }),
            queryParam('weight', { type: 'number', default: 0 }),
            queryParam('prefix', { type: 'string', default: '' }),
          ],
        },
      },
    });
    expect(compare(missing, falsy)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_DEFAULTS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-parameter-default',
          change: 'added',
          path: '/items',
          method: 'get',
          parameter: { name: 'count', in: 'query' },
          type: 'integer',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-parameter-default',
          change: 'added',
          path: '/items',
          method: 'get',
          parameter: { name: 'flag', in: 'query' },
          type: 'boolean',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-parameter-default',
          change: 'added',
          path: '/items',
          method: 'get',
          parameter: { name: 'prefix', in: 'query' },
          type: 'string',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-parameter-default',
          change: 'added',
          path: '/items',
          method: 'get',
          parameter: { name: 'weight', in: 'query' },
          type: 'number',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(compare(falsy, missing)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_DEFAULTS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-parameter-default',
          change: 'removed',
          path: '/items',
          method: 'get',
          parameter: { name: 'count', in: 'query' },
          type: 'integer',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-parameter-default',
          change: 'removed',
          path: '/items',
          method: 'get',
          parameter: { name: 'flag', in: 'query' },
          type: 'boolean',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-parameter-default',
          change: 'removed',
          path: '/items',
          method: 'get',
          parameter: { name: 'prefix', in: 'query' },
          type: 'string',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'changed-parameter-default',
          change: 'removed',
          path: '/items',
          method: 'get',
          parameter: { name: 'weight', in: 'query' },
          type: 'number',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('returns complete with no diagnostics for unchanged values and equivalent optional flags', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            queryParam('flag', { type: 'boolean', default: false }),
            queryParam('count', { type: 'integer', default: 0 }, false),
            queryParam('weight', { type: 'number', default: -0 }),
            queryParam('prefix', { type: 'string', default: '' }),
            queryParam('absent', { type: 'string' }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            queryParam('flag', { type: 'boolean', default: false }, false),
            queryParam('count', { type: 'integer', default: 0 }),
            queryParam('weight', { type: 'number', default: 0 }),
            queryParam('prefix', { type: 'string', default: '' }),
            queryParam('absent', { type: 'string' }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_DEFAULTS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('respects path-level declarations and operation-level overrides', () => {
    const before = doc({
      '/items': {
        parameters: [queryParam('mode', { type: 'string', default: 'fast' })],
        get: {
          parameters: [queryParam('mode', { type: 'string', default: 'safe' })],
        },
        post: {},
      },
    });
    const after = doc({
      '/items': {
        parameters: [queryParam('mode', { type: 'string', default: 'slow' })],
        get: {
          parameters: [queryParam('mode', { type: 'string', default: 'safe' })],
        },
        post: {},
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_DEFAULTS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-parameter-default',
          change: 'changed',
          path: '/items',
          method: 'post',
          parameter: { name: 'mode', in: 'query' },
          type: 'string',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores unrelated methods, added/removed operations, non-query and required parameters', () => {
    const before = doc({
      '/removed': { delete: { parameters: [queryParam('dryRun', { type: 'boolean' })] } },
      '/items': {
        get: {
          parameters: [
            queryParam('dropped', { type: 'string', default: 'x' }),
            queryParam('tenant', { type: 'string', default: 'a' }, true),
            { name: 'id', in: 'path', required: true, schema: { type: 'string', default: '1' } },
            { name: 'X-Mode', in: 'header', schema: { type: 'string', default: 'v1' } },
            { name: 'session', in: 'cookie', schema: { type: 'string', default: 'c1' } },
            { name: 'Authorization', in: 'header', schema: { $ref: '#/components/schemas/Auth' } },
            queryParam('Authorization', { type: 'string', default: 'bearer' }),
          ],
        },
        put: {
          parameters: [queryParam('version', { type: 'integer', default: 1 })],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            queryParam('added', { type: 'string', default: 'y' }),
            queryParam('tenant', { type: 'string', default: 'b' }, true),
            { name: 'id', in: 'path', required: true, schema: { type: 'string', default: '2' } },
            { name: 'x-mode', in: 'header', schema: { type: 'string', default: 'v2' } },
            { name: 'session', in: 'cookie', schema: { type: 'string', default: 'c2' } },
            { name: 'authorization', in: 'header', schema: { type: 'string' } },
            queryParam('Authorization', { type: 'string', default: 'basic' }),
          ],
        },
        post: {
          parameters: [queryParam('version', { type: 'integer', default: 2 })],
        },
      },
      '/added': {
        get: { parameters: [queryParam('view', { type: 'string', default: 'summary' })] },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_DEFAULTS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-parameter-default',
          change: 'changed',
          path: '/items',
          method: 'get',
          parameter: { name: 'Authorization', in: 'query' },
          type: 'string',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('keeps query parameter matching case-sensitive', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            queryParam('mode', { type: 'string', default: 'a' }),
            queryParam('Mode', { type: 'string', default: 'x' }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            queryParam('mode', { type: 'string', default: 'a' }),
            queryParam('Mode', { type: 'string', default: 'y' }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_DEFAULTS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-parameter-default',
          change: 'changed',
          path: '/items',
          method: 'get',
          parameter: { name: 'Mode', in: 'query' },
          type: 'string',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('returns inconclusive for ambiguous inheritance, references, incompatible schemas and unsupported constructs', () => {
    const valid = doc({
      '/items': {
        get: { parameters: [queryParam('limit', { type: 'integer', default: 10 })] },
      },
    });
    const cases: unknown[] = [
      // Duplicate parameters in path-level list
      doc({
        '/items': {
          parameters: [
            queryParam('limit', { type: 'integer', default: 10 }),
            queryParam('limit', { type: 'integer', default: 20 }),
          ],
          get: {},
        },
      }),
      // Duplicate parameters in operation-level list
      doc({
        '/items': {
          get: {
            parameters: [
              queryParam('limit', { type: 'integer', default: 10 }),
              queryParam('limit', { type: 'integer', default: 20 }),
            ],
          },
        },
      }),
      // $ref on schema
      doc({
        '/items': {
          get: {
            parameters: [
              { name: 'limit', in: 'query', schema: { $ref: '#/components/schemas/Limit' } },
            ],
          },
        },
      }),
      // $ref on parameter
      doc({
        '/items': {
          get: {
            parameters: [{ $ref: '#/components/parameters/Limit' }],
          },
        },
      }),
      // Mismatched primitive types (integer vs number)
      doc({
        '/items': {
          get: { parameters: [queryParam('limit', { type: 'number', default: 10 })] },
        },
      }),
      // Mismatched primitive types (integer vs string)
      doc({
        '/items': {
          get: { parameters: [queryParam('limit', { type: 'string', default: '10' })] },
        },
      }),
      // Optional <-> required transition
      doc({
        '/items': {
          get: { parameters: [queryParam('limit', { type: 'integer', default: 10 }, true)] },
        },
      }),
      // Default value incompatible with declared type
      doc({
        '/items': {
          get: { parameters: [queryParam('limit', { type: 'integer', default: 1.5 })] },
        },
      }),
      doc({
        '/items': {
          get: { parameters: [queryParam('limit', { type: 'integer', default: '10' })] },
        },
      }),
      doc({
        '/items': {
          get: { parameters: [queryParam('limit', { type: 'integer', default: null })] },
        },
      }),
      // Unsupported schema keywords and composition
      doc({
        '/items': {
          get: {
            parameters: [queryParam('limit', { type: 'integer', default: 10, nullable: true })],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [queryParam('limit', { type: 'integer', default: 10, minimum: 1 })],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [queryParam('limit', { allOf: [{ type: 'integer', default: 10 }] })],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [queryParam('limit', { oneOf: [{ type: 'integer', default: 10 }] })],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [queryParam('limit', { anyOf: [{ type: 'integer', default: 10 }] })],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [queryParam('limit', { type: 'integer', default: 10, enum: [10, 20] })],
          },
        },
      }),
      // Missing schema
      doc({
        '/items': {
          get: { parameters: [{ name: 'limit', in: 'query' }] },
        },
      }),
      // Unsupported operation keyword
      doc({
        '/items': {
          get: {
            parameters: [queryParam('limit', { type: 'integer', default: 10 })],
            requestBody: {},
          },
        },
      }),
    ];
    for (const candidate of cases) {
      expect(compare(valid, candidate)).toEqual({
        validatorVersion: OPENAPI_PARAMETER_DEFAULTS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(candidate, valid)).toEqual({
        validatorVersion: OPENAPI_PARAMETER_DEFAULTS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('produces stable ordering across reordered inputs and does not mutate inputs', () => {
    const beforeA = doc({
      '/z': {
        post: {
          parameters: [
            queryParam('b', { type: 'string', default: '1' }),
            queryParam('a', { type: 'boolean', default: false }),
          ],
        },
        get: { parameters: [queryParam('k', { type: 'integer' })] },
      },
      '/a': {
        get: { parameters: [queryParam('p', { type: 'number', default: 1.5 })] },
      },
    });
    const beforeB = doc({
      '/a': {
        get: { parameters: [queryParam('p', { type: 'number', default: 1.5 })] },
      },
      '/z': {
        get: { parameters: [queryParam('k', { type: 'integer' })] },
        post: {
          parameters: [
            queryParam('a', { type: 'boolean', default: false }),
            queryParam('b', { type: 'string', default: '1' }),
          ],
        },
      },
    });
    const after = doc({
      '/a': { get: { parameters: [queryParam('p', { type: 'number' })] } },
      '/z': {
        get: { parameters: [queryParam('k', { type: 'integer', default: 0 })] },
        post: {
          parameters: [
            queryParam('a', { type: 'boolean', default: true }),
            queryParam('b', { type: 'string', default: '2' }),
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
        code: 'changed-parameter-default',
        change: 'removed',
        path: '/a',
        method: 'get',
        parameter: { name: 'p', in: 'query' },
        type: 'number',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-parameter-default',
        change: 'added',
        path: '/z',
        method: 'get',
        parameter: { name: 'k', in: 'query' },
        type: 'integer',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-parameter-default',
        change: 'changed',
        path: '/z',
        method: 'post',
        parameter: { name: 'a', in: 'query' },
        type: 'boolean',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-parameter-default',
        change: 'changed',
        path: '/z',
        method: 'post',
        parameter: { name: 'b', in: 'query' },
        type: 'string',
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
        doc({
          '/items': {
            get: { parameters: [queryParam('limit', { type: 'integer', default: undefined })] },
          },
        }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');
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
      { '/items': { get: { parameters: [queryParam('page', { type: 'integer', default: 1 })] } } },
      '3.1.0',
    );
    const after = doc(
      { '/items': { get: { parameters: [queryParam('page', { type: 'integer', default: 2 })] } } },
      '3.1.0',
    );
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_DEFAULTS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-parameter-default',
          change: 'changed',
          path: '/items',
          method: 'get',
          parameter: { name: 'page', in: 'query' },
          type: 'integer',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });
});
