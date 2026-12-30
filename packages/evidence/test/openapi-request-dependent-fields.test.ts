import { describe, expect, it } from 'vitest';
import { compareOpenApiRequestDependentFields } from '../src/openapi-request-dependent-fields.js';

const schema = (dependentRequired: Record<string, string[]> = {}, required: string[] = []) => ({
  type: 'object',
  properties: { a: {}, b: {}, c: {}, d: {} },
  required,
  dependentRequired,
});
const operation = (bodySchema: unknown, mediaType = 'application/json') => ({
  requestBody: { content: { [mediaType]: { schema: bodySchema } } },
});
const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestDependentFields(before, after);

describe('OpenAPI dependentRequired request field delta', () => {
  it('reports new pairs and preserves operation and media identity', () => {
    const before = doc({
      '/items': { post: operation(schema()), put: operation(schema(), 'application/problem+json') },
    });
    const after = doc({
      '/items': {
        post: operation(schema({ a: ['b'] })),
        put: operation(schema({ a: ['c'] }), 'application/problem+json'),
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'new-dependent-required-request-field',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        trigger: 'a',
        companion: 'b',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'new-dependent-required-request-field',
        path: '/items',
        method: 'put',
        mediaType: 'application/problem+json',
        trigger: 'a',
        companion: 'c',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('handles chains, cycles and edges implied transitively without duplicates', () => {
    const before = doc({ '/x': { post: operation(schema()) } });
    const after = doc({ '/x': { post: operation(schema({ a: ['b', 'c'], b: ['c'], c: ['a'] })) } });
    expect(compare(before, after).diagnostics).toMatchObject([
      { trigger: 'a', companion: 'b' },
      { trigger: 'b', companion: 'c' },
      { trigger: 'c', companion: 'a' },
    ]);
    expect(compare(before, after).diagnostics).toHaveLength(3);
  });

  it('suppresses companions already required or implied by old dependencies', () => {
    const before = doc({ '/x': { post: operation(schema({ a: ['b'], b: ['c'] }, ['d'])) } });
    const after = doc({
      '/x': { post: operation(schema({ a: ['b', 'c', 'd'], b: ['c'], c: ['d'] }, ['d'])) },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('does not report removed restrictions or pair names on different operations', () => {
    const before = doc({
      '/x': { post: operation(schema()), put: operation(schema({ a: ['b'] })) },
    });
    const after = doc({
      '/x': { post: operation(schema({ a: ['b'] })), put: operation(schema()) },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { path: '/x', method: 'post', trigger: 'a', companion: 'b' },
    ]);
  });

  it('marks conditional and unsupported schema shapes inconclusive', () => {
    const before = doc({ '/x': { post: operation(schema()) } });
    for (const unsupported of [
      { ...schema({ a: ['b'] }), if: { required: ['a'] }, then: { required: ['b'] } },
      { ...schema({ a: ['b'] }), dependentSchemas: { a: { required: ['b'] } } },
      { type: 'object', properties: { a: {}, b: {} }, dependentRequired: { a: ['missing'] } },
    ])
      expect(compare(before, doc({ '/x': { post: operation(unsupported) } }))).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
  });

  it('is deterministic, bounded and does not mutate inputs', () => {
    const before = doc({ '/x': { post: operation(schema()) } });
    const after = doc({ '/x': { post: operation(schema({ a: ['b'] })) } });
    const snapshot = structuredClone(after);
    expect(compare(before, after)).toEqual(compare(before, after));
    expect(after).toEqual(snapshot);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
  });
});
