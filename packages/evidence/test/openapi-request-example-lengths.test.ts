import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_EXAMPLE_LENGTHS_VERSION,
  compareOpenApiRequestExampleLengths,
} from '../src/openapi-request-example-lengths.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });
const body = (properties: Record<string, unknown>, examples: Record<string, unknown>) => ({
  content: {
    'application/json': {
      schema: { type: 'object', properties },
      examples,
    },
  },
});
const stringSchema = (limits: Record<string, unknown> = {}) => ({ type: 'string', ...limits });
const example = (value: Record<string, unknown>) => ({ value });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestExampleLengths(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_REQUEST_EXAMPLE_LENGTHS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request example string lengths', () => {
  it('reports unchanged retained strings newly outside tightened bounds', () => {
    const before = doc({
      '/items': {
        post: {
          requestBody: body(
            { name: stringSchema({ minLength: 1, maxLength: 12 }), alias: stringSchema() },
            { sample: example({ name: 'Ada', alias: 'same' }) },
          ),
        },
      },
    });
    const after = doc({
      '/items': {
        post: {
          requestBody: body(
            { name: stringSchema({ minLength: 4 }), alias: stringSchema({ maxLength: 3 }) },
            { sample: example({ name: 'Ada', alias: 'same' }) },
          ),
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_LENGTHS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-request-example-string-length',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          exampleName: 'sample',
          property: 'alias',
          limit: 'maxLength',
          valueLength: 4,
          constraint: 3,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'invalid-request-example-string-length',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          exampleName: 'sample',
          property: 'name',
          limit: 'minLength',
          valueLength: 3,
          constraint: 4,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('counts Unicode code points without normalization, including supplementary and combining characters', () => {
    const before = doc({
      '/unicode': {
        post: {
          requestBody: body(
            { emoji: stringSchema(), composed: stringSchema() },
            { sample: example({ emoji: '🙂', composed: 'e\u0301' }) },
          ),
        },
      },
    });
    const after = doc({
      '/unicode': {
        post: {
          requestBody: body(
            { emoji: stringSchema({ minLength: 2 }), composed: stringSchema({ maxLength: 1 }) },
            { sample: example({ emoji: '🙂', composed: 'e\u0301' }) },
          ),
        },
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { property: 'composed', limit: 'maxLength', valueLength: 2, constraint: 1 },
      { property: 'emoji', limit: 'minLength', valueLength: 1, constraint: 2 },
    ]);
  });

  it('handles empty strings, zero and exact limits without false positives', () => {
    const before = doc({
      '/limits': {
        post: {
          requestBody: body(
            { empty: stringSchema(), exact: stringSchema({ minLength: 2, maxLength: 2 }) },
            { sample: example({ empty: '', exact: 'ok' }) },
          ),
        },
      },
    });
    const exact = doc({
      '/limits': {
        post: {
          requestBody: body(
            {
              empty: stringSchema({ minLength: 0, maxLength: 0 }),
              exact: stringSchema({ minLength: 2, maxLength: 2 }),
            },
            { sample: example({ empty: '', exact: 'ok' }) },
          ),
        },
      },
    });
    expect(compare(before, exact).diagnostics).toEqual([]);
    const newlyInvalid = doc({
      '/limits': {
        post: {
          requestBody: body(
            { empty: stringSchema({ minLength: 1 }), exact: stringSchema({ maxLength: 1 }) },
            { sample: example({ empty: '', exact: 'ok' }) },
          ),
        },
      },
    });
    expect(compare(before, newlyInvalid).diagnostics).toHaveLength(2);
  });

  it('requires exact operation, media, example name, property, and unchanged string value matches', () => {
    const before = doc({
      '/x': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: { type: 'object', properties: { a: stringSchema() } },
                examples: { kept: example({ a: 'long' }), renamed: example({ a: 'long' }) },
              },
              'text/plain': { schema: {}, examples: { kept: example({ a: 'long' }) } },
            },
          },
        },
      },
    });
    const after = doc({
      '/x': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: { type: 'object', properties: { a: stringSchema({ maxLength: 2 }) } },
                examples: { kept: example({ a: 'long' }), newName: example({ a: 'long' }) },
              },
              'text/plain': { schema: {}, examples: { kept: example({ a: 'long' }) } },
            },
          },
        },
        get: {
          requestBody: body(
            { a: stringSchema({ maxLength: 1 }) },
            { kept: example({ a: 'long' }) },
          ),
        },
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      {
        path: '/x',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'kept',
        property: 'a',
      },
    ]);
  });

  it('ignores preexisting violations, changed values, removed or added examples and non-string properties', () => {
    const before = doc({
      '/x': {
        post: {
          requestBody: body(
            {
              bad: stringSchema({ maxLength: 2 }),
              changed: stringSchema(),
              kind: { type: 'integer' },
            },
            { sample: example({ bad: 'long', changed: 'old', kind: '7', absent: 'gone' }) },
          ),
        },
      },
    });
    const after = doc({
      '/x': {
        post: {
          requestBody: body(
            {
              bad: stringSchema({ maxLength: 1 }),
              changed: stringSchema({ maxLength: 1 }),
              kind: { type: 'integer' },
            },
            {
              sample: example({ bad: 'long', changed: 'new', kind: '7' }),
              added: example({ changed: 'long' }),
            },
          ),
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('keeps response changes outside the request comparison', () => {
    const before = doc({
      '/x': {
        post: {
          requestBody: body({ a: stringSchema() }, { sample: example({ a: 'long' }) }),
          responses: {},
        },
      },
    });
    const after = doc({
      '/x': {
        post: {
          requestBody: body({ a: stringSchema() }, { sample: example({ a: 'long' }) }),
          responses: {
            '200': {
              content: { 'application/json': { schema: { type: 'string', maxLength: 1 } } },
            },
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('returns inconclusive for external examples, unresolved refs, compositions and malformed limits', () => {
    const valid = doc({
      '/x': {
        post: { requestBody: body({ a: stringSchema() }, { sample: example({ a: 'long' }) }) },
      },
    });
    const cases = [
      doc({
        '/x': {
          post: {
            requestBody: body(
              { a: stringSchema() },
              { ext: { externalValue: 'https://example.invalid/x' } },
            ),
          },
        },
      }),
      doc({ '/x': { post: { requestBody: { $ref: '#/components/requestBodies/X' } } } }),
      doc({
        '/x': {
          post: {
            requestBody: body(
              { a: { allOf: [stringSchema()] } },
              { sample: example({ a: 'long' }) },
            ),
          },
        },
      }),
      doc({
        '/x': {
          post: {
            requestBody: body(
              { a: stringSchema({ minLength: -1 }) },
              { sample: example({ a: 'long' }) },
            ),
          },
        },
      }),
      doc({
        '/x': {
          post: {
            requestBody: body(
              { a: stringSchema({ minLength: 4, maxLength: 2 }) },
              { sample: example({ a: 'long' }) },
            ),
          },
        },
      }),
    ];
    for (const candidate of cases) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('bounds decoded inputs, rejects cycles, is deterministic, and omits example contents', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
    const before = doc({
      '/x': {
        post: {
          requestBody: body({ a: stringSchema() }, { sample: example({ a: 'private-payload' }) }),
        },
      },
    });
    const after = doc({
      '/x': {
        post: {
          requestBody: body(
            { a: stringSchema({ maxLength: 1 }) },
            { sample: example({ a: 'private-payload' }) },
          ),
        },
      },
    });
    const result = compare(before, after);
    expect(compare(structuredClone(before), structuredClone(after))).toEqual(result);
    expect(JSON.stringify(result)).not.toContain('private-payload');
  });
});
