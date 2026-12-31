import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_IMPOSSIBLE_OBJECT_VERSION,
  compareModelOutputImpossibleObjects,
} from '../src/model-output-impossible-object.js';

const object = (properties: Record<string, unknown>, options: Record<string, unknown> = {}) => ({
  type: 'object',
  properties,
  ...options,
});
const leaf = { type: 'string' };
const inconclusive = {
  validatorVersion: MODEL_OUTPUT_IMPOSSIBLE_OBJECT_VERSION,
  status: 'inconclusive',
  evidenceLevel: 'model_inferred',
  diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
} as const;

describe('ModelGuard impossible object output comparison', () => {
  it('reports a newly excessive required count and the exact contradictory limits', () => {
    const before = object({ a: leaf, b: leaf }, { required: ['a'], maxProperties: 2 });
    const after = object({ a: leaf, b: leaf }, { required: ['a', 'b', 'a'], maxProperties: 1 });
    expect(compareModelOutputImpossibleObjects(before, after)).toEqual({
      validatorVersion: MODEL_OUTPUT_IMPOSSIBLE_OBJECT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'required-exceeds-max-properties',
          path: [],
          requiredCount: 2,
          maxProperties: 1,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('does not report exact equality, feasible constraints, or unchanged impossibility', () => {
    const equal = object({ a: leaf, b: leaf }, { required: ['a', 'b'], maxProperties: 2 });
    expect(
      compareModelOutputImpossibleObjects(object({ a: leaf, b: leaf }), equal).diagnostics,
    ).toEqual([]);
    expect(
      compareModelOutputImpossibleObjects(
        object({ a: leaf }, { minProperties: 2 }),
        object({ a: leaf }, { minProperties: 2 }),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compareModelOutputImpossibleObjects(
        object({ a: leaf }, { required: ['a', 'a'], maxProperties: 0 }),
        object({ a: leaf }, { required: ['a'], maxProperties: 0 }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('counts implicit names for open objects and detects when closing makes minProperties impossible', () => {
    const open = object({ a: leaf }, { minProperties: 2 });
    const closed = object({ a: leaf }, { minProperties: 2, additionalProperties: false });
    expect(compareModelOutputImpossibleObjects(open, closed).diagnostics).toEqual([
      {
        code: 'min-properties-exceeds-possible-keys',
        path: [],
        minProperties: 2,
        possibleKeys: 1,
        evidenceLevel: 'model_inferred',
      },
    ]);
    const openRequired = object({ a: leaf }, { required: ['a', 'implicit'], maxProperties: 1 });
    expect(
      compareModelOutputImpossibleObjects(object({ a: leaf }), openRequired).diagnostics,
    ).toEqual([
      {
        code: 'required-exceeds-max-properties',
        path: [],
        requiredCount: 2,
        maxProperties: 1,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('uses nested segment paths and deterministic ordering independent of property order', () => {
    const before = object({ z: object({ a: leaf, b: leaf }), a: object({ x: leaf }) });
    const after = object({
      a: object({ x: leaf }, { minProperties: 2, additionalProperties: false }),
      z: object({ b: leaf, a: leaf }, { required: ['b', 'a'], maxProperties: 1 }),
    });
    const shuffled = object({ z: object({ a: leaf, b: leaf }), a: object({ x: leaf }) });
    const expected = [
      {
        code: 'min-properties-exceeds-possible-keys',
        path: ['a'],
        minProperties: 2,
        possibleKeys: 1,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'required-exceeds-max-properties',
        path: ['z'],
        requiredCount: 2,
        maxProperties: 1,
        evidenceLevel: 'model_inferred',
      },
    ];
    expect(compareModelOutputImpossibleObjects(before, after).diagnostics).toEqual(expected);
    expect(compareModelOutputImpossibleObjects(shuffled, after).diagnostics).toEqual(expected);
  });

  it.each([
    ['string bound', object({ a: leaf }, { maxProperties: '1' })],
    ['fractional bound', object({ a: leaf }, { minProperties: 1.5 })],
    ['negative bound', object({ a: leaf }, { maxProperties: -1 })],
    ['unsafe bound', object({ a: leaf }, { minProperties: Number.MAX_SAFE_INTEGER + 1 })],
    ['reference', { ...object({ a: leaf }), $ref: '#/$defs/Thing' }],
    ['composition', { ...object({ a: leaf }), anyOf: [] }],
    ['schema-valued additionalProperties', object({ a: leaf }, { additionalProperties: leaf })],
  ])('returns inconclusive for %s', (_label, schema) => {
    expect(compareModelOutputImpossibleObjects(object({ a: leaf }), schema)).toEqual(inconclusive);
  });

  it('returns inconclusive when nested traversal exceeds its bound', () => {
    let deep: unknown = object({});
    for (let i = 0; i < 13; i++) deep = object({ child: deep });
    expect(compareModelOutputImpossibleObjects(deep, deep)).toEqual(inconclusive);
  });
});
