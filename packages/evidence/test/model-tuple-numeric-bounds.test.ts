import { describe, expect, it } from 'vitest';
import {
  MODEL_TUPLE_NUMERIC_BOUNDS_SCHEMA_DIALECT,
  MODEL_TUPLE_NUMERIC_BOUNDS_VERSION,
  compareModelTupleNumericBounds,
} from '../src/model-tuple-numeric-bounds.js';

const root = (schema: unknown) => ({
  $schema: MODEL_TUPLE_NUMERIC_BOUNDS_SCHEMA_DIALECT,
  ...(schema as object),
});
const tuple = (...prefixItems: unknown[]) => ({ type: 'array', prefixItems, items: false });
const object = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const number = (bounds: Record<string, unknown> = {}) => ({ type: 'number', ...bounds });
const integer = (bounds: Record<string, unknown> = {}) => ({ type: 'integer', ...bounds });

describe('ModelGuard tuple numeric bounds comparison', () => {
  it('compares nested tuple positions with typed paths and distinguishes new from tighter bounds', () => {
    const before = root(
      object({
        '0': tuple(
          number(),
          object({ '7': integer({ minimum: 0 }), score: number({ maximum: 10 }) }),
        ),
        '0.1': tuple(number({ minimum: 1 })),
      }),
    );
    const after = root(
      object({
        '0': tuple(
          number({ minimum: 2 }),
          object({ '7': integer({ exclusiveMinimum: 0 }), score: number({ maximum: 5 }) }),
        ),
        '0.1': tuple(number({ minimum: 0 })),
      }),
    );
    expect(compareModelTupleNumericBounds(before, after)).toEqual({
      validatorVersion: MODEL_TUPLE_NUMERIC_BOUNDS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'newly-constrained-minimum',
          path: [
            { kind: 'property', name: '0' },
            { kind: 'tuple', index: 0 },
          ],
          afterBound: { value: 2, exclusive: false },
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'tightened-minimum',
          path: [
            { kind: 'property', name: '0' },
            { kind: 'tuple', index: 1 },
            { kind: 'property', name: '7' },
          ],
          beforeBound: { value: 0, exclusive: false },
          afterBound: { value: 0, exclusive: true },
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'tightened-maximum',
          path: [
            { kind: 'property', name: '0' },
            { kind: 'tuple', index: 1 },
            { kind: 'property', name: 'score' },
          ],
          beforeBound: { value: 10, exclusive: false },
          afterBound: { value: 5, exclusive: false },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('ignores widening, added tuple positions, changed primitive types, and homogeneous array controls', () => {
    const before = root(tuple(number({ minimum: 1 }), integer({ maximum: 10 })));
    const after = root(
      tuple(number({ minimum: 0 }), number({ maximum: 1 }), integer({ minimum: 99 })),
    );
    expect(compareModelTupleNumericBounds(before, after).diagnostics).toEqual([]);
    expect(
      compareModelTupleNumericBounds(
        root(object({ amount: number() })),
        root(object({ amount: number({ minimum: 5 }) })),
      ).diagnostics,
    ).toEqual([]);
  });

  it('reports exclusive equal-endpoint tightening and new maximum separately', () => {
    const before = root(tuple(number({ minimum: 2 }), integer()));
    const after = root(tuple(number({ exclusiveMinimum: 2 }), integer({ maximum: 8 })));
    expect(compareModelTupleNumericBounds(before, after).diagnostics).toEqual([
      {
        code: 'tightened-minimum',
        path: [{ kind: 'tuple', index: 0 }],
        beforeBound: { value: 2, exclusive: false },
        afterBound: { value: 2, exclusive: true },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'newly-constrained-maximum',
        path: [{ kind: 'tuple', index: 1 }],
        afterBound: { value: 8, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns inconclusive for references, compositions, impossible intervals, malformed dialects, and oversized inputs', () => {
    const base = root(tuple(number()));
    const invalid = [
      { ...base, prefixItems: [{ $ref: '#/$defs/n' }] },
      root(tuple({ anyOf: [number(), integer()] })),
      root(tuple(number({ minimum: 3, maximum: 2 }))),
      root({ type: 'array', items: number() }),
      { type: 'array', prefixItems: [number()], items: false },
      root({
        type: 'array',
        prefixItems: Array.from({ length: 1001 }, () => number()),
        items: false,
      }),
    ];
    for (const candidate of invalid)
      expect(compareModelTupleNumericBounds(base, candidate)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
  });
});
