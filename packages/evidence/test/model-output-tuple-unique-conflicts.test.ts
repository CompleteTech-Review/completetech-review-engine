import { describe, expect, it } from 'vitest';
import { compareModelOutputTupleUniqueConflicts } from '../src/model-output-tuple-unique-conflicts.js';

const schema = (properties: Record<string, unknown>, required: readonly string[] = ['values']) => ({
  type: 'object',
  properties,
  required,
});
const tuple = (prefixItems: readonly unknown[], options: Record<string, unknown> = {}) => ({
  type: 'array',
  prefixItems,
  ...options,
});
const slot = (type: string, values: readonly unknown[]) => ({ type, enum: values });

describe('ModelGuard tuple unique conflicts', () => {
  it('finds a failing subset even when the total union has enough values', () => {
    const before = schema({
      values: tuple(
        [slot('string', ['a', 'b']), slot('string', ['a', 'b']), slot('string', ['c', 'd'])],
        {
          minItems: 3,
          uniqueItems: false,
        },
      ),
    });
    const after = schema({
      values: tuple([slot('string', ['a']), slot('string', ['a']), slot('string', ['c', 'd'])], {
        minItems: 3,
        uniqueItems: true,
      }),
    });
    expect(compareModelOutputTupleUniqueConflicts(before, after).diagnostics).toEqual([
      {
        code: 'newly-impossible-required-tuple-prefix',
        property: 'values',
        positions: [0, 1],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('uses augmenting reassignment when an early position has alternatives', () => {
    const valid = schema({
      values: tuple([slot('string', ['a', 'b']), slot('string', ['a'])], {
        minItems: 2,
        uniqueItems: true,
      }),
    });
    const impossible = schema({
      values: tuple([slot('string', ['a']), slot('string', ['a'])], {
        minItems: 2,
        uniqueItems: true,
      }),
    });
    expect(compareModelOutputTupleUniqueConflicts(valid, valid).diagnostics).toEqual([]);
    expect(compareModelOutputTupleUniqueConflicts(valid, impossible).diagnostics[0]).toMatchObject({
      positions: [0, 1],
    });
  });

  it('ignores optional suffix positions and is invariant to enum member order', () => {
    const baseline = schema({
      values: tuple(
        [slot('string', ['a', 'b']), slot('string', ['b', 'a']), slot('string', ['x'])],
        {
          minItems: 2,
          uniqueItems: false,
        },
      ),
    });
    const candidate = schema({
      values: tuple(
        [slot('string', ['b', 'a']), slot('string', ['a', 'b']), slot('string', ['x'])],
        {
          minItems: 2,
          uniqueItems: true,
        },
      ),
    });
    expect(compareModelOutputTupleUniqueConflicts(baseline, candidate).diagnostics).toEqual([]);
  });

  it('distinguishes primitive JSON types and ignores a removed uniqueness requirement', () => {
    const before = schema({
      values: tuple([slot('string', ['a']), slot('integer', [1])], {
        minItems: 2,
        uniqueItems: false,
      }),
    });
    const unique = schema({
      values: tuple([slot('string', ['a']), slot('integer', [1])], {
        minItems: 2,
        uniqueItems: true,
      }),
    });
    expect(compareModelOutputTupleUniqueConflicts(before, unique).diagnostics).toEqual([]);
    expect(compareModelOutputTupleUniqueConflicts(unique, before).diagnostics).toEqual([]);
  });

  it('treats a mandatory position with no enum member of its declared type as impossible', () => {
    const before = schema({
      values: tuple([slot('string', [1, 2])], { minItems: 1, uniqueItems: false }),
    });
    const after = schema({
      values: tuple([slot('string', [1, 2])], { minItems: 1, uniqueItems: true }),
    });
    expect(compareModelOutputTupleUniqueConflicts(before, after).diagnostics).toEqual([
      {
        code: 'newly-impossible-required-tuple-prefix',
        property: 'values',
        positions: [0],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns inconclusive for malformed, incomplete, oversized, or unsupported inputs without echoing values', () => {
    const valid = schema({
      values: tuple([slot('string', ['a'])], { minItems: 1, uniqueItems: true }),
    });
    const marker = 'PRIVATE_ENUM_MARKER';
    const bad: unknown[] = [
      undefined,
      null,
      schema({
        values: tuple([slot('string', [marker, marker])], { minItems: 1, uniqueItems: true }),
      }),
      schema({ values: tuple([slot('string', [marker])], { minItems: 2, uniqueItems: true }) }),
      schema({ values: tuple([slot('string', [marker])], { minItems: 1, uniqueItems: 'true' }) }),
      schema({
        values: { type: 'array', items: slot('string', [marker]), minItems: 1, uniqueItems: true },
      }),
      schema({ values: tuple([slot('string', [marker])], { minItems: -1, uniqueItems: true }) }),
    ];
    for (const candidate of bad) {
      const result = compareModelOutputTupleUniqueConflicts(valid, candidate);
      expect(result.status).toBe('inconclusive');
      expect(JSON.stringify(result)).not.toContain(marker);
    }
  });

  it('accepts exact prefix and enum bounds and rejects one beyond either bound', () => {
    const values = Array.from({ length: 64 }, (_, index) => `v${index}`);
    const atLimit = schema({
      values: tuple(
        values.map(() => slot('string', values)),
        {
          minItems: 64,
          uniqueItems: true,
        },
      ),
    });
    expect(compareModelOutputTupleUniqueConflicts(atLimit, atLimit).status).toBe('complete');
    const tooManyEnums = schema({
      values: tuple([slot('string', [...values, 'v64'])], { minItems: 1, uniqueItems: true }),
    });
    expect(compareModelOutputTupleUniqueConflicts(atLimit, tooManyEnums).status).toBe(
      'inconclusive',
    );
    const tooManyPositions = schema({
      values: tuple(
        Array.from({ length: 65 }, () => slot('string', ['x'])),
        {
          minItems: 1,
          uniqueItems: true,
        },
      ),
    });
    expect(compareModelOutputTupleUniqueConflicts(atLimit, tooManyPositions).status).toBe(
      'inconclusive',
    );
  });

  it('is deterministic across property and prefix input permutations', () => {
    const left = schema(
      {
        z: tuple([slot('string', ['a']), slot('string', ['a'])], {
          minItems: 2,
          uniqueItems: true,
        }),
        a: tuple([slot('number', [1]), slot('integer', [1])], { minItems: 2, uniqueItems: true }),
      },
      ['z', 'a'],
    );
    const reordered = schema(
      {
        a: tuple([slot('integer', [1]), slot('number', [1])], { minItems: 2, uniqueItems: true }),
        z: tuple([slot('string', ['a']), slot('string', ['a'])], {
          minItems: 2,
          uniqueItems: true,
        }),
      },
      ['a', 'z'],
    );
    expect(compareModelOutputTupleUniqueConflicts(left, left)).toEqual(
      compareModelOutputTupleUniqueConflicts(reordered, reordered),
    );
  });
});
