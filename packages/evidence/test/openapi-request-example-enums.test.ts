import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_EXAMPLE_ENUMS_VERSION,
  compareOpenApiRequestExampleEnums,
} from '../src/openapi-request-example-enums.js';

const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const request = (properties: Record<string, unknown>, samples: Record<string, unknown>) => ({
  requestBody: {
    content: {
      'application/json': {
        schema: { type: 'object', properties },
        examples: Object.fromEntries(
          Object.entries(samples).map(([name, value]) => [name, { value }]),
        ),
      },
    },
  },
});
const enumSchema = (type: string, values: unknown[]) => ({ type, enum: values });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestExampleEnums(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_REQUEST_EXAMPLE_ENUMS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request example enum comparison', () => {
  it('uses head examples and reports retained values outside a revised enum without exposing values', () => {
    const before = doc({
      '/orders': {
        post: request(
          { status: enumSchema('string', ['open', 'closed']) },
          { sample: { status: 'closed' } },
        ),
      },
    });
    const after = doc({
      '/orders': {
        post: request({ status: enumSchema('string', ['open']) }, { sample: { status: 'closed' } }),
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'invalid-request-example-enum',
          path: '/orders',
          method: 'post',
          mediaType: 'application/json',
          exampleName: 'sample',
          property: 'status',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(JSON.stringify(compare(before, after))).not.toContain('closed');
  });

  it('distinguishes primitive types, including number and string lookalikes, null, and booleans', () => {
    const properties = {
      numeric: enumSchema('number', [1]),
      textual: enumSchema('string', ['1']),
      empty: enumSchema('null', [null]),
      flag: enumSchema('boolean', [true]),
    };
    const baseline = { numeric: 1, textual: '1', empty: null, flag: true };
    const head = { numeric: '1', textual: 1, empty: 'null', flag: 'true' };
    const result = compare(
      doc({ '/typed': { post: request(properties, { sample: baseline }) } }),
      doc({ '/typed': { post: request(properties, { sample: head }) } }),
    );
    expect(result.diagnostics).toMatchObject([
      { property: 'empty' },
      { property: 'flag' },
      { property: 'numeric' },
      { property: 'textual' },
    ]);
  });

  it('detects equal-sized enum substitutions, independent of schema and example ordering', () => {
    const before = doc({
      '/b': {
        post: request(
          { state: enumSchema('string', ['a', 'b']) },
          { two: { state: 'b' }, one: { state: 'a' } },
        ),
      },
    });
    const after = doc({
      '/b': {
        post: request(
          { state: enumSchema('string', ['c', 'a']) },
          { one: { state: 'a' }, two: { state: 'b' } },
        ),
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { exampleName: 'two', property: 'state' },
    ]);
  });

  it('matches path, method, media type, and example key independently', () => {
    const old = doc({
      '/same': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: { type: 'object', properties: { s: enumSchema('string', ['a', 'b']) } },
                examples: { keep: { value: { s: 'b' } } },
              },
              'application/problem+json': {
                schema: { type: 'object', properties: { s: enumSchema('string', ['a', 'b']) } },
                examples: { keep: { value: { s: 'b' } } },
              },
            },
          },
        },
        put: request({ s: enumSchema('string', ['a', 'b']) }, { keep: { s: 'b' } }),
      },
    });
    const head = doc({
      '/same': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: { type: 'object', properties: { s: enumSchema('string', ['a']) } },
                examples: { renamed: { value: { s: 'b' } } },
              },
              'application/problem+json': {
                schema: { type: 'object', properties: { s: enumSchema('string', ['a']) } },
                examples: { keep: { value: { s: 'b' } } },
              },
            },
          },
        },
        put: request({ s: enumSchema('string', ['a']) }, { keep: { s: 'b' } }),
      },
    });
    expect(compare(old, head).diagnostics).toMatchObject([
      { method: 'post', mediaType: 'application/problem+json', exampleName: 'keep' },
      { method: 'put', mediaType: 'application/json', exampleName: 'keep' },
    ]);
  });

  it('ignores already invalid baseline examples and non-retained examples', () => {
    const before = doc({
      '/x': {
        post: request(
          { s: enumSchema('string', ['ok']) },
          {
            preexisting: { s: 'bad-old' },
            changed: { s: 'ok' },
            dropped: { s: 'ok' },
          },
        ),
      },
    });
    const after = doc({
      '/x': {
        post: request(
          { s: enumSchema('string', ['ok']) },
          {
            preexisting: { s: 'bad-new' },
            changed: { s: 'bad-new' },
            added: { s: 'bad-new' },
          },
        ),
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { exampleName: 'changed', property: 's' },
    ]);
  });

  it('skips missing properties, incomplete or external examples, unsupported property schemas, and missing enums', () => {
    const before = doc({
      '/x': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    absent: enumSchema('string', ['a', 'b']),
                    incomplete: enumSchema('string', ['a', 'b']),
                    external: enumSchema('string', ['a', 'b']),
                    ref: enumSchema('string', ['a', 'b']),
                    plain: { type: 'string' },
                  },
                },
                examples: {
                  sample: { value: { incomplete: 'a', external: 'a', ref: 'a', plain: 'x' } },
                  noValue: { summary: 'not a complete inline example' },
                  remote: { externalValue: 'https://example.invalid/x' },
                },
              },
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
                schema: {
                  type: 'object',
                  properties: {
                    absent: enumSchema('string', ['a']),
                    incomplete: enumSchema('string', ['a']),
                    external: enumSchema('string', ['a']),
                    ref: { $ref: '#/components/schemas/Status' },
                    plain: { type: 'string', enum: ['x'] },
                  },
                },
                examples: {
                  sample: { value: { ref: 'z', plain: 'z' } },
                  noValue: { summary: 'still incomplete' },
                  remote: { externalValue: 'https://example.invalid/y' },
                },
              },
            },
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('returns inconclusive for unsupported document structures and bounds decoded graphs', () => {
    const valid = doc({
      '/x': { post: request({ s: enumSchema('string', ['a']) }, { sample: { s: 'a' } }) },
    });
    expect(
      compare(
        valid,
        doc({ '/x': { post: { requestBody: { $ref: '#/components/requestBodies/X' } } } }),
      ),
    ).toEqual(inconclusive);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, valid)).toThrow('invalid or oversized input');
  });

  it('keeps output stable and does not mutate inputs', () => {
    const before = doc({
      '/z': {
        post: request(
          { b: enumSchema('integer', [1, 2]), a: enumSchema('string', ['x', 'y']) },
          { two: { b: 2, a: 'y' } },
        ),
      },
    });
    const after = doc({
      '/z': {
        post: request(
          { a: enumSchema('string', ['x']), b: enumSchema('integer', [1]) },
          { two: { a: 'y', b: 2 } },
        ),
      },
    });
    const snapshot = structuredClone(before);
    const result = compare(before, after);
    expect(before).toEqual(snapshot);
    expect(result.diagnostics).toMatchObject([{ property: 'a' }, { property: 'b' }]);
  });
});
