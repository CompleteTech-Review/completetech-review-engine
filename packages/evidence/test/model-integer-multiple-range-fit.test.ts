import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MODEL_INTEGER_MULTIPLE_RANGE_FIT_VERSION,
  checkModelIntegerMultipleRangeFit,
  type ModelIntegerMultipleRangeFitDiagnostic,
} from '../src/model-integer-multiple-range-fit.js';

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
  validatorVersion: MODEL_INTEGER_MULTIPLE_RANGE_FIT_VERSION,
  status: 'inconclusive',
  evidenceLevel: 'model_inferred',
  diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
} as const;

interface FixtureLabel {
  readonly path: readonly string[];
  readonly code: 'empty-integer-range' | 'no-multiple-in-range';
}

interface FixtureCase {
  readonly id: string;
  readonly category: 'seeded' | 'clean' | 'inconclusive';
  readonly schema: unknown;
  readonly expectedStatus: 'complete' | 'inconclusive';
  readonly labels: readonly FixtureLabel[];
  readonly rationale: string;
}

interface FixtureCorpus {
  readonly version: number;
  readonly externalFloorsStatus: string;
  readonly cases: readonly FixtureCase[];
}

function loadCorpus(): FixtureCorpus {
  const path = resolve(
    import.meta.dirname,
    '../../../fixtures/evaluation/model-integer-multiple-range-fit-v1/corpus.json',
  );
  return JSON.parse(readFileSync(path, 'utf8')) as FixtureCorpus;
}

function labelKey(path: readonly string[], code: string): string {
  return JSON.stringify([path, code]);
}

function enumerateRangeOracle(
  min: number,
  minExclusive: boolean,
  max: number,
  maxExclusive: boolean,
  multipleOf: number,
): 'empty-integer-range' | 'no-multiple-in-range' | 'ok' {
  const lo = minExclusive ? min + 1 : min;
  const hi = maxExclusive ? max - 1 : max;
  if (lo > hi) return 'empty-integer-range';
  for (let value = lo; value <= hi; value++) {
    if (((value % multipleOf) + multipleOf) % multipleOf === 0) return 'ok';
  }
  return 'no-multiple-in-range';
}

