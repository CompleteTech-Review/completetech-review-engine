import { describe, expect, it } from 'vitest';
import { compareModelArraySchemas } from '../src/model-array-schema-delta.js';

const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const array = (type: string, limits: Record<string, unknown> = {}) => ({
  type: 'array',
  items: { type },
  ...limits,
});

describe('ModelGuard array schema delta', () => {
  it('reports changed item types and newly tighter bounds for matching named properties', () => {
    expect(
      compareModelArraySchemas(
        schema({ names: array('string'), scores: array('number', { minItems: 1, maxItems: 8 }) }),
        schema({
          names: array('integer', { minItems: 2 }),
          scores: array('number', { minItems: 1, maxItems: 5 }),
        }),
      ),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'changed-array-item-type',
          property: 'names',
          beforeType: 'string',
          afterType: 'integer',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'increased-min-items',
          property: 'names',
          afterLimit: 2,
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'decreased-max-items',
          property: 'scores',
          beforeLimit: 8,
          afterLimit: 5,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('distinguishes absent and explicit zero limits while respecting JSON Schema defaults', () => {
    const result = compareModelArraySchemas(
      schema({ absent: array('string'), zeroMax: array('string'), zeroMin: array('string') }),
      schema({
        absent: array('string'),
        zeroMax: array('string', { maxItems: 0 }),
        zeroMin: array('string', { minItems: 0 }),
      }),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'decreased-max-items',
        property: 'zeroMax',
        afterLimit: 0,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores unchanged arrays and properties not present in both revisions', () => {
    expect(
      compareModelArraySchemas(
        schema({ same: array('boolean', { minItems: 0, maxItems: 4 }), removed: array('null') }),
        schema({ same: array('boolean', { minItems: 0, maxItems: 4 }), added: array('string') }),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('does not report widened minimum or maximum bounds', () => {
    expect(
      compareModelArraySchemas(
        schema({ values: array('string', { minItems: 3, maxItems: 5 }) }),
        schema({ values: array('string', { minItems: 1, maxItems: 9 }) }),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('returns deterministic diagnostics ordered by property, then item type and bounds', () => {
    const before = schema({ z: array('string'), a: array('string') });
    const after = schema({
      z: array('integer', { maxItems: 0 }),
      a: array('number', { minItems: 1 }),
    });
    const expected = compareModelArraySchemas(before, after);
    expect(compareModelArraySchemas(structuredClone(before), structuredClone(after))).toEqual(
      expected,
    );
    expect(
      expected.diagnostics.map((item) =>
        'property' in item ? `${item.property}:${item.code}` : item.code,
      ),
    ).toEqual([
      'a:changed-array-item-type',
      'a:increased-min-items',
      'z:changed-array-item-type',
      'z:decreased-max-items',
    ]);
  });

  it('treats tuples, compositions, references, nested items, and extra keywords as inconclusive', () => {
    const valid = schema({ values: array('string') });
    const unsupported = [
      schema({ values: { type: 'array', items: [{ type: 'string' }, { type: 'number' }] } }),
      schema({ values: { type: 'array', items: { anyOf: [{ type: 'string' }] } } }),
      schema({ values: { type: 'array', items: { $ref: '#/$defs/Value' } } }),
      schema({ values: { type: 'array', items: { type: 'array', items: { type: 'string' } } } }),
      schema({ values: { ...array('string'), uniqueItems: true } }),
      { allOf: [valid] },
    ];
    for (const candidate of unsupported) {
      expect(compareModelArraySchemas(valid, candidate).status).toBe('inconclusive');
      expect(compareModelArraySchemas(candidate, valid).status).toBe('inconclusive');
    }
  });

  it('rejects invalid and inconsistent limits without interpreting them', () => {
    const valid = schema({ values: array('string') });
    for (const limits of [
      { minItems: -1 },
      { maxItems: -1 },
      { minItems: 1.5 },
      { maxItems: Number.MAX_SAFE_INTEGER + 1 },
      { minItems: '0' },
      { minItems: 4, maxItems: 3 },
    ]) {
      const invalid = schema({ values: array('string', limits) });
      expect(compareModelArraySchemas(valid, invalid).status).toBe('inconclusive');
    }
  });

  it('rejects oversized and non-JSON input with a fixed error', () => {
    const valid = schema({ values: array('string') });
    const oversized = schema(
      Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`p${i}`, array('string')])),
    );
    expect(() => compareModelArraySchemas(valid, oversized)).toThrow('invalid or oversized input');
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(() => compareModelArraySchemas(cycle, valid)).toThrow('invalid or oversized input');
  });
});
