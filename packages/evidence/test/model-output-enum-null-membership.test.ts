import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_ENUM_NULL_MEMBERSHIP_VERSION,
  compareModelOutputEnumNullMembership,
} from '../src/model-output-enum-null-membership.js';

const object = (properties: Record<string, unknown>, required?: readonly string[]) =>
  required === undefined
    ? { type: 'object', properties }
    : { type: 'object', properties, required };
const schema = (type: string | readonly string[], constraints: Record<string, unknown> = {}) => ({
  type,
  ...constraints,
});
const inconclusiveResult = {
  validatorVersion: MODEL_OUTPUT_ENUM_NULL_MEMBERSHIP_VERSION,
  status: 'inconclusive',
  evidenceLevel: 'model_inferred',
  diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
} as const;

describe('ModelGuard enum null membership comparison', () => {
  it('reports null newly admitted by an enum while the primitive type stays unchanged', () => {
    expect(
      compareModelOutputEnumNullMembership(
        object({ result: schema(['string', 'null'], { enum: ['ok'] }) }),
        object({ result: schema(['string', 'null'], { enum: ['ok', null] }) }),
      ),
    ).toEqual({
      validatorVersion: MODEL_OUTPUT_ENUM_NULL_MEMBERSHIP_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        { code: 'newly-admitted-null', path: ['result'], evidenceLevel: 'model_inferred' },
      ],
    });
  });

  it('uses type and enum together, including a nullable union constrained to non-null enum values', () => {
    const before = object({
      constrained: schema(['string', 'null'], { enum: ['a'] }),
      typeAdded: schema('string', { enum: ['a', null] }),
      enumRemoved: schema(['integer', 'null'], { enum: [1, 2] }),
    });
    const after = object({
      constrained: schema(['string', 'null'], { enum: ['a', null] }),
      typeAdded: schema(['string', 'null'], { enum: ['a', null] }),
      enumRemoved: schema(['integer', 'null']),
    });
    expect(compareModelOutputEnumNullMembership(before, after).diagnostics).toEqual([
      { code: 'newly-admitted-null', path: ['constrained'], evidenceLevel: 'model_inferred' },
      { code: 'newly-admitted-null', path: ['enumRemoved'], evidenceLevel: 'model_inferred' },
      { code: 'newly-admitted-null', path: ['typeAdded'], evidenceLevel: 'model_inferred' },
    ]);
  });

  it('does not treat the string null, optionality, or existing nullable membership as new null', () => {
    const before = object({
      text: schema('string', { enum: ['null'] }),
      optional: schema('string'),
      alreadyNullable: schema(['string', 'null']),
    });
    const after = object({
      text: schema('string', { enum: ['null', null] }),
      optional: schema('string'),
      alreadyNullable: schema(['string', 'null'], { enum: [null, 'x'] }),
    });
    expect(compareModelOutputEnumNullMembership(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
  });

  it('returns precise nested paths and sorts sibling findings deterministically', () => {
    const before = object({
      z: schema(['boolean', 'null'], { enum: [true] }),
      group: object({
        second: schema(['number', 'null'], { enum: [1] }),
        first: schema(['string', 'null'], { enum: ['x'] }),
      }),
    });
    const after = object({
      group: object({
        second: schema(['number', 'null'], { enum: [1, null] }),
        first: schema(['string', 'null'], { enum: ['x', null] }),
      }),
      z: schema(['boolean', 'null'], { enum: [true, null] }),
    });
    expect(compareModelOutputEnumNullMembership(before, after).diagnostics).toMatchObject([
      { path: ['group', 'first'] },
      { path: ['group', 'second'] },
      { path: ['z'] },
    ]);
  });

  it('compares null membership when retained properties change between objects and primitives', () => {
    const before = object({
      group: object({
        becomesNullable: object({ child: schema('string') }),
        remainsNonNull: object({}),
        becomesObject: schema(['string', 'null']),
      }),
    });
    const after = object({
      group: object({
        becomesNullable: schema(['string', 'null']),
        remainsNonNull: schema(['string', 'null'], { enum: ['x'] }),
        becomesObject: object({ child: schema('null') }),
      }),
    });
    expect(compareModelOutputEnumNullMembership(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'newly-admitted-null',
          path: ['group', 'becomesNullable'],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
    expect(compareModelOutputEnumNullMembership(after, before)).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'newly-admitted-null',
          path: ['group', 'becomesObject'],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('ignores added and removed properties and returns inconclusive for unsupported branches or incomplete roots', () => {
    const valid = object({ retained: schema('string', { enum: ['x'] }) });
    expect(
      compareModelOutputEnumNullMembership(
        valid,
        object({ retained: schema('string', { enum: ['x', null] }), added: schema('null') }),
      ).status,
    ).toBe('complete');
    expect(
      compareModelOutputEnumNullMembership(object({ removed: schema('string') }), object({}))
        .status,
    ).toBe('complete');
    for (const unsupported of [
      object({ unsupported: { anyOf: [schema('string'), schema('null')] } }),
      object({ unsupported: schema('string', { const: null }) }),
      object({ unsupported: schema(['string', 'string']) }),
      { type: 'object', properties: { retained: schema('string') }, required: ['missing'] },
    ]) {
      expect(compareModelOutputEnumNullMembership(valid, unsupported)).toEqual(inconclusiveResult);
    }
  });
});
