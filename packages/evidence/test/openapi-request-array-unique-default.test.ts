import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_ARRAY_UNIQUE_DEFAULT_VERSION,
  compareOpenApiRequestArrayUniqueDefaults,
} from '../src/openapi-request-array-unique-default.js';

const doc = (properties: Record<string, unknown>, method = 'post') => ({
  openapi: '3.1.0',
  paths: {
    '/items': {
      [method]: {
        requestBody: {
          content: { 'application/json': { schema: { type: 'object', properties } } },
        },
      },
    },
  },
});
const array = (defaultValue: unknown[], uniqueItems?: boolean, itemType?: string) => ({
  type: 'array',
  ...(itemType ? { items: { type: itemType } } : {}),
  default: defaultValue,
  ...(uniqueItems === undefined ? {} : { uniqueItems }),
});
const compare = compareOpenApiRequestArrayUniqueDefaults;

describe('OpenAPI request array unique defaults', () => {
  it('reports repeated number and boolean defaults after enabling uniqueness', () => {
    expect(
      compare(
        doc({ numbers: array([4, 4], false, 'number'), flags: array([true, true]) }),
        doc({ numbers: array([4, 4], true, 'number'), flags: array([true, true], true) }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_REQUEST_ARRAY_UNIQUE_DEFAULT_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'duplicate-array-default-with-unique-items',
          path: '/items',
          method: 'post',
          property: 'flags',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'duplicate-array-default-with-unique-items',
          path: '/items',
          method: 'post',
          property: 'numbers',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('uses typed equality and requires the default to remain unchanged', () => {
    const before = doc({
      distinct: array([1, 2]),
      removed: array([1, 1]),
      changed: array([1, 1]),
      oldInvalid: array([1, 1], true),
      invalidByMax: { ...array([1, 1]), maxItems: 1 },
    });
    const after = doc({
      distinct: array([1, 2], true),
      changed: array([1, 2], true),
      oldInvalid: array([1, 1], true),
      invalidByMax: { ...array([1, 1], true), maxItems: 1 },
      typed: array(['1', 1], true),
    });
    expect(compare(before, after).diagnostics).toEqual([]);
    expect(
      compare(doc({ typed: array(['1', 1]) }), doc({ typed: array(['1', 1], true) })).diagnostics,
    ).toEqual([]);
  });

  it('treats omitted and false uniqueItems as equivalent and requires actual duplicates', () => {
    expect(
      compare(doc({ repeated: array(['a', 'a']) }), doc({ repeated: array(['a', 'a'], true) }))
        .diagnostics,
    ).toHaveLength(1);
    expect(
      compare(doc({ distinct: array(['a', 'b']) }), doc({ distinct: array(['a', 'b'], true) }))
        .diagnostics,
    ).toEqual([]);
    expect(
      compare(
        doc({ repeated: array([true, true], false) }),
        doc({ repeated: array([true, true], true) }),
      ).diagnostics,
    ).toHaveLength(1);
  });

  it('does not compare changed operations or properties and returns inconclusive for unsupported shapes', () => {
    expect(
      compare(doc({ values: array([1, 1]) }, 'post'), doc({ values: array([1, 1], true) }, 'put'))
        .diagnostics,
    ).toEqual([]);
    const invalid = doc({
      nested: { type: 'array', items: { type: 'array' }, default: [[1], [1]], uniqueItems: true },
    });
    expect(compare(invalid, doc({}))).toEqual({
      validatorVersion: OPENAPI_REQUEST_ARRAY_UNIQUE_DEFAULT_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(
      compare(doc({ values: { type: 'array', default: [1, 1], uniqueItems: 'true' } }), doc({}))
        .status,
    ).toBe('inconclusive');
    expect(
      compare(
        doc({
          values: { type: 'array', items: { $ref: '#/components/schemas/X' }, default: [1, 1] },
        }),
        doc({}),
      ).status,
    ).toBe('inconclusive');
  });

  it('caps default length and never returns default values', () => {
    const result = compare(
      doc({ values: array(Array.from({ length: 101 }, () => 'secret')) }),
      doc({
        values: array(
          Array.from({ length: 101 }, () => 'secret'),
          true,
        ),
      }),
    );
    expect(result.status).toBe('inconclusive');
    expect(JSON.stringify(result)).not.toContain('secret');
  });
});
