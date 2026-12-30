import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_MULTIPLE_OF_VERSION,
  compareModelOutputMultipleOf,
} from '../src/model-output-multiple-of.js';

const object = (properties: Record<string, unknown>, required?: readonly string[]) =>
  required === undefined
    ? { type: 'object', properties }
    : { type: 'object', properties, required };

const int = (constraints: Record<string, unknown> = {}) => ({
  type: 'integer',
  ...constraints,
});

const leaf = (type: string) => ({ type });

const inconclusiveResult = {
  validatorVersion: MODEL_OUTPUT_MULTIPLE_OF_VERSION,
  status: 'inconclusive',
  evidenceLevel: 'model_inferred',
  diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
} as const;

describe('ModelGuard integer output multipleOf comparison', () => {
  it('detects newly added divisors on retained integer properties', () => {
    const before = object(
      {
        batchSize: int(),
        step: int({ multipleOf: 1 }),
        label: leaf('string'),
      },
      ['batchSize', 'step'],
    );
    const after = object(
      {
        batchSize: int({ multipleOf: 5 }),
        step: int({ multipleOf: 2 }),
        label: leaf('string'),
      },
      ['batchSize', 'step'],
    );

    expect(compareModelOutputMultipleOf(before, after)).toEqual({
      validatorVersion: MODEL_OUTPUT_MULTIPLE_OF_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'tightened-multiple-of',
          path: ['batchSize'],
          afterMultipleOf: 5,
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'tightened-multiple-of',
          path: ['step'],
          beforeMultipleOf: 1,
          afterMultipleOf: 2,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('detects stricter multiples and non-divisible replacements including smaller divisors', () => {
    const before = object({
      largerMultiple: int({ multipleOf: 2 }),
      smallerNonDivisible: int({ multipleOf: 6 }),
      largerNonDivisible: int({ multipleOf: 4 }),
      coprimeSmaller: int({ multipleOf: 10 }),
    });
    const after = object({
      largerMultiple: int({ multipleOf: 4 }),
      smallerNonDivisible: int({ multipleOf: 4 }),
      largerNonDivisible: int({ multipleOf: 6 }),
      coprimeSmaller: int({ multipleOf: 3 }),
    });

    expect(compareModelOutputMultipleOf(before, after)).toEqual({
      validatorVersion: MODEL_OUTPUT_MULTIPLE_OF_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'tightened-multiple-of',
          path: ['coprimeSmaller'],
          beforeMultipleOf: 10,
          afterMultipleOf: 3,
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'tightened-multiple-of',
          path: ['largerMultiple'],
          beforeMultipleOf: 2,
          afterMultipleOf: 4,
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'tightened-multiple-of',
          path: ['largerNonDivisible'],
          beforeMultipleOf: 4,
          afterMultipleOf: 6,
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'tightened-multiple-of',
          path: ['smallerNonDivisible'],
          beforeMultipleOf: 6,
          afterMultipleOf: 4,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('ignores omitted/one equivalence, unchanged divisors, and relaxed divisors', () => {
    const before = object({
      omittedToOne: int(),
      oneToOmitted: int({ multipleOf: 1 }),
      same: int({ multipleOf: 6 }),
      relaxedToFactor: int({ multipleOf: 6 }),
      relaxedToOne: int({ multipleOf: 4 }),
      removedDivisor: int({ multipleOf: 3 }),
      sameOne: int({ multipleOf: 1 }),
    });
    const after = object({
      omittedToOne: int({ multipleOf: 1 }),
      oneToOmitted: int(),
      same: int({ multipleOf: 6 }),
      relaxedToFactor: int({ multipleOf: 3 }),
      relaxedToOne: int({ multipleOf: 1 }),
      removedDivisor: int(),
      sameOne: int({ multipleOf: 1 }),
    });

    expect(compareModelOutputMultipleOf(before, after)).toEqual({
      validatorVersion: MODEL_OUTPUT_MULTIPLE_OF_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('preserves nested paths as segments and keeps dotted property names distinct', () => {
    const before = object({
      limits: object({
        window: int({ multipleOf: 2 }),
      }),
      'limits.window': int({ multipleOf: 2 }),
    });
    const after = object({
      limits: object({
        window: int({ multipleOf: 4 }),
      }),
      'limits.window': int({ multipleOf: 6 }),
    });

    expect(compareModelOutputMultipleOf(before, after).diagnostics).toEqual([
      {
        code: 'tightened-multiple-of',
        path: ['limits', 'window'],
        beforeMultipleOf: 2,
        afterMultipleOf: 4,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'tightened-multiple-of',
        path: ['limits.window'],
        beforeMultipleOf: 2,
        afterMultipleOf: 6,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('is deterministic across property order and ignores added, removed, or non-comparable types', () => {
    const before = object({
      z: int(),
      a: object({ second: int({ multipleOf: 4 }), first: int() }),
      dropped: int({ multipleOf: 2 }),
      toNumber: int({ multipleOf: 2 }),
      toString: int(),
      fromNumber: leaf('number'),
      flag: leaf('boolean'),
      empty: leaf('null'),
    });
    const shuffled = object({
      empty: leaf('null'),
      fromNumber: leaf('number'),
      a: object({ first: int(), second: int({ multipleOf: 4 }) }),
      toString: int(),
      z: int(),
      flag: leaf('boolean'),
      toNumber: int({ multipleOf: 2 }),
      dropped: int({ multipleOf: 2 }),
    });
    const after = object({
      z: int({ multipleOf: 10 }),
      a: object({ first: int({ multipleOf: 2 }), second: int({ multipleOf: 6 }) }),
      added: int({ multipleOf: 8 }),
      toNumber: leaf('number'),
      toString: leaf('string'),
      fromNumber: int({ multipleOf: 4 }),
      flag: leaf('boolean'),
      empty: leaf('null'),
    });

    expect(compareModelOutputMultipleOf(before, after)).toEqual(
      compareModelOutputMultipleOf(shuffled, after),
    );
    expect(compareModelOutputMultipleOf(before, after).diagnostics).toMatchObject([
      { path: ['a', 'first'], afterMultipleOf: 2 },
      { path: ['a', 'second'], beforeMultipleOf: 4, afterMultipleOf: 6 },
      { path: ['z'], afterMultipleOf: 10 },
    ]);
  });

  it('handles maximum safe integer divisors without losing precision', () => {
    const maxSafe = Number.MAX_SAFE_INTEGER;
    const before = object({
      exact: int({ multipleOf: maxSafe }),
      tightened: int({ multipleOf: maxSafe }),
      fromOne: int(),
    });
    const after = object({
      exact: int({ multipleOf: maxSafe }),
      tightened: int({ multipleOf: maxSafe - 1 }),
      fromOne: int({ multipleOf: maxSafe }),
    });

    expect(compareModelOutputMultipleOf(before, after).diagnostics).toEqual([
      {
        code: 'tightened-multiple-of',
        path: ['fromOne'],
        afterMultipleOf: maxSafe,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'tightened-multiple-of',
        path: ['tightened'],
        beforeMultipleOf: maxSafe,
        afterMultipleOf: maxSafe - 1,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns inconclusive for invalid divisors, fractions, unsafe numbers, and non-integer multipleOf', () => {
    const valid = object({ ok: int(), unchanged: int({ multipleOf: 2 }) });
    const invalid: unknown[] = [
      object({ ok: int({ multipleOf: 0 }) }),
      object({ ok: int({ multipleOf: -0 }) }),
      object({ ok: int({ multipleOf: -2 }) }),
      object({ ok: int({ multipleOf: 0.5 }) }),
      object({ ok: int({ multipleOf: 1.5 }) }),
      object({ ok: int({ multipleOf: Number.MAX_SAFE_INTEGER + 1 }) }),
      object({ ok: int({ multipleOf: 1e20 }) }),
      object({ ok: int({ multipleOf: Number.NaN }) }),
      object({ ok: int({ multipleOf: Number.POSITIVE_INFINITY }) }),
      object({ ok: int({ multipleOf: Number.NEGATIVE_INFINITY }) }),
      object({ ok: int({ multipleOf: '2' }) }),
      object({ ok: int({ multipleOf: true }) }),
      object({ ok: int({ multipleOf: null }) }),
      object({ ok: { type: 'number', multipleOf: 2 } }),
    ];

    for (const [index, candidate] of invalid.entries()) {
      expect(compareModelOutputMultipleOf(valid, candidate), `forward case ${index}`).toEqual(
        inconclusiveResult,
      );
      expect(compareModelOutputMultipleOf(candidate, valid), `backward case ${index}`).toEqual(
        inconclusiveResult,
      );
    }
  });

  it('returns inconclusive for constrained integers, enum interactions, compositions, references, and invalid shapes', () => {
    const valid = object({
      ok: int({ multipleOf: 2 }),
      nested: object({ count: int() }),
    });
    const invalid: unknown[] = [
      object({ ok: int({ minimum: 0 }) }),
      object({ ok: int({ maximum: 10 }) }),
      object({ ok: int({ exclusiveMinimum: 0 }) }),
      object({ ok: int({ exclusiveMaximum: 10 }) }),
      object({ ok: int({ minimum: 4, maximum: 4, multipleOf: 2 }) }),
      object({ ok: int({ enum: [2, 4, 6], multipleOf: 2 }) }),
      object({ ok: int({ enum: [6, 12] }) }),
      object({ ok: int({ const: 6, multipleOf: 3 }) }),
      object({ ok: { type: 'number', minimum: 0 } }),
      object({ ok: { type: 'string', minLength: 1 } }),
      object({ ok: { type: 'array', items: int() } }),
      object({ ok: { type: ['integer', 'null'], multipleOf: 2 } }),
      object({ ok: { $ref: '#/$defs/Count' } }),
      object({ ok: { anyOf: [int({ multipleOf: 2 }), int({ multipleOf: 3 })] } }),
      object({ ok: { allOf: [int({ multipleOf: 2 }), int({ multipleOf: 3 })] } }),
      object({ ok: { oneOf: [int({ multipleOf: 2 }), int({ multipleOf: 5 })] } }),
      object({ ok: { not: int({ multipleOf: 2 }) } }),
      { $ref: '#/$defs/Output' },
      object({ nested: int({ multipleOf: 2 }) }),
    ];

    let deep: unknown = int({ multipleOf: 2 });
    for (let index = 0; index < 15; index++) {
      deep = object({ child: deep });
    }
    invalid.push(deep);

    const cyclic: Record<string, unknown> = { type: 'object' };
    cyclic.properties = { self: cyclic };
    invalid.push(cyclic);

    for (const [index, candidate] of invalid.entries()) {
      expect(compareModelOutputMultipleOf(valid, candidate), `forward case ${index}`).toEqual(
        inconclusiveResult,
      );
      expect(compareModelOutputMultipleOf(candidate, valid), `backward case ${index}`).toEqual(
        inconclusiveResult,
      );
    }
  });
});
