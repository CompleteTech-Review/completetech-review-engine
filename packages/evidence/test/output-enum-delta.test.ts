import { describe, expect, it } from 'vitest';
import { compareOutputEnumDelta, OUTPUT_ENUM_DELTA_VERSION } from '../src/output-enum-delta.js';

const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const enumProperty = (...values: string[]) => ({ type: 'string', enum: values });
const inconclusive = {
  validatorVersion: '1.0.0',
  status: 'inconclusive',
  evidenceLevel: 'model_inferred',
  diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
};

describe('ModelGuard output enum delta', () => {
  it('reports removed and newly admitted counts independent of enum order', () => {
    const before = schema({
      color: enumProperty('red', 'blue', 'green'),
      status: enumProperty('old'),
    });
    const after = schema({
      color: enumProperty('green', 'yellow', 'red'),
      status: enumProperty('new'),
    });
    const result = compareOutputEnumDelta(before, after);
    expect(OUTPUT_ENUM_DELTA_VERSION).toBe('1.0.0');
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'enum-values-changed',
          property: 'color',
          removedValuesCount: 1,
          newlyAdmittedValuesCount: 1,
          beforeConstraint: 'enum',
          afterConstraint: 'enum',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'enum-values-changed',
          property: 'status',
          removedValuesCount: 1,
          newlyAdmittedValuesCount: 1,
          beforeConstraint: 'enum',
          afterConstraint: 'enum',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
    expect(
      compareOutputEnumDelta(
        schema({ color: enumProperty('blue', 'green', 'red') }),
        schema({ color: enumProperty('red', 'green', 'blue') }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('reports narrowing, widening and replacement as counts, without enum contents', () => {
    const result = compareOutputEnumDelta(
      schema({
        narrowed: enumProperty('a', 'b', 'c'),
        widened: enumProperty('a'),
        replaced: enumProperty('x'),
      }),
      schema({
        narrowed: enumProperty('a'),
        widened: enumProperty('a', 'b', 'c'),
        replaced: enumProperty('y'),
      }),
    );
    expect(result.diagnostics).toMatchObject([
      { property: 'narrowed', removedValuesCount: 2, newlyAdmittedValuesCount: 0 },
      { property: 'replaced', removedValuesCount: 1, newlyAdmittedValuesCount: 1 },
      { property: 'widened', removedValuesCount: 0, newlyAdmittedValuesCount: 2 },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/(?:"a"|"b"|"c"|"x"|"y")/);
  });

  it('distinguishes an absent constraint from invalid empty enum and represents unbounded changes', () => {
    expect(
      compareOutputEnumDelta(
        schema({ p: enumProperty('x', 'y') }),
        schema({ p: { type: 'string' } }),
      ).diagnostics,
    ).toMatchObject([
      {
        property: 'p',
        removedValuesCount: 0,
        newlyAdmittedValuesCount: null,
        beforeConstraint: 'enum',
        afterConstraint: 'absent',
      },
    ]);
    expect(
      compareOutputEnumDelta(schema({ p: { type: 'string' } }), schema({ p: enumProperty('x') }))
        .diagnostics,
    ).toMatchObject([
      {
        property: 'p',
        removedValuesCount: null,
        newlyAdmittedValuesCount: 0,
        beforeConstraint: 'absent',
        afterConstraint: 'enum',
      },
    ]);
    expect(
      compareOutputEnumDelta(schema({ p: { type: 'string' } }), schema({ p: { type: 'string' } }))
        .diagnostics,
    ).toEqual([]);
    expect(
      compareOutputEnumDelta(
        schema({ p: { type: 'string', enum: [] } }),
        schema({ p: enumProperty('x') }),
      ),
    ).toEqual(inconclusive);
  });

  it('suppresses all diagnostics for malformed, mixed, referenced and unsupported schemas', () => {
    const valid = schema({ a: enumProperty('ok'), b: enumProperty('one') });
    const invalid = [
      schema({ b: enumProperty('two'), a: { type: ['string', 'null'], enum: ['x'] } }),
      schema({ b: enumProperty('two'), a: { type: 'string', enum: ['x', 1] } }),
      schema({ b: enumProperty('two'), a: { type: 'string', enum: ['x', 'x'] } }),
      schema({ b: enumProperty('two'), a: { $ref: '#/$defs/A' } }),
      schema({ b: enumProperty('two'), a: { type: 'string', enum: ['x'], format: 'uuid' } }),
      { type: 'object', properties: { a: enumProperty('x') }, required: ['missing'] },
      { type: 'object', properties: { a: enumProperty('x') }, required: ['constructor'] },
      { type: 'object', properties: { a: enumProperty('x') }, required: ['toString'] },
      { type: 'object', properties: { a: enumProperty('x') }, required: ['__proto__'] },
    ];
    for (const candidate of invalid) {
      expect(compareOutputEnumDelta(valid, candidate)).toEqual(inconclusive);
      expect(compareOutputEnumDelta(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('rejects oversized enum lists using the shared JSON safety bounds', () => {
    const tooMany = enumProperty(...Array.from({ length: 1001 }, (_, i) => `v${i}`));
    expect(() =>
      compareOutputEnumDelta(schema({ p: tooMany }), schema({ p: enumProperty('x') })),
    ).toThrow('invalid or oversized input');
  });
});
