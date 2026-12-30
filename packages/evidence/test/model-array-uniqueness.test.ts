import { describe, expect, it } from 'vitest';
import { compareModelArrayUniqueness } from '../src/model-array-uniqueness.js';

const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const array = (type: string, options: Record<string, unknown> = {}) => ({
  type: 'array',
  items: { type },
  ...options,
});

describe('ModelGuard array uniqueness', () => {
  it('reports newly imposed uniqueItems for omitted and explicit false defaults', () => {
    expect(
      compareModelArrayUniqueness(
        schema({
          omitted: array('string'),
          explicitFalse: array('integer', { uniqueItems: false, maxItems: 2 }),
        }),
        schema({
          omitted: array('string', { uniqueItems: true }),
          explicitFalse: array('integer', { uniqueItems: true, maxItems: 2 }),
        }),
      ),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'added-unique-items',
          property: 'explicitFalse',
          beforeUniqueItems: false,
          afterUniqueItems: true,
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'added-unique-items',
          property: 'omitted',
          afterUniqueItems: true,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('treats omitted and explicit false as equivalent when no uniqueness is imposed', () => {
    expect(
      compareModelArrayUniqueness(
        schema({
          absentToFalse: array('string'),
          falseToAbsent: array('string', { uniqueItems: false }),
          unchangedAbsent: array('number'),
          unchangedFalse: array('boolean', { uniqueItems: false }),
          unchangedTrue: array('null', { uniqueItems: true }),
        }),
        schema({
          absentToFalse: array('string', { uniqueItems: false }),
          falseToAbsent: array('string'),
          unchangedAbsent: array('number'),
          unchangedFalse: array('boolean', { uniqueItems: false }),
          unchangedTrue: array('null', { uniqueItems: true }),
        }),
      ),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('does not report true to false or omitted relaxations', () => {
    expect(
      compareModelArrayUniqueness(
        schema({
          relaxedFalse: array('string', { uniqueItems: true }),
          relaxedOmitted: array('string', { uniqueItems: true }),
        }),
        schema({
          relaxedFalse: array('string', { uniqueItems: false }),
          relaxedOmitted: array('string'),
        }),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('suppresses uniqueness diagnostics when the prior maximum prevented duplicates', () => {
    expect(
      compareModelArrayUniqueness(
        schema({
          priorZero: array('string', { maxItems: 0 }),
          priorOne: array('string', { maxItems: 1 }),
          priorOneExplicitFalse: array('string', { maxItems: 1, uniqueItems: false }),
          priorTwo: array('string', { maxItems: 2 }),
        }),
        schema({
          priorZero: array('string', { maxItems: 0, uniqueItems: true }),
          priorOne: array('string', { maxItems: 1, uniqueItems: true }),
          priorOneExplicitFalse: array('string', { maxItems: 1, uniqueItems: true }),
          priorTwo: array('string', { maxItems: 2, uniqueItems: true }),
        }),
      ),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'added-unique-items',
          property: 'priorTwo',
          afterUniqueItems: true,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('ignores added/removed properties and item-type or length-only changes', () => {
    expect(
      compareModelArrayUniqueness(
        schema({
          removed: array('null'),
          typeAndBounds: array('string', { minItems: 0, maxItems: 5 }),
        }),
        schema({
          added: array('string', { uniqueItems: true }),
          typeAndBounds: array('integer', { minItems: 2, maxItems: 3 }),
        }),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('returns deterministic diagnostics ordered by property name', () => {
    const before = schema({ z: array('string'), a: array('string'), m: array('integer') });
    const after = schema({
      z: array('string', { uniqueItems: true }),
      a: array('string', { uniqueItems: true }),
      m: array('integer', { uniqueItems: true }),
    });
    const expected = compareModelArrayUniqueness(before, after);
    expect(compareModelArrayUniqueness(structuredClone(before), structuredClone(after))).toEqual(
      expected,
    );
    expect(
      expected.diagnostics.map((item) => ('property' in item ? item.property : item.code)),
    ).toEqual(['a', 'm', 'z']);
  });

  it('rejects nonboolean uniqueItems values as inconclusive', () => {
    const valid = schema({ values: array('string') });
    for (const uniqueItems of ['true', 'false', 1, 0, null, {}, []]) {
      const invalid = schema({ values: array('string', { uniqueItems }) });
      expect(compareModelArrayUniqueness(valid, invalid)).toEqual({
        validatorVersion: '1.0.0',
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
      expect(compareModelArrayUniqueness(invalid, valid).status).toBe('inconclusive');
    }
  });

  it('treats references, tuples, compositions, nested items, and extra keywords as inconclusive', () => {
    const valid = schema({ values: array('string') });
    const unsupported = [
      schema({ values: { type: 'array', items: { $ref: '#/$defs/Value' } } }),
      schema({ values: { type: 'array', items: [{ type: 'string' }, { type: 'number' }] } }),
      schema({ values: { type: 'array', items: { anyOf: [{ type: 'string' }] } } }),
      schema({ values: { type: 'array', items: { type: 'array', items: { type: 'string' } } } }),
      schema({ values: { ...array('string'), contains: { type: 'string' } } }),
      { allOf: [valid] },
    ];
    for (const candidate of unsupported) {
      expect(compareModelArrayUniqueness(valid, candidate).status).toBe('inconclusive');
      expect(compareModelArrayUniqueness(candidate, valid).status).toBe('inconclusive');
    }
  });

  it('rejects invalid and inconsistent item limits as inconclusive', () => {
    const valid = schema({ values: array('string') });
    for (const limits of [
      { minItems: -1 },
      { maxItems: -1 },
      { minItems: 1.5 },
      { maxItems: Number.MAX_SAFE_INTEGER + 1 },
      { minItems: 3, maxItems: 2 },
    ]) {
      const invalid = schema({ values: array('string', limits) });
      expect(compareModelArrayUniqueness(valid, invalid).status).toBe('inconclusive');
    }
  });

  it('rejects oversized and non-JSON input with a fixed error', () => {
    const valid = schema({ values: array('string') });
    const oversized = schema(
      Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`p${i}`, array('string')])),
    );
    expect(() => compareModelArrayUniqueness(valid, oversized)).toThrow(
      'invalid or oversized input',
    );
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(() => compareModelArrayUniqueness(cycle, valid)).toThrow('invalid or oversized input');
  });
});
