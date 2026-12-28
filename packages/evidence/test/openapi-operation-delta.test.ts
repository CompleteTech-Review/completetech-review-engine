import { describe, expect, it } from 'vitest';
import { compareOpenApiOperations } from '../src/openapi-operation-delta.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const param = (name: string, required = false, where = 'query') => ({ name, in: where, required });
const compare = (before: unknown, after: unknown) => compareOpenApiOperations(before, after);

describe('offline OpenAPI operation delta', () => {
  it('reports removed methods by exact path and method even when operationIds are reused', () => {
    const before = doc({
      '/a': { get: { operationId: 'same' }, post: { operationId: 'same' } },
      '/b': { get: { operationId: 'same' } },
    });
    const after = doc({
      '/a': { get: { operationId: 'same' } },
      '/b': { get: { operationId: 'same' } },
    });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        { code: 'removed-operation', path: '/a', method: 'post', evidenceLevel: 'static_tool' },
      ],
    });
  });
  it('compares complete OpenAPI 3.0 documents with info, responses and parameter schemas', () => {
    const info = { title: 'Example API', version: '1.0.0' };
    const responses = { '200': { description: 'OK' } };
    const page = { name: 'page', in: 'query', schema: { type: 'integer' } };
    const before = {
      openapi: '3.0.3',
      info,
      paths: { '/a': { get: { responses, parameters: [page] } } },
    };
    const removed = { openapi: '3.0.3', info, paths: {} };
    const required = {
      openapi: '3.0.3',
      info,
      paths: { '/a': { get: { responses, parameters: [{ ...page, required: true }] } } },
    };
    expect(compare(before, removed)).toMatchObject({
      status: 'complete',
      diagnostics: [
        { code: 'removed-operation', path: '/a', method: 'get', evidenceLevel: 'static_tool' },
      ],
    });
    expect(compare(before, required)).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-parameter',
          path: '/a',
          method: 'get',
          parameter: { name: 'page', in: 'query' },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });
  it('compares effective parameters and honors operation overrides', () => {
    const before = doc({
      '/a': {
        parameters: [param('id'), param('token', true, 'header')],
        get: { parameters: [param('id', true)] },
        post: {},
      },
    });
    const after = doc({
      '/a': {
        parameters: [param('id', true), param('token', true, 'header'), param('optional')],
        get: { parameters: [param('id')] },
        post: {},
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'new-required-parameter',
        path: '/a',
        method: 'post',
        parameter: { name: 'id', in: 'query' },
        evidenceLevel: 'static_tool',
      },
    ]);
  });
  it('ignores case changes in required headers but preserves query name case', () => {
    const api = (name: string) =>
      doc({
        '/a': { get: { parameters: [param(name, true, 'header'), param(name, true)] } },
      });
    expect(compare(api('X-Request-ID'), api('x-request-id'))).toMatchObject({
      status: 'complete',
      diagnostics: [
        { code: 'new-required-parameter', parameter: { name: 'x-request-id', in: 'query' } },
      ],
    });
  });
  it('overrides inherited headers regardless of case and reports the effective spelling', () => {
    const before = doc({ '/a': { get: {}, post: {} } });
    const after = doc({
      '/a': {
        parameters: [param('X-Request-ID', true, 'header')],
        get: { parameters: [param('x-request-id', false, 'header')] },
        post: { parameters: [param('X-Request-Id', true, 'header')] },
      },
    });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-parameter',
          method: 'post',
          parameter: { name: 'X-Request-Id', in: 'header' },
        },
      ],
    });
  });
  it('treats case variants of a header in one list as duplicates', () => {
    const parameters = [param('X-ID', false, 'header'), param('x-id', true, 'header')];
    for (const path of [{ parameters, get: {} }, { get: { parameters } }]) {
      expect(compare(doc({}), doc({ '/a': path })).status).toBe('inconclusive');
    }
  });
  it('ignores reserved header definitions at both levels but counts same-name query parameters', () => {
    for (const openapi of ['3.0.3', '3.1.0']) {
      for (const level of ['path', 'operation']) {
        for (const name of ['Accept', 'CONTENT-TYPE', 'authorization']) {
          const responses = { '200': { description: 'OK' } };
          const before = {
            openapi,
            info: { title: 'API', version: '1' },
            paths: { '/a': { get: { responses } } },
          };
          const parameters = [
            { name, in: 'header', required: true, schema: { type: 'string' } },
            { name, in: 'query', required: true, schema: { type: 'string' } },
          ];
          const path =
            level === 'path'
              ? { parameters, get: { responses } }
              : { get: { responses, parameters } };
          const after = { ...before, paths: { '/a': path } };
          expect(compare(before, after)).toMatchObject({
            status: 'complete',
            diagnostics: [
              {
                code: 'new-required-parameter',
                path: '/a',
                method: 'get',
                parameter: { name, in: 'query' },
                evidenceLevel: 'static_tool',
              },
            ],
          });
        }
      }
    }
  });
  it('reports a newly required parameter for an existing operation but not a new operation', () => {
    const before = doc({ '/a': { get: {} } });
    const after = doc({
      '/a': {
        get: { parameters: [param('page', true)] },
        post: { parameters: [param('other', true)] },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'new-required-parameter',
        path: '/a',
        method: 'get',
        parameter: { name: 'page', in: 'query' },
        evidenceLevel: 'static_tool',
      },
    ]);
  });
  it('marks unsupported, incomplete and unresolved inputs inconclusive without speculative findings', () => {
    const base = doc({ '/a': { get: {} } });
    for (const other of [
      doc({ '/a': { $ref: '#/paths/other' } }),
      doc({ '/a': { get: { parameters: [{ $ref: '#/components/parameters/X' }] } } }),
      doc({ '/a': { get: { requestBody: {} } } }),
      { openapi: '3.0.3' },
      doc({ '/a': { get: { parameters: [param('x'), param('x')] } } }),
      doc({ '/a': { get: { parameters: [{ name: 'x', in: 'query', required: 'yes' }] } } }),
    ]) {
      expect(compare(base, other)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });
  it('requires path parameters to be required and distinguishes their locations', () => {
    expect(
      compare(
        doc({ '/a': { get: {} } }),
        doc({ '/a': { get: { parameters: [param('id', false, 'path')] } } }),
      ).status,
    ).toBe('inconclusive');
    expect(
      compare(
        doc({ '/a': { get: { parameters: [param('id', true, 'header')] } } }),
        doc({ '/a': { get: { parameters: [param('id', true, 'query')] } } }),
      ).diagnostics,
    ).toHaveLength(1);
  });
  it('bounds input, rejects cycles and never echoes unsupported data', () => {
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
  it('is deterministic across key order and does not mutate inputs', () => {
    const before = doc({ '/z': { post: {}, get: {} }, '/a': { get: {} } });
    const snapshot = structuredClone(before);
    const after = doc({});
    expect(compare(before, after)).toEqual(
      compare(doc({ '/a': { get: {} }, '/z': { get: {}, post: {} } }), after),
    );
    expect(before).toEqual(snapshot);
  });
});
