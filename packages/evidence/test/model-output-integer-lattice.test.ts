import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_INTEGER_LATTICE_VERSION,
  compareModelOutputIntegerLattice,
} from '../src/model-output-integer-lattice.js';

const schema = (properties: Record<string, unknown>, required: readonly string[] = []) => ({
  type: 'object',
  properties,
  required,
});
const integer = (constraints: Record<string, unknown> = {}) => ({
  type: 'integer',
  ...constraints,
});

describe('ModelGuard integer lattice comparison', () => {
  it('finds empty positive and negative multiple lattices and distinguishes optional fields', () => {
    const before = schema(
      {
        positive: integer({ minimum: 1, maximum: 5 }),
        negative: integer({ minimum: -5, maximum: -1 }),
        optional: integer({ minimum: 1, maximum: 5 }),
      },
      ['positive', 'negative'],
    );
    const after = schema(
      {
        positive: integer({ minimum: 1, maximum: 5, multipleOf: 6 }),
        negative: integer({ minimum: -5, maximum: -1, multipleOf: 6 }),
        optional: integer({ minimum: 1, maximum: 5, multipleOf: 6 }),
      },
      ['positive', 'negative'],
    );
    expect(compareModelOutputIntegerLattice(before, after).diagnostics).toEqual([
      {
        code: 'newly-impossible-required-property',
        path: ['negative'],
        witness: -1,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'optional-property-invalid-when-present',
        path: ['optional'],
        witness: 1,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'newly-impossible-required-property',
        path: ['positive'],
        witness: 1,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('handles zero, negative multiples, open fractional endpoints and adjacent bounds exactly', () => {
    const before = schema({
      zero: integer({ minimum: -1, maximum: 1 }),
      open: integer({ exclusiveMinimum: -5.5, exclusiveMaximum: -1.5 }),
      adjacent: integer({ minimum: 4, maximum: 5 }),
    });
    const after = schema({
      zero: integer({ minimum: -1, maximum: 1, multipleOf: 2 }),
      open: integer({ exclusiveMinimum: -5.5, exclusiveMaximum: -1.5, multipleOf: 6 }),
      adjacent: integer({ minimum: 4, maximum: 5, multipleOf: 6 }),
    });
    expect(compareModelOutputIntegerLattice(before, after).diagnostics).toEqual([
      {
        code: 'optional-property-invalid-when-present',
        path: ['adjacent'],
        witness: 4,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'optional-property-invalid-when-present',
        path: ['open'],
        witness: -2,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('recognizes single-value and unchanged impossible intervals', () => {
    const before = schema(
      {
        one: integer({ minimum: 6, maximum: 6, multipleOf: 3 }),
        impossible: integer({ minimum: 2, maximum: 2, multipleOf: 3 }),
      },
      ['one'],
    );
    const after = schema(
      {
        one: integer({ minimum: 6, maximum: 6, multipleOf: 4 }),
        impossible: integer({ minimum: 2, maximum: 2, multipleOf: 3 }),
      },
      ['one'],
    );
    expect(compareModelOutputIntegerLattice(before, after).diagnostics).toEqual([
      {
        code: 'already-impossible-property',
        path: ['impossible'],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'newly-impossible-required-property',
        path: ['one'],
        witness: 6,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports impossible fields that become required directly or through a parent', () => {
    const impossible = integer({ minimum: 2, maximum: 2, multipleOf: 3 });
    const expected = (path: readonly string[]) => ({
      code: 'newly-required-already-impossible-property',
      path,
      evidenceLevel: 'model_inferred',
    });

    expect(
      compareModelOutputIntegerLattice(schema({ x: impossible }), schema({ x: impossible }, ['x']))
        .diagnostics,
    ).toEqual([expected(['x'])]);

    expect(
      compareModelOutputIntegerLattice(
        schema({ p: schema({ x: impossible }, ['x']) }),
        schema({ p: schema({ x: impossible }, ['x']) }, ['p']),
      ).diagnostics,
    ).toEqual([expected(['p', 'x'])]);
  });

  it('returns inconclusive when a prior witness is outside the safe integer range', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const min = Number.MIN_SAFE_INTEGER;
    const cases = [
      [
        integer({ minimum: max, multipleOf: 5 }),
        integer({ minimum: max, maximum: max, multipleOf: 5 }),
      ],
      [
        integer({ exclusiveMinimum: max, multipleOf: 3 }),
        integer({ exclusiveMinimum: max, maximum: max, multipleOf: 3 }),
      ],
      [
        integer({ exclusiveMaximum: min, multipleOf: 3 }),
        integer({ minimum: min, exclusiveMaximum: min, multipleOf: 3 }),
      ],
    ] as const;
    for (const [beforeField, afterField] of cases) {
      expect(
        compareModelOutputIntegerLattice(
          schema({ count: beforeField }, ['count']),
          schema({ count: afterField }, ['count']),
        ),
      ).toEqual({
        validatorVersion: MODEL_OUTPUT_INTEGER_LATTICE_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });

  it('returns inconclusive for fractional inclusive bounds and unsupported composition', () => {
    const valid = schema({ count: integer() });
    for (const invalid of [
      schema({ count: integer({ minimum: 0.5 }) }),
      schema({ count: integer({ multipleOf: 0.5 }) }),
      schema({ count: { anyOf: [integer({ minimum: 1 })] } }),
      schema({ count: integer({ enum: [1, 2] }) }),
    ]) {
      expect(compareModelOutputIntegerLattice(valid, invalid)).toEqual({
        validatorVersion: MODEL_OUTPUT_INTEGER_LATTICE_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });
});
