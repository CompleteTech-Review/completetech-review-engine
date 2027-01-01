import { describe, expect, it } from 'vitest';
import { compareModelArrayUniqueCapacity } from '../src/model-array-unique-capacity.js';

const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const array = (type: string, values: unknown[], options: Record<string, unknown> = {}) => ({
  type: 'array',
  items: { type, enum: values },
  ...options,
});

describe('ModelGuard unique array enum capacity', () => {
  it('accepts an exact fit and reports a new impossible minimum without enum contents', () => {
    const before = schema({
      values: array('string', ['a', 'b'], { minItems: 2, uniqueItems: true }),
    });
    const exactFit = schema({
      values: array('string', ['a', 'b'], { minItems: 2, uniqueItems: true }),
    });
    const impossible = schema({
      values: array('string', ['a', 'b'], { minItems: 3, uniqueItems: true }),
    });
    expect(compareModelArrayUniqueCapacity(before, exactFit).diagnostics).toEqual([]);
    expect(compareModelArrayUniqueCapacity(before, impossible)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'newly-impossible',
          property: 'values',
          requiredLength: 3,
          capacity: 2,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('detects a shrinking enum, newly enabled uniqueness, and an increased minimum', () => {
    const before = schema({
      shrunk: array('integer', [1, 2, 3], { minItems: 3, uniqueItems: true }),
      uniqueness: array('boolean', [true], { minItems: 2 }),
      minimum: array('null', [null], { minItems: 1, uniqueItems: true }),
    });
    const after = schema({
      shrunk: array('integer', [1, 2], { minItems: 3, uniqueItems: true }),
      uniqueness: array('boolean', [true], { minItems: 2, uniqueItems: true }),
      minimum: array('null', [null], { minItems: 2, uniqueItems: true }),
    });
    expect(compareModelArrayUniqueCapacity(before, after).diagnostics).toEqual([
      {
        code: 'newly-impossible',
        property: 'minimum',
        requiredLength: 2,
        capacity: 1,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'newly-impossible',
        property: 'shrunk',
        requiredLength: 3,
        capacity: 2,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'newly-impossible',
        property: 'uniqueness',
        requiredLength: 2,
        capacity: 1,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('uses the default minimum of zero and suppresses domains already impossible', () => {
    const before = schema({
      absent: array('string', ['x']),
      already: array('number', [1], { minItems: 2, uniqueItems: true }),
    });
    const after = schema({
      absent: array('string', ['x'], { uniqueItems: true }),
      already: array('number', [1], { minItems: 4, uniqueItems: true }),
    });
    expect(compareModelArrayUniqueCapacity(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
  });

  it('treats duplicate enum declarations and unsupported composed items as inconclusive', () => {
    const valid = schema({ values: array('string', ['a']) });
    const invalid = [
      schema({ values: array('string', ['a', 'a'], { minItems: 2, uniqueItems: true }) }),
      schema({ values: { type: 'array', items: { anyOf: [{ type: 'string', enum: ['a'] }] } } }),
      schema({ values: { type: 'array', items: { type: 'string', enum: ['a'], allOf: [] } } }),
    ];
    for (const candidate of invalid) {
      expect(compareModelArrayUniqueCapacity(valid, candidate).status).toBe('inconclusive');
      expect(compareModelArrayUniqueCapacity(candidate, valid).status).toBe('inconclusive');
    }
  });

  it('rejects enum values that do not match the declared scalar type', () => {
    const valid = schema({ values: array('integer', [1]) });
    const invalid = schema({ values: array('integer', [1.5]) });
    expect(compareModelArrayUniqueCapacity(valid, invalid).status).toBe('inconclusive');
  });
});
