import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_ARRAY_ITEMS_VERSION,
  compareOpenApiResponseArrayItems,
} from '../src/openapi-response-array-items.js';

const doc = (
  items: unknown,
  options: { status?: string; openapi?: string; array?: object } = {},
) => ({
  openapi: options.openapi ?? '3.1.0',
  paths: {
    '/items': {
      get: {
        responses: {
          [options.status ?? '200']: {
            content: {
              'application/json': {
                schema: { type: 'array', ...options.array, items },
              },
            },
          },
        },
      },
    },
  },
});
const result = (diagnostics: unknown[]) => ({
  validatorVersion: OPENAPI_RESPONSE_ARRAY_ITEMS_VERSION,
  status: 'complete',
  diagnostics,
});
const diagnostic = {
  code: 'expanded-response-array-item-type',
  path: '/items',
  method: 'get',
  status: '200',
  mediaType: 'application/json',
  evidenceLevel: 'static_tool',
};
const compare = compareOpenApiResponseArrayItems;

describe('offline OpenAPI response array item expansion', () => {
  it('reports integer to number and removal of an explicit item constraint', () => {
    expect(compare(doc({ type: 'integer' }), doc({ type: 'number' }))).toEqual(
      result([{ ...diagnostic, beforeType: 'integer', afterType: 'number' }]),
    );
    expect(compare(doc({ type: 'string', minLength: 3 }), doc({ type: 'string' }))).toEqual(
      result([{ ...diagnostic, beforeType: 'string', afterType: 'string' }]),
    );
  });

  it('does not report number to integer, unchanged, or tighter item contracts', () => {
    expect(compare(doc({ type: 'number' }), doc({ type: 'integer' }))).toEqual(result([]));
    expect(
      compare(doc({ type: 'string', minLength: 2 }), doc({ type: 'string', minLength: 4 })),
    ).toEqual(result([]));
  });

  it('reports OpenAPI 3.0 nullable item expansion', () => {
    expect(
      compare(
        doc({ type: 'string' }, { openapi: '3.0.3' }),
        doc({ type: 'string', nullable: true }, { openapi: '3.0.3' }),
      ),
    ).toEqual(result([{ ...diagnostic, beforeType: 'string', afterType: 'string' }]));
  });

  it('ignores array length and uniqueness and matches exact status and media type', () => {
    const before = doc({ type: 'integer' }, { array: { minItems: 1, uniqueItems: true } });
    const after = doc({ type: 'number' }, { array: { maxItems: 0, uniqueItems: false } });
    expect(compare(before, after)).toEqual(
      result([{ ...diagnostic, beforeType: 'integer', afterType: 'number' }]),
    );
    expect(compare(before, doc({ type: 'number' }, { status: '201' }))).toEqual(result([]));
  });

  it('does not compare tuples or composed items and makes unresolved references inconclusive', () => {
    const inconclusive = {
      validatorVersion: OPENAPI_RESPONSE_ARRAY_ITEMS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
    expect(
      compare(doc([{ type: 'integer' }, { type: 'string' }]), doc({ type: 'number' })),
    ).toEqual(inconclusive);
    expect(compare(doc({ allOf: [{ type: 'integer' }] }), doc({ type: 'number' }))).toEqual(
      inconclusive,
    );
    expect(compare(doc({ $ref: '#/components/schemas/Item' }), doc({ type: 'number' }))).toEqual(
      inconclusive,
    );
  });
});
