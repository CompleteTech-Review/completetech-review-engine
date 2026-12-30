import { describe, expect, it } from 'vitest';
import { compareOpenApiRequestProperties } from '../src/openapi-request-properties.js';

const schema = (required: unknown[] = [], properties: Record<string, unknown> = {}) => ({
  type: 'object',
  properties,
  required,
});
const operation = (requestSchema: unknown) => ({
  requestBody: { content: { 'application/json': { schema: requestSchema } } },
});
const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const compare = (before: unknown, after: unknown) => compareOpenApiRequestProperties(before, after);

describe('offline OpenAPI request property delta', () => {
  it('reports newly required existing and new top-level properties on retained operations', () => {
    const before = doc({
      '/records': { post: operation(schema(['id'], { id: {}, name: {} })) },
    });
    const after = doc({
      '/records': {
        post: operation(schema(['name', 'id', 'token'], { id: {}, name: {}, token: {} })),
      },
    });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-request-property',
          path: '/records',
          method: 'post',
          property: 'name',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-required-request-property',
          path: '/records',
          method: 'post',
          property: 'token',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('uses required name sets, ignores optional additions and reordered lists', () => {
    const before = doc({ '/records': { post: operation(schema(['id'], { id: {}, name: {} })) } });
    const after = doc({
      '/records': {
        post: operation(schema(['id'], { id: {}, name: {}, optional: {} })),
      },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('matches exact path and method and ignores new operations', () => {
    const before = doc({
      '/records': {
        get: operation(schema([])),
        post: operation(schema([])),
      },
    });
    const after = doc({
      '/records': {
        get: operation(schema(['getOnly'])),
        post: operation(schema(['postOnly'])),
        put: operation(schema(['newOperation'])),
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { method: 'get', property: 'getOnly' },
      { method: 'post', property: 'postOnly' },
    ]);
  });

  it('keeps body presence and media type changes outside this comparison', () => {
    const before = doc({
      '/a': { post: operation(schema([])), get: operation(schema([])) },
    });
    const after = doc({
      '/a': {
        post: { requestBody: { content: { 'text/plain': { schema: schema(['ignored']) } } } },
        get: operation(schema(['found'])),
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { method: 'get', property: 'found' },
    ]);
  });

  it('is inconclusive for invalid required entries, references and composed schemas', () => {
    const base = doc({ '/a': { post: operation(schema([])) } });
    for (const unsupported of [
      operation(schema(['valid', 4])),
      operation({ $ref: '#/components/schemas/Body' }),
      operation({ allOf: [schema([])] }),
    ]) {
      expect(compare(base, doc({ '/a': { post: unsupported } }))).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('bounds decoded input, rejects cycles and does not mutate input', () => {
    const before = doc({ '/a': { post: operation(schema([])) } });
    const after = doc({ '/a': { post: operation(schema(['x'])) } });
    const snapshot = structuredClone(before);
    expect(compare(before, after)).toEqual(compare(before, after));
    expect(before).toEqual(snapshot);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
  });
});
