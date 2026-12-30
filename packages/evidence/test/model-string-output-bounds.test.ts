import { describe, expect, it } from 'vitest';
import { compareModelStringOutputBounds } from '../src/model-string-output-bounds.js';

const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const string = (limits: Record<string, unknown> = {}) => ({ type: 'string', ...limits });

describe('ModelGuard string output bounds', () => {
  it('reports newly restrictive lower and upper bounds with effective prior and current limits', () => {
    expect(
      compareModelStringOutputBounds(
        schema({ absentMin: string(), max: string({ maxLength: 20 }) }),
        schema({ absentMin: string({ minLength: 2 }), max: string({ maxLength: 12 }) }),
      ),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'increased-min-length',
          property: 'absentMin',
          beforeLimit: 0,
          afterLimit: 2,
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'decreased-max-length',
          property: 'max',
          beforeLimit: 20,
          afterLimit: 12,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('treats an omitted minimum as zero and an omitted maximum as unbounded', () => {
    const result = compareModelStringOutputBounds(
      schema({ min: string(), max: string() }),
      schema({ min: string({ minLength: 0 }), max: string({ maxLength: 0 }) }),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'decreased-max-length',
        property: 'max',
        beforeLimit: null,
        afterLimit: 0,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores relaxed bounds and properties absent from either revision', () => {
    expect(
      compareModelStringOutputBounds(
        schema({ value: string({ minLength: 3, maxLength: 5 }), removed: string() }),
        schema({ value: string({ minLength: 1, maxLength: 9 }), added: string({ minLength: 4 }) }),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('matches properties independent of declaration order and ignores simple non-string fields', () => {
    const before = schema({ z: string({ maxLength: 9 }), count: { type: 'integer' }, a: string() });
    const after = schema({
      a: string({ minLength: 1 }),
      count: { type: 'number' },
      z: string({ maxLength: 4 }),
    });
    const result = compareModelStringOutputBounds(before, after);
    expect(result.diagnostics.map((item) => 'property' in item && item.property)).toEqual([
      'a',
      'z',
    ]);
    expect(compareModelStringOutputBounds(structuredClone(before), structuredClone(after))).toEqual(
      result,
    );
  });

  it('returns inconclusive without partial diagnostics for invalid limits or unsupported schemas', () => {
    const valid = schema({ a: string({ maxLength: 8 }), b: string() });
    const invalidSchemas = [
      schema({ a: string({ minLength: -1 }) }),
      schema({ a: string({ maxLength: Number.MAX_SAFE_INTEGER + 1 }) }),
      schema({ a: string({ minLength: 8, maxLength: 7 }) }),
      schema({ a: { anyOf: [string()] } }),
      schema({ a: { $ref: '#/$defs/Value' } }),
      { ...valid, allOf: [valid] },
      schema({ a: { type: 'string', pattern: 'x' } }),
    ];
    for (const invalid of invalidSchemas) {
      expect(compareModelStringOutputBounds(valid, invalid)).toEqual({
        validatorVersion: '1.0.0',
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });

  it('rejects oversized and non-JSON decoded input', () => {
    const valid = schema({ value: string() });
    expect(() =>
      compareModelStringOutputBounds(
        valid,
        schema(Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`p${i}`, string()]))),
      ),
    ).toThrow('invalid or oversized input');
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(() => compareModelStringOutputBounds(cycle, valid)).toThrow(
      'invalid or oversized input',
    );
  });
});
