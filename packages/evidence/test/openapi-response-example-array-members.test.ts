import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_EXAMPLE_ARRAY_MEMBERS_VERSION,
  compareOpenApiResponseExampleArrayMembers,
} from '../src/openapi-response-example-array-members.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const enumArray = (type: 'string' | 'integer' | 'number', values: unknown[]) => ({
  type: 'array',
  items: { type, enum: values },
});
const response = (schema: unknown, value: unknown) => ({
  description: 'Response',
  content: {
    'application/json': {
      schema: { type: 'object', properties: { tags: schema } },
      examples: { sample: { value: { tags: value } } },
    },
  },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseExampleArrayMembers(before, after);
const positions = (indices: number[]) => ({
  code: 'invalid-response-example-array-enum',
  path: '/items',
  method: 'get',
  status: '200',
  mediaType: 'application/json',
  exampleName: 'sample',
  property: 'tags',
  indices,
  evidenceLevel: 'static_tool',
});

describe('offline OpenAPI response array item enum fit', () => {
  it('reports repeated newly invalid values by every position and keeps scalar types distinct', () => {
    const before = doc({
      '/items': {
        get: {
          responses: { '200': response(enumArray('string', ['a', 'b']), ['b', 'a', 'b', '0', 0]) },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: { '200': response(enumArray('string', ['a']), ['b', 'a', 'b', '0', 0]) },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([positions([0, 2])]);
  });

  it('supports numeric enums and an empty retained array', () => {
    const unchanged = doc({
      '/items': { get: { responses: { '200': response(enumArray('integer', [1]), []) } } },
    });
    expect(compare(unchanged, unchanged).diagnostics).toEqual([]);
    const before = doc({
      '/items': {
        get: { responses: { '200': response(enumArray('number', [0, 1, 2]), [0, 1, 2]) } },
      },
    });
    const after = doc({
      '/items': { get: { responses: { '200': response(enumArray('number', [0, 2]), [0, 1, 2]) } } },
    });
    expect(compare(before, after).diagnostics).toEqual([positions([1])]);
  });

  it('ignores a member that was already outside the old enum', () => {
    const before = doc({
      '/items': {
        get: { responses: { '200': response(enumArray('string', ['a', 'b']), ['x', 'b']) } },
      },
    });
    const after = doc({
      '/items': { get: { responses: { '200': response(enumArray('string', ['a']), ['x', 'b']) } } },
    });
    expect(compare(before, after).diagnostics).toEqual([positions([1])]);
  });

  it('matches path, verb, status, media and example key, and requires unchanged array values', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response(enumArray('string', ['a', 'b']), ['b']),
            '201': response(enumArray('string', ['a', 'b']), ['b']),
          },
        },
      },
      '/other': { get: { responses: { '200': response(enumArray('string', ['a', 'b']), ['b']) } } },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': response(enumArray('string', ['a']), ['a']),
            '201': response(enumArray('string', ['a', 'b']), ['b']),
          },
        },
      },
      '/other': { post: { responses: { '200': response(enumArray('string', ['a']), ['b']) } } },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('does not report reordered allowed values or leak example contents', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response(enumArray('string', ['private-a', 'private-b']), ['private-b']),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': response(enumArray('string', ['private-b', 'private-a']), ['private-b']),
          },
        },
      },
    });
    const result = compare(before, after);
    expect(result.diagnostics).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('private-');
    expect(result.validatorVersion).toBe(OPENAPI_RESPONSE_EXAMPLE_ARRAY_MEMBERS_VERSION);
  });

  it('returns inconclusive for unsupported item references', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response({ type: 'array', items: { $ref: '#/components/schemas/Tag' } }, ['b']),
          },
        },
      },
    });
    const after = doc({
      '/items': { get: { responses: { '200': response(enumArray('string', ['a']), ['b']) } } },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_ARRAY_MEMBERS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
