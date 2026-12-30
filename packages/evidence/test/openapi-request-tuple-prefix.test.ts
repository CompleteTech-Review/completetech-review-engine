import { describe, expect, it } from 'vitest';
import {
  compareOpenApiRequestTuplePrefix as compare,
  OPENAPI_REQUEST_TUPLE_PREFIX_VERSION as version,
} from '../src/openapi-request-tuple-prefix.js';

const doc = (schema: unknown, media = 'application/json', path = '/items', method = 'post') => ({
  openapi: '3.1.0',
  paths: { [path]: { [method]: { requestBody: { content: { [media]: { schema } } } } } },
});
const array = (prefixItems: unknown[], extra: Record<string, unknown> = {}) => ({
  type: 'array',
  prefixItems,
  ...extra,
});
const result = (diagnostics: unknown[]) => ({
  validatorVersion: version,
  status: 'complete',
  diagnostics,
});
const finding = (
  position: number,
  removedTypes: string[],
  witnessLength: number,
  mediaType = 'application/json',
) => ({
  code: 'narrowed-request-tuple-position',
  path: '/items',
  method: 'post',
  mediaType,
  position,
  removedTypes,
  witnessLength,
  evidenceLevel: 'static_tool',
});
const inconclusive = {
  validatorVersion: version,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request tuple prefix comparison', () => {
  it('reports a primitive restriction introduced at an existing position', () => {
    expect(
      compare(
        doc(array([{ type: 'string' }])),
        doc(array([{ type: 'string' }, { type: 'number' }])),
      ),
    ).toEqual(result([finding(1, ['array', 'boolean', 'null', 'object', 'string'], 2)]));
  });
  it('compares swapped positions independently', () => {
    expect(
      compare(
        doc(array([{ type: 'string' }, { type: 'number' }])),
        doc(array([{ type: 'number' }, { type: 'string' }])),
      ).diagnostics,
    ).toEqual([finding(0, ['string'], 1), finding(1, ['number'], 2)]);
  });
  it('reports narrowing and recognizes integer as a subset of number', () => {
    expect(
      compare(doc(array([{ type: 'number' }])), doc(array([{ type: 'integer' }]))).diagnostics,
    ).toEqual([finding(0, ['number'], 1)]);
    expect(compare(doc(array([{ type: 'integer' }])), doc(array([{ type: 'number' }])))).toEqual(
      result([]),
    );
  });
  it('ignores positions that cannot be reached by a previously valid length', () => {
    expect(
      compare(
        doc(array([{ type: 'string' }], { maxItems: 1 })),
        doc(array([{ type: 'string' }, { type: 'boolean' }], { maxItems: 1 })),
      ),
    ).toEqual(result([]));
    expect(compare(doc(array([], { items: false })), doc(array([{ type: 'string' }])))).toEqual(
      result([]),
    );
  });
  it('does not report permitted widening and compares exact media type, path and method', () => {
    expect(compare(doc(array([{ type: 'integer' }])), doc(array([{ type: 'number' }])))).toEqual(
      result([]),
    );
    expect(
      compare(
        doc(array([{ type: 'string' }]), 'application/json'),
        doc(array([{ type: 'integer' }]), 'application/problem+json'),
      ),
    ).toEqual(result([]));
    expect(
      compare(
        doc(array([{ type: 'string' }]), 'application/json', '/old'),
        doc(array([{ type: 'integer' }]), 'application/json', '/new'),
      ),
    ).toEqual(result([]));
  });
  it('uses supported minItems, maxItems and items to establish a concrete witness length', () => {
    expect(
      compare(
        doc(array([], { items: { type: 'string' }, minItems: 3, maxItems: 4 })),
        doc(array([{ type: 'integer' }], { minItems: 2, maxItems: 5 })),
      ),
    ).toEqual(result([finding(0, ['string'], 3)]));
  });
  it('returns inconclusive for references, composition and malformed positional schemas', () => {
    const old = doc(array([{ type: 'string' }]));
    for (const schema of [
      { $ref: '#/components/schemas/A' },
      { type: 'array', prefixItems: [{ oneOf: [{ type: 'string' }, { type: 'number' }] }] },
      { type: 'array', prefixItems: [{ type: ['string', 'null'] }] },
      { type: 'array', items: { $ref: '#/components/schemas/A' } },
    ])
      expect(compare(old, doc(schema))).toEqual(inconclusive);
  });
  it('caps evidence at static_tool and does not mutate inputs', () => {
    const before = doc(array([]));
    const after = doc(array([{ type: 'boolean' }]));
    const snapshot = structuredClone(before);
    expect(compare(before, after).diagnostics[0]).toMatchObject({ evidenceLevel: 'static_tool' });
    expect(before).toEqual(snapshot);
  });
});
