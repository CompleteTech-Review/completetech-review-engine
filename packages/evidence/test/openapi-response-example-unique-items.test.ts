import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_EXAMPLE_UNIQUE_ITEMS_MAX_ARRAY_ITEMS,
  OPENAPI_RESPONSE_EXAMPLE_UNIQUE_ITEMS_VERSION,
  compareOpenApiResponseExampleUniqueItems,
} from '../src/openapi-response-example-unique-items.js';

const doc = (uniqueItems: unknown, value: unknown, exampleId = 'sample') => ({
  openapi: '3.1.0',
  paths: {
    '/items': {
      get: {
        responses: {
          '200': {
            content: {
              'application/json': {
                schema: {
                  type: 'array',
                  items: { type: 'object' },
                  ...(uniqueItems === undefined ? {} : { uniqueItems }),
                },
                examples: { [exampleId]: { value } },
              },
            },
          },
        },
      },
    },
  },
});

const empty = (diagnostics: unknown[] = []) => ({
  validatorVersion: OPENAPI_RESPONSE_EXAMPLE_UNIQUE_ITEMS_VERSION,
  status: 'complete',
  diagnostics,
});

const diagnostic = (duplicateIndices: number[][]) => ({
  code: 'duplicate-response-example-array-items',
  path: '/items',
  method: 'get',
  status: '200',
  mediaType: 'application/json',
  exampleId: 'sample',
  duplicateIndices,
  evidenceLevel: 'static_tool',
});

const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseExampleUniqueItems(before, after);

describe('offline OpenAPI response example uniqueItems', () => {
  it('finds structural duplicates in nested values without returning payloads', () => {
    const result = compare(
      doc(false, []),
      doc(true, [{ b: [1, true], a: null }, { a: null, b: [1, true] }, [1, 2], [2, 1]]),
    );
    expect(result).toEqual(empty([diagnostic([[0, 1]])]));
    expect(JSON.stringify(result)).not.toContain('"b"');
  });

  it('detects enforcement introduced on an unchanged example', () => {
    const example = [{ id: 1 }, { id: 1 }];
    expect(compare(doc(false, example), doc(true, example))).toEqual(empty([diagnostic([[0, 1]])]));
  });

  it('distinguishes types and preserves array order', () => {
    expect(
      compare(doc(false, []), doc(true, [1, true, '1', [1, 2], [2, 1], { x: 1 }, { x: 1 }])),
    ).toEqual(empty([diagnostic([[5, 6]])]));
  });

  it('reports only newly introduced duplicate pairs and no finding after removal', () => {
    expect(compare(doc(true, ['a', 'a', 'b']), doc(true, ['a', 'a', 'b', 'b']))).toEqual(
      empty([diagnostic([[2, 3]])]),
    );
    expect(compare(doc(true, ['a', 'a']), doc(true, ['a', 'b']))).toEqual(empty());
  });

  it('uses named examples and ignores examples whose response schema is not unique', () => {
    expect(compare(doc(false, []), doc(true, [1, 1], 'orders'))).toEqual(
      empty([
        {
          ...diagnostic([[0, 1]]),
          exampleId: 'orders',
        },
      ]),
    );
    expect(compare(doc(false, [1, 1]), doc(false, [1, 1]))).toEqual(empty());
  });

  it('returns inconclusive for unsupported schemas and oversized example arrays', () => {
    const unsupported = doc(false, [1, 1]);
    (
      unsupported.paths['/items'].get.responses['200'].content['application/json'].schema as Record<
        string,
        unknown
      >
    ).anyOf = [];
    (
      unsupported.paths['/items'].get.responses['200'].content['application/json'].schema as Record<
        string,
        unknown
      >
    ).uniqueItems = true;
    expect(compare(doc(false, []), unsupported).status).toBe('inconclusive');
    const long = Array.from(
      { length: OPENAPI_RESPONSE_EXAMPLE_UNIQUE_ITEMS_MAX_ARRAY_ITEMS + 1 },
      (_, i) => i,
    );
    expect(() => compare(doc(false, []), doc(true, long))).toThrow('invalid or oversized input');
  });
});
