import { describe, expect, it } from 'vitest';
import { compareOpenApiRequestArrayEnums } from '../src/openapi-request-array-enums.js';

const schema = (items: unknown, extra: Record<string, unknown> = {}) => ({
  type: 'array',
  items,
  ...extra,
});
const item = (type: 'string' | 'integer', values?: unknown[]) => ({
  type,
  ...(values === undefined ? {} : { enum: values }),
});
const operation = (properties: Record<string, unknown>) => ({
  requestBody: { content: { 'application/json': { schema: { type: 'object', properties } } } },
});
const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const compare = (before: unknown, after: unknown) => compareOpenApiRequestArrayEnums(before, after);

describe('offline OpenAPI request array enum delta', () => {
  it('reports removed values while ignoring additions and enum reordering', () => {
    const before = doc({
      '/records': { post: operation({ tags: schema(item('string', ['old', 'kept', '0'])) }) },
    });
    const after = doc({
      '/records': { post: operation({ tags: schema(item('string', ['0', 'added', 'kept'])) }) },
    });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-request-array-enum-values',
          path: '/records',
          method: 'post',
          property: 'tags',
          itemType: 'string',
          removedValues: ['old'],
        },
      ],
    });
  });

  it('preserves number and string distinctions and reports each retained path', () => {
    const before = doc({
      '/a': {
        post: operation({
          ids: schema(item('integer', [1, 2])),
          labels: schema(item('string', ['x', 'y'])),
        }),
      },
      '/b': { put: operation({ ids: schema(item('integer', [3, 4])) }) },
    });
    const after = doc({
      '/a': {
        post: operation({
          ids: schema(item('integer', [2])),
          labels: schema(item('string', ['y'])),
        }),
      },
      '/b': { put: operation({ ids: schema(item('integer', [4])) }) },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { path: '/a', method: 'post', property: 'ids', itemType: 'integer', removedValues: [1] },
      { path: '/a', method: 'post', property: 'labels', itemType: 'string', removedValues: ['x'] },
      { path: '/b', method: 'put', property: 'ids', itemType: 'integer', removedValues: [3] },
    ]);
  });

  it('reports a newly introduced enum and an empty intersection', () => {
    const before = doc({ '/a': { post: operation({ open: schema(item('string')) }) } });
    const introduced = doc({
      '/a': { post: operation({ open: schema(item('string', ['yes', 'no'])) }) },
    });
    expect(compare(before, introduced).diagnostics).toMatchObject([
      {
        code: 'new-request-array-enum',
        property: 'open',
        itemType: 'string',
        allowedValues: ['no', 'yes'],
      },
    ]);
    const narrowed = doc({ '/a': { post: operation({ open: schema(item('string', ['new'])) }) } });
    expect(compare(introduced, narrowed).diagnostics).toMatchObject([
      { code: 'removed-request-array-enum-values', removedValues: ['no', 'yes'] },
    ]);
  });

  it('ignores widened enums and scalar properties', () => {
    const before = doc({
      '/a': {
        post: operation({
          tags: schema(item('string', ['a'])),
          count: { type: 'string', enum: ['a'] },
        }),
      },
    });
    const after = doc({
      '/a': {
        post: operation({
          tags: schema(item('string', ['a', 'b'])),
          count: { type: 'string', enum: ['b'] },
        }),
      },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('is inconclusive for references, tuples, duplicate values, and incompatible item types', () => {
    const base = doc({ '/a': { post: operation({ tags: schema(item('string', ['a'])) }) } });
    for (const unsupported of [
      schema({ $ref: '#/components/schemas/Tag' }),
      { type: 'array', items: [item('string', ['a'])] },
      schema(item('string', ['a', 'a'])),
      schema(item('integer', [1])),
    ]) {
      expect(
        compare(base, doc({ '/a': { post: operation({ tags: unsupported }) } })),
      ).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });
});