describe('ModelGuard integer output range and multipleOf fit', () => {
  it('detects singleton ranges that miss multipleOf and accepts singleton hits', () => {
    const schema = object({
      missPositive: int({ minimum: 5, maximum: 5, multipleOf: 3 }),
      missNegative: int({ minimum: -5, maximum: -5, multipleOf: 3 }),
      hitPositive: int({ minimum: 6, maximum: 6, multipleOf: 3 }),
      hitNegative: int({ minimum: -6, maximum: -6, multipleOf: 3 }),
      hitZero: int({ minimum: 0, maximum: 0, multipleOf: 7 }),
    });

    expect(checkModelIntegerMultipleRangeFit(schema)).toEqual({
      validatorVersion: MODEL_INTEGER_MULTIPLE_RANGE_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'no-multiple-in-range',
          path: ['missNegative'],
          minimum: { value: -5, exclusive: false },
          maximum: { value: -5, exclusive: false },
          multipleOf: 3,
          firstAllowedMultiple: '-3',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'no-multiple-in-range',
          path: ['missPositive'],
          minimum: { value: 5, exclusive: false },
          maximum: { value: 5, exclusive: false },
          multipleOf: 3,
          firstAllowedMultiple: '6',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('handles zero-crossing ranges and negative zero normalization', () => {
    const schema = object({
      closedZero: int({ minimum: -1, maximum: 1, multipleOf: 100 }),
      openZero: int({ exclusiveMinimum: -1, exclusiveMaximum: 1, multipleOf: 12 }),
      negZeroBound: int({ minimum: -0, maximum: 0, multipleOf: 5 }),
      strictlyPositiveMiss: int({ minimum: 1, maximum: 4, multipleOf: 5 }),
      strictlyNegativeMiss: int({ minimum: -4, maximum: -1, multipleOf: 5 }),
    });

    expect(checkModelIntegerMultipleRangeFit(schema).diagnostics).toEqual([
      {
        code: 'no-multiple-in-range',
        path: ['strictlyNegativeMiss'],
        minimum: { value: -4, exclusive: false },
        maximum: { value: -1, exclusive: false },
        multipleOf: 5,
        firstAllowedMultiple: '0',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'no-multiple-in-range',
        path: ['strictlyPositiveMiss'],
        minimum: { value: 1, exclusive: false },
        maximum: { value: 4, exclusive: false },
        multipleOf: 5,
        firstAllowedMultiple: '5',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('handles adjacent negative multiples accurately', () => {
    const schema = object({
      strictlyBetween: int({ minimum: -9, maximum: -6, multipleOf: 5 }),
      includesLower: int({ minimum: -10, maximum: -6, multipleOf: 5 }),
      includesUpper: int({ minimum: -9, maximum: -5, multipleOf: 5 }),
      exclusiveExcludesBoth: int({ exclusiveMinimum: -10, exclusiveMaximum: -5, multipleOf: 5 }),
    });

    expect(checkModelIntegerMultipleRangeFit(schema).diagnostics).toEqual([
      {
        code: 'no-multiple-in-range',
        path: ['exclusiveExcludesBoth'],
        minimum: { value: -10, exclusive: true },
        maximum: { value: -5, exclusive: true },
        multipleOf: 5,
        firstAllowedMultiple: '-5',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'no-multiple-in-range',
        path: ['strictlyBetween'],
        minimum: { value: -9, exclusive: false },
        maximum: { value: -6, exclusive: false },
        multipleOf: 5,
        firstAllowedMultiple: '-5',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps empty intervals distinct from nonempty intervals excluding every multiple', () => {
    const schema = object({
      reversedNoDivisor: int({ minimum: 4, maximum: 2 }),
      reversedWithDivisor: int({ minimum: 4, maximum: 2, multipleOf: 3 }),
      equalExclusiveUpper: int({ minimum: 5, exclusiveMaximum: 5, multipleOf: 5 }),
      equalExclusiveLower: int({ exclusiveMinimum: 5, maximum: 5, multipleOf: 5 }),
      adjacentExclusive: int({ exclusiveMinimum: 4, exclusiveMaximum: 5, multipleOf: 2 }),
      nonEmptyMiss: int({ exclusiveMinimum: 4, exclusiveMaximum: 6, multipleOf: 2 }),
    });

    expect(checkModelIntegerMultipleRangeFit(schema).diagnostics).toEqual([
      {
        code: 'empty-integer-range',
        path: ['adjacentExclusive'],
        minimum: { value: 4, exclusive: true },
        maximum: { value: 5, exclusive: true },
        multipleOf: 2,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'empty-integer-range',
        path: ['equalExclusiveLower'],
        minimum: { value: 5, exclusive: true },
        maximum: { value: 5, exclusive: false },
        multipleOf: 5,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'empty-integer-range',
        path: ['equalExclusiveUpper'],
        minimum: { value: 5, exclusive: false },
        maximum: { value: 5, exclusive: true },
        multipleOf: 5,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'no-multiple-in-range',
        path: ['nonEmptyMiss'],
        minimum: { value: 4, exclusive: true },
        maximum: { value: 6, exclusive: true },
        multipleOf: 2,
        firstAllowedMultiple: '6',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'empty-integer-range',
        path: ['reversedNoDivisor'],
        minimum: { value: 4, exclusive: false },
        maximum: { value: 2, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'empty-integer-range',
        path: ['reversedWithDivisor'],
        minimum: { value: 4, exclusive: false },
        maximum: { value: 2, exclusive: false },
        multipleOf: 3,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('picks the stricter bound when inclusive and exclusive bounds are both present', () => {
    const schema = object({
      stricterExclusiveMin: int({
        minimum: 0,
        exclusiveMinimum: 0,
        maximum: 4,
        multipleOf: 5,
      }),
      stricterInclusiveMin: int({
        minimum: 5,
        exclusiveMinimum: 0,
        maximum: 5,
        multipleOf: 5,
      }),
      stricterExclusiveMax: int({
        minimum: 1,
        maximum: 5,
        exclusiveMaximum: 5,
        multipleOf: 5,
      }),
      stricterInclusiveMax: int({
        minimum: 5,
        maximum: 5,
        exclusiveMaximum: 10,
        multipleOf: 5,
      }),
    });

    expect(checkModelIntegerMultipleRangeFit(schema).diagnostics).toEqual([
      {
        code: 'no-multiple-in-range',
        path: ['stricterExclusiveMax'],
        minimum: { value: 1, exclusive: false },
        maximum: { value: 5, exclusive: true },
        multipleOf: 5,
        firstAllowedMultiple: '5',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'no-multiple-in-range',
        path: ['stricterExclusiveMin'],
        minimum: { value: 0, exclusive: true },
        maximum: { value: 4, exclusive: false },
        multipleOf: 5,
        firstAllowedMultiple: '5',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('preserves nested paths, dotted names, and deterministic order across property permutations', () => {
    const first = object(
      {
        z: int({ minimum: 1, maximum: 2, multipleOf: 5 }),
        limits: object({
          window: int({ minimum: 2, maximum: 3, multipleOf: 4 }),
        }),
        'limits.window': int({ minimum: 5, maximum: 7, multipleOf: 8 }),
        note: leaf('string'),
        flag: leaf('boolean'),
        empty: leaf('null'),
        plainNumber: leaf('number'),
      },
      ['z', 'limits'],
    );
    const reordered = object(
      {
        plainNumber: leaf('number'),
        'limits.window': int({ minimum: 5, maximum: 7, multipleOf: 8 }),
        empty: leaf('null'),
        flag: leaf('boolean'),
        limits: object({
          window: int({ minimum: 2, maximum: 3, multipleOf: 4 }),
        }),
        note: leaf('string'),
        z: int({ minimum: 1, maximum: 2, multipleOf: 5 }),
      },
      ['limits', 'z'],
    );

    const resA = checkModelIntegerMultipleRangeFit(first);
    const resB = checkModelIntegerMultipleRangeFit(reordered);
    expect(resA).toEqual(resB);
    expect(resA.diagnostics).toMatchObject([
      { code: 'no-multiple-in-range', path: ['limits', 'window'] },
      { code: 'no-multiple-in-range', path: ['limits.window'] },
      { code: 'no-multiple-in-range', path: ['z'] },
    ]);
  });

  it('handles safe integer extremes without precision loss', () => {
    const maxSafe = Number.MAX_SAFE_INTEGER;
    const minSafe = Number.MIN_SAFE_INTEGER;
    const schema = object({
      highMiss: int({ minimum: maxSafe, maximum: maxSafe, multipleOf: maxSafe - 1 }),
      highHit: int({ minimum: maxSafe - 1, maximum: maxSafe, multipleOf: maxSafe }),
      exclusiveAboveMax: int({
        exclusiveMinimum: maxSafe,
        maximum: maxSafe,
        multipleOf: 2,
      }),
      lowMiss: int({ minimum: minSafe, maximum: minSafe, multipleOf: maxSafe - 1 }),
      lowHit: int({ minimum: minSafe, maximum: minSafe, multipleOf: maxSafe }),
      exclusiveBelowMin: int({
        minimum: minSafe,
        exclusiveMaximum: minSafe,
        multipleOf: 2,
      }),
    });

    expect(checkModelIntegerMultipleRangeFit(schema).diagnostics).toEqual([
      {
        code: 'empty-integer-range',
        path: ['exclusiveAboveMax'],
        minimum: { value: maxSafe, exclusive: true },
        maximum: { value: maxSafe, exclusive: false },
        multipleOf: 2,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'empty-integer-range',
        path: ['exclusiveBelowMin'],
        minimum: { value: minSafe, exclusive: false },
        maximum: { value: minSafe, exclusive: true },
        multipleOf: 2,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'no-multiple-in-range',
        path: ['highMiss'],
        minimum: { value: maxSafe, exclusive: false },
        maximum: { value: maxSafe, exclusive: false },
        multipleOf: maxSafe - 1,
        firstAllowedMultiple: (BigInt(maxSafe - 1) * 2n).toString(),
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'no-multiple-in-range',
        path: ['lowMiss'],
        minimum: { value: minSafe, exclusive: false },
        maximum: { value: minSafe, exclusive: false },
        multipleOf: maxSafe - 1,
        firstAllowedMultiple: (-BigInt(maxSafe - 1)).toString(),
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('matches a small enumeration oracle across negative, zero, positive, and exclusive bounds', () => {
    const endpoints = [-7, -5, -1, 0, 1, 5, 7];
    const divisors = [1, 2, 3, 5, 6];
    let checked = 0;

    for (const min of endpoints) {
      for (const max of endpoints) {
        for (const minEx of [false, true]) {
          for (const maxEx of [false, true]) {
            for (const multipleOf of divisors) {
              const expected = enumerateRangeOracle(min, minEx, max, maxEx, multipleOf);
              const schema = object({
                field: int({
                  ...(minEx ? { exclusiveMinimum: min } : { minimum: min }),
                  ...(maxEx ? { exclusiveMaximum: max } : { maximum: max }),
                  multipleOf,
                }),
              });
              const result = checkModelIntegerMultipleRangeFit(schema);
              expect(result.status).toBe('complete');
              if (expected === 'ok') {
                expect(result.diagnostics).toEqual([]);
              } else {
                expect(result.diagnostics).toHaveLength(1);
                expect(result.diagnostics[0]?.code).toBe(expected);
              }
              checked++;
            }
          }
        }
      }
    }

    expect(checked).toBeGreaterThan(500);
  });

  it('returns inconclusive for unsupported composition, fractional divisors, malformed bounds, and limits', () => {
    const invalid: unknown[] = [
      int({ minimum: 0, maximum: 10, multipleOf: 5 }),
      object({ ok: int({ multipleOf: 0 }) }),
      object({ ok: int({ multipleOf: -2 }) }),
      object({ ok: int({ multipleOf: 0.5 }) }),
      object({ ok: int({ multipleOf: 1.5 }) }),
      object({ ok: int({ multipleOf: Number.MAX_SAFE_INTEGER + 1 }) }),
      object({ ok: int({ multipleOf: '2' }) }),
      object({ ok: int({ minimum: 0.5, maximum: 2, multipleOf: 2 }) }),
      object({ ok: int({ minimum: 0, maximum: 2.5, multipleOf: 2 }) }),
      object({ ok: int({ minimum: 0, exclusiveMinimum: true, maximum: 2 }) }),
      object({ ok: int({ minimum: 0, maximum: 2, exclusiveMaximum: false }) }),
      object({ ok: int({ minimum: Number.NaN, maximum: 2 }) }),
      object({ ok: int({ minimum: Number.NEGATIVE_INFINITY, maximum: 2 }) }),
      object({ ok: int({ minimum: Number.MIN_SAFE_INTEGER - 1, maximum: 2 }) }),
      object({ ok: int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER + 1 }) }),
      object({ ok: int({ minimum: '0', maximum: 2 }) }),
      object({ ok: int({ enum: [2, 4], multipleOf: 2 }) }),
      object({ ok: int({ const: 3, multipleOf: 2 }) }),
      object({ ok: { type: 'number', minimum: 1, maximum: 2, multipleOf: 5 } }),
      object({ ok: { type: 'array', items: int() } }),
      object({ ok: { type: ['integer', 'null'], minimum: 1, maximum: 2 } }),
      object({ ok: { $ref: '#/$defs/Count' } }),
      object({ ok: { anyOf: [int(), int()] } }),
      object({ ok: { allOf: [int(), int()] } }),
      object({ ok: { oneOf: [int(), int()] } }),
      object({ ok: { not: int() } }),
      object({ 'bad key': int() }),
    ];

    let deep: unknown = int({ minimum: 1, maximum: 2, multipleOf: 5 });
    for (let index = 0; index < 15; index++) {
      deep = object({ child: deep });
    }
    invalid.push(deep);

    const cyclic: Record<string, unknown> = { type: 'object' };
    cyclic.properties = { self: cyclic };
    invalid.push(cyclic);

    for (const [index, candidate] of invalid.entries()) {
      expect(checkModelIntegerMultipleRangeFit(candidate), `case ${index}`).toEqual(
        inconclusiveResult,
      );
    }
  });

  it('scores local fixture precision and recall with uncertainty tracked separately', () => {
    const corpus = loadCorpus();
    expect(corpus.version).toBe(1);
    expect(corpus.externalFloorsStatus).toBe('open');

    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    let expectedInconclusive = 0;
    let actualInconclusive = 0;

    for (const item of corpus.cases) {
      const result = checkModelIntegerMultipleRangeFit(item.schema);
      expect(result.status, item.id).toBe(item.expectedStatus);
      expect(result.evidenceLevel, item.id).toBe('model_inferred');

      if (item.expectedStatus === 'inconclusive') {
        expectedInconclusive++;
        if (result.status === 'inconclusive') actualInconclusive++;
        expect(result.diagnostics, item.id).toEqual([
          { code: 'inconclusive', evidenceLevel: 'model_inferred' },
        ]);
        continue;
      }

      const expectedKeys = new Set(item.labels.map((label) => labelKey(label.path, label.code)));
      const predictedKeys = new Set(
        result.diagnostics
          .filter(
            (
              diag,
            ): diag is Exclude<ModelIntegerMultipleRangeFitDiagnostic, { code: 'inconclusive' }> =>
              'path' in diag,
          )
          .map((diag) => labelKey(diag.path, diag.code)),
      );

      for (const key of predictedKeys) {
        if (expectedKeys.has(key)) truePositives++;
        else falsePositives++;
      }
      for (const key of expectedKeys) {
        if (!predictedKeys.has(key)) falseNegatives++;
      }
    }

    const precision =
      truePositives + falsePositives === 0 ? 1 : truePositives / (truePositives + falsePositives);
    const recall =
      truePositives + falseNegatives === 0 ? 1 : truePositives / (truePositives + falseNegatives);

    expect(expectedInconclusive).toBeGreaterThan(0);
    expect(actualInconclusive).toBe(expectedInconclusive);
    expect(truePositives).toBeGreaterThan(0);
    expect(falsePositives).toBe(0);
    expect(falseNegatives).toBe(0);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });
});
