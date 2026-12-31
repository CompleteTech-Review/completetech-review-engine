import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PARAMETER_LOCATION_MOVES_VERSION,
  compareOpenApiParameterLocationMoves,
} from '../src/openapi-parameter-location-moves.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const param = (
  name: string,
  where: string,
  options: { required?: boolean; type?: string; schema?: unknown } = {},
) => ({
  name,
  in: where,
  ...(options.required === undefined ? {} : { required: options.required }),
  schema: options.schema ?? { type: options.type ?? 'string' },
});

const req = (name: string, where: string, type = 'string') =>
  param(name, where, { required: true, type });

const compare = (before: unknown, after: unknown) =>
  compareOpenApiParameterLocationMoves(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_PARAMETER_LOCATION_MOVES_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI parameter location moves', () => {
  it('reports required parameter moves in both directions across query, header, and cookie', () => {
    const cases: Array<[string, string, string, string]> = [
      ['x-tenant', 'query', 'X-Tenant', 'header'],
      ['X-Tenant', 'header', 'x-tenant', 'query'],
      ['session', 'query', 'session', 'cookie'],
      ['session', 'cookie', 'session', 'query'],
      ['X-Session', 'header', 'x-session', 'cookie'],
      ['x-session', 'cookie', 'X-Session', 'header'],
    ];

    for (const [oldName, from, newName, to] of cases) {
      expect(
        compare(
          doc({ '/items': { get: { parameters: [req(oldName, from, 'string')] } } }),
          doc({ '/items': { get: { parameters: [req(newName, to, 'string')] } } }),
        ),
      ).toEqual({
        validatorVersion: OPENAPI_PARAMETER_LOCATION_MOVES_VERSION,
        status: 'complete',
        diagnostics: [
          {
            code: 'parameter-location-moved',
            path: '/items',
            method: 'get',
            parameter: { name: newName, from, to },
            evidenceLevel: 'static_tool',
          },
        ],
      });
    }
  });

  it('preserves header case-insensitivity while keeping query and cookie names case-sensitive', () => {
    // Query <-> Cookie with different casing is NOT a move.
    expect(
      compare(
        doc({ '/items': { get: { parameters: [req('Tenant', 'query')] } } }),
        doc({ '/items': { get: { parameters: [req('tenant', 'cookie')] } } }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_PARAMETER_LOCATION_MOVES_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    // Header <-> Query with different casing IS a move; output preserves new spelling.
    expect(
      compare(
        doc({ '/items': { get: { parameters: [req('X-Tenant-Id', 'header')] } } }),
        doc({ '/items': { get: { parameters: [req('x-tenant-id', 'query')] } } }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'parameter-location-moved',
        path: '/items',
        method: 'get',
        parameter: { name: 'x-tenant-id', from: 'header', to: 'query' },
        evidenceLevel: 'static_tool',
      },
    ]);

    // Header casing change in the same location is NOT a move.
    expect(
      compare(
        doc({ '/items': { get: { parameters: [req('X-Tenant-Id', 'header')] } } }),
        doc({ '/items': { get: { parameters: [req('x-tenant-id', 'header')] } } }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('compares effective declarations after path-level inheritance and operation-local overrides', () => {
    const before = doc({
      '/items': {
        parameters: [req('x-trace', 'header', 'string')],
        get: {
          // Operation-local override makes x-trace optional on GET.
          parameters: [param('X-Trace', 'header', { required: false, type: 'string' })],
        },
        post: {},
      },
    });
    const after = doc({
      '/items': {
        parameters: [req('x-trace', 'query', 'string')],
        get: {
          // Operation-local override keeps GET with optional header.
          parameters: [param('X-Trace', 'header', { required: false, type: 'string' })],
        },
        post: {},
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'parameter-location-moved',
        path: '/items',
        method: 'post',
        parameter: { name: 'x-trace', from: 'header', to: 'query' },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not infer moves from duplicated names, retained aliases, type changes, or unrelated removals', () => {
    // Ambiguous source names matching the moved header case-insensitively.
    expect(
      compare(
        doc({
          '/items': {
            get: { parameters: [req('token', 'query'), req('Token', 'query')] },
          },
        }),
        doc({
          '/items': {
            get: { parameters: [req('Token', 'header')] },
          },
        }),
      ).diagnostics,
    ).toEqual([]);

    // Retained alias in the destination location.
    expect(
      compare(
        doc({
          '/items': {
            get: {
              parameters: [
                req('token', 'query'),
                param('token', 'header', { required: false, type: 'string' }),
              ],
            },
          },
        }),
        doc({
          '/items': {
            get: { parameters: [req('token', 'header')] },
          },
        }),
      ).diagnostics,
    ).toEqual([]);

    // Retained alias in a third location.
    expect(
      compare(
        doc({
          '/items': {
            get: {
              parameters: [
                req('token', 'query'),
                param('token', 'cookie', { required: false, type: 'string' }),
              ],
            },
          },
        }),
        doc({
          '/items': {
            get: {
              parameters: [
                req('token', 'header'),
                param('token', 'cookie', { required: false, type: 'string' }),
              ],
            },
          },
        }),
      ).diagnostics,
    ).toEqual([]);

    // Type change alongside location change.
    expect(
      compare(
        doc({ '/items': { get: { parameters: [req('limit', 'query', 'integer')] } } }),
        doc({ '/items': { get: { parameters: [req('limit', 'header', 'string')] } } }),
      ).diagnostics,
    ).toEqual([]);

    // Unrelated removal and addition.
    expect(
      compare(
        doc({ '/items': { get: { parameters: [req('old_key', 'query')] } } }),
        doc({ '/items': { get: { parameters: [req('new_key', 'header')] } } }),
      ).diagnostics,
    ).toEqual([]);

    // Optional -> required or required -> optional across locations.
    expect(
      compare(
        doc({
          '/items': {
            get: { parameters: [param('key', 'query', { required: false, type: 'string' })] },
          },
        }),
        doc({ '/items': { get: { parameters: [req('key', 'header', 'string')] } } }),
      ).diagnostics,
    ).toEqual([]);

    expect(
      compare(
        doc({ '/items': { get: { parameters: [req('key', 'query', 'string')] } } }),
        doc({
          '/items': {
            get: { parameters: [param('key', 'header', { required: false, type: 'string' })] },
          },
        }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('ignores reserved headers, removed operations, and added operations', () => {
    const before = doc({
      '/items': {
        get: { parameters: [req('Authorization', 'header')] },
        delete: { parameters: [req('token', 'query')] },
      },
    });
    const after = doc({
      '/items': {
        get: { parameters: [req('authorization', 'query')] },
      },
      '/other': {
        delete: { parameters: [req('token', 'header')] },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_LOCATION_MOVES_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('returns deterministic diagnostics when paths and parameter lists are reordered', () => {
    const first = doc({
      '/z': { post: { parameters: [req('z', 'query'), req('a', 'cookie')] } },
      '/a': { get: { parameters: [req('X-Id', 'header')] } },
    });
    const reordered = doc({
      '/a': { get: { parameters: [req('X-Id', 'header')] } },
      '/z': { post: { parameters: [req('a', 'cookie'), req('z', 'query')] } },
    });
    const after = doc({
      '/z': { post: { parameters: [req('a', 'query'), req('z', 'header')] } },
      '/a': { get: { parameters: [req('x-id', 'query')] } },
    });

    const resultA = compare(first, after);
    const resultB = compare(reordered, after);
    expect(resultA).toEqual(resultB);
    expect(resultA.diagnostics).toEqual([
      {
        code: 'parameter-location-moved',
        path: '/a',
        method: 'get',
        parameter: { name: 'x-id', from: 'header', to: 'query' },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'parameter-location-moved',
        path: '/z',
        method: 'post',
        parameter: { name: 'a', from: 'cookie', to: 'query' },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'parameter-location-moved',
        path: '/z',
        method: 'post',
        parameter: { name: 'z', from: 'query', to: 'header' },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns inconclusive for references, malformed or incomplete documents, duplicate identities, and unsupported schemas', () => {
    const valid = doc({ '/items': { get: { parameters: [req('token', 'query')] } } });
    const invalidDocs: unknown[] = [
      doc({
        '/items': {
          get: { parameters: [{ $ref: '#/components/parameters/Token' }] },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              param('token', 'query', {
                required: true,
                schema: { $ref: '#/components/schemas/Token' },
              }),
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              param('token', 'query', {
                required: true,
                schema: { type: 'array', items: { type: 'string' } },
              }),
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [{ name: 'token', in: 'query', required: true }],
          },
        },
      }),
      doc({
        '/items': {
          get: { parameters: [req('X-Token', 'header'), req('x-token', 'header')] },
        },
      }),
      doc({
        '/items': {
          get: { parameters: [{ name: 'id', in: 'path', schema: { type: 'string' } }] },
        },
      }),
      doc({ '/items': { get: { parameters: [req('token', 'query')] } } }, '2.0.0'),
      { openapi: '3.0.3' },
      { openapi: '3.0.3', paths: { 'no-leading-slash': { get: {} } } },
    ];

    for (const candidate of invalidDocs) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('enforces input bounds and rejects cyclic or non-JSON values', () => {
    const valid = doc({ '/items': { get: { parameters: [req('token', 'query')] } } });
    let nested: unknown = null;
    for (let i = 0; i < 13; i++) nested = [nested];
    expect(() => compare(nested, valid)).toThrow('invalid or oversized input');

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, valid)).toThrow('invalid or oversized input');
    expect(() => compare(undefined, valid)).toThrow('invalid or oversized input');
    expect(() => compare(valid, Number.NaN)).toThrow('invalid or oversized input');
  });
});
