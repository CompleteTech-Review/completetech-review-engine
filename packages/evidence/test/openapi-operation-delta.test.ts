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
