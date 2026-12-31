import { describe, expect, it } from 'vitest';
import {
  OPENAPI_QUERY_ALLOW_RESERVED_VERSION,
  compareOpenApiQueryAllowReserved,
} from '../src/openapi-query-allow-reserved.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});
const query = (name: string, allowReserved?: unknown) => ({
  name,
  in: 'query',
  schema: { type: 'string' },
  ...(allowReserved === undefined ? {} : { allowReserved }),
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiQueryAllowReserved(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_QUERY_ALLOW_RESERVED_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI query allowReserved changes', () => {
  it('treats omission as false and reports a change in either comparison direction', () => {
    const omitted = doc({ '/items': { get: { parameters: [query('filter')] } } });
    const allowed = doc({ '/items': { get: { parameters: [query('filter', true)] } } });
    expect(compare(omitted, allowed).diagnostics).toEqual([
      {
        code: 'changed-query-allow-reserved',
        path: '/items',
        method: 'get',
        parameter: { name: 'filter', in: 'query' },
        before: false,
        after: true,
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(compare(allowed, omitted).diagnostics).toEqual([
      {
        code: 'changed-query-allow-reserved',
        path: '/items',
        method: 'get',
        parameter: { name: 'filter', in: 'query' },
        before: true,
        after: false,
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(
      compare(omitted, doc({ '/items': { get: { parameters: [query('filter', false)] } } }))
        .diagnostics,
    ).toEqual([]);
  });

  it('resolves path parameters per operation and honors operation overrides', () => {
    const before = doc({
      '/items': {
        parameters: [query('filter')],
        get: {},
        post: { parameters: [query('filter', false)] },
        put: { parameters: [query('filter', true)] },
      },
    });
    const after = doc({
      '/items': {
        parameters: [query('filter', true)],
        get: {},
        post: {},
        put: { parameters: [query('filter', true)] },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'changed-query-allow-reserved',
        path: '/items',
        method: 'get',
        parameter: { name: 'filter', in: 'query' },
        before: false,
        after: true,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-query-allow-reserved',
        path: '/items',
        method: 'post',
        parameter: { name: 'filter', in: 'query' },
        before: false,
        after: true,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps same-named headers distinct and compares retained query parameters only', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [query('mode'), { name: 'mode', in: 'header', schema: { type: 'string' } }],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            query('mode', true),
            { name: 'mode', in: 'header', schema: { type: 'integer' } },
          ],
        },
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { parameter: { name: 'mode', in: 'query' }, before: false, after: true },
    ]);
  });

  it('ignores added, removed and unmatched operations and parameters', () => {
    expect(
      compare(
        doc({ '/old': { get: { parameters: [query('gone')] } }, '/items': { get: {} } }),
        doc({ '/new': { get: { parameters: [query('new', true)] } }, '/items': { post: {} } }),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('returns inconclusive for references, duplicates and malformed declarations', () => {
    const valid = doc({ '/items': { get: { parameters: [query('filter')] } } });
    const unsupported = [
      doc({ '/items': { get: { parameters: [{ $ref: '#/components/parameters/Filter' }] } } }),
      doc({
        '/items': {
          get: {
            parameters: [
              { name: 'filter', in: 'query', schema: { $ref: '#/components/schemas/Filter' } },
            ],
          },
        },
      }),
      doc({ '/items': { get: { parameters: [{ ...query('filter'), allowReserved: 'yes' }] } } }),
      doc({ '/items': { get: { parameters: [query('filter'), query('filter', true)] } } }),
      doc({ '/items': { parameters: [query('filter'), query('filter', true)], get: {} } }),
      doc({ '/items': { get: { parameters: [{ ...query('filter'), name: 'not valid' }] } } }),
      doc({ '/items': { get: { parameters: 'incomplete' } } }),
      doc({ '/items': { get: { parameters: [{ ...query('filter'), extra: true }] } } }),
    ];
    for (const candidate of unsupported) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('returns stable diagnostics for reordered documents and supports OpenAPI 3.1', () => {
    const beforeA = doc({
      '/z': { post: { parameters: [query('z'), query('a')] } },
      '/a': { get: { parameters: [query('p')] } },
    });
    const beforeB = doc({
      '/a': { get: { parameters: [query('p')] } },
      '/z': { post: { parameters: [query('a'), query('z')] } },
    });
    const after = doc(
      {
        '/z': { post: { parameters: [query('z', true), query('a', true)] } },
        '/a': { get: { parameters: [query('p', true)] } },
      },
      '3.1.0',
    );
    expect(compare(beforeA, after)).toEqual(compare(beforeB, after));
    expect(compare(beforeA, after).diagnostics).toHaveLength(3);
  });

  it('bounds inputs and rejects cycles without leaking unsupported input', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
    expect(() =>
      compare(
        doc(Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`/p${i}`, {}]))),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');
    const result = JSON.stringify(
      compare(doc({ '/items': { get: {} } }), doc({ '/items': { get: {} } })),
    );
    expect(result).not.toContain('sensitive');
  });
});
