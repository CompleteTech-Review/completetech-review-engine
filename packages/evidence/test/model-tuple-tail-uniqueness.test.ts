import { describe, expect, it } from 'vitest';
import {
  MODEL_TUPLE_TAIL_UNIQUENESS_VERSION,
  compareModelTupleTailUniqueness,
} from '../src/model-tuple-tail-uniqueness.js';

const schema = (properties: Record<string, unknown>, required: readonly string[] = ['values']) => ({
  type: 'object',
  properties,
  required,
});

const tuple = (
  prefixItems: readonly unknown[],
  items: unknown,
  options: Record<string, unknown> = {},
) => ({
  type: 'array',
  prefixItems,
  items,
  ...options,
});

const slot = (type: string | readonly string[], values: readonly unknown[]) => ({
  type,
  enum: values,
});

/** Brute-force satisfiability oracle for small domains (values encoded as JSON type:value strings). */
function bruteForceSatisfiable(domains: readonly (readonly string[])[]): boolean {
  const used = new Set<string>();
  function search(index: number): boolean {
    if (index === domains.length) return true;
    for (const value of domains[index]!) {
      if (used.has(value)) continue;
      used.add(value);
      if (search(index + 1)) return true;
      used.delete(value);
    }
    return false;
  }
  return search(0);
}

describe('ModelGuard tuple tail uniqueness', () => {
  it('detects a formerly valid tuple that loses its only viable tail choice', () => {
    const before = schema({
      values: tuple(
        [slot('string', ['a']), slot('string', ['b'])],
        slot('string', ['a', 'b', 'c']),
        {
          minItems: 3,
          uniqueItems: true,
        },
      ),
    });
    const after = schema({
      values: tuple([slot('string', ['a']), slot('string', ['b'])], slot('string', ['a', 'b']), {
        minItems: 3,
        uniqueItems: true,
      }),
    });
    const result = compareModelTupleTailUniqueness(before, after);
    expect(result).toEqual({
      validatorVersion: MODEL_TUPLE_TAIL_UNIQUENESS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'newly-impossible-required-tuple-tail',
          property: 'values',
          prefixLength: 2,
          minItems: 3,
          tailRequired: 1,
          positions: [0, 1, 2],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('uses an alternative prefix assignment to restore tail feasibility', () => {
    const before = schema({
      values: tuple(
        [slot('string', ['a', 'c']), slot('string', ['b'])],
        slot('string', ['a', 'b']),
        { minItems: 3, uniqueItems: true },
      ),
    });
    const narrowed = schema({
      values: tuple([slot('string', ['a']), slot('string', ['b'])], slot('string', ['a', 'b']), {
        minItems: 3,
        uniqueItems: true,
      }),
    });
    // Reassigning position 0 from 'a' to 'c' frees 'a' for the required tail slot.
    expect(compareModelTupleTailUniqueness(before, before).diagnostics).toEqual([]);
    // Removing 'c' from position 0 keeps the prefix satisfiable but breaks the tail.
    expect(compareModelTupleTailUniqueness(before, narrowed).diagnostics).toEqual([
      {
        code: 'newly-impossible-required-tuple-tail',
        property: 'values',
        prefixLength: 2,
        minItems: 3,
        tailRequired: 1,
        positions: [0, 1, 2],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores tuples when minItems equals prefix length or is smaller', () => {
    const before = schema({
      values: tuple([slot('string', ['a']), slot('string', ['b'])], slot('string', ['a']), {
        minItems: 2,
        uniqueItems: false,
      }),
    });
    const afterEqual = schema({
      values: tuple([slot('string', ['a']), slot('string', ['b'])], slot('string', ['a']), {
        minItems: 2,
        uniqueItems: true,
      }),
    });
    const afterSmaller = schema({
      values: tuple([slot('string', ['a']), slot('string', ['b'])], slot('string', ['a']), {
        minItems: 1,
        uniqueItems: true,
      }),
    });
    expect(compareModelTupleTailUniqueness(before, afterEqual).diagnostics).toEqual([]);
    expect(compareModelTupleTailUniqueness(before, afterSmaller).diagnostics).toEqual([]);
  });

  it('skips tuples whose finite prefix is already unsatisfiable', () => {
    const before = schema({
      values: tuple([slot('string', ['a']), slot('string', ['a'])], slot('string', ['b', 'c']), {
        minItems: 3,
        uniqueItems: false,
      }),
    });
    const after = schema({
      values: tuple([slot('string', ['a']), slot('string', ['a'])], slot('string', ['b']), {
        minItems: 3,
        uniqueItems: true,
      }),
    });
    expect(compareModelTupleTailUniqueness(before, after).diagnostics).toEqual([]);
  });

  it('distinguishes type-distinct scalars and unifies integer/number values', () => {
    const distinctBefore = schema({
      values: tuple(
        [slot('string', ['1']), slot('integer', [1]), slot('boolean', [true])],
        slot('null', [null]),
        { minItems: 4, uniqueItems: false },
      ),
    });
    const distinctAfter = schema({
      values: tuple(
        [slot('string', ['1']), slot('integer', [1]), slot('boolean', [true])],
        slot('null', [null]),
        { minItems: 4, uniqueItems: true },
      ),
    });
    expect(compareModelTupleTailUniqueness(distinctBefore, distinctAfter).diagnostics).toEqual([]);

    const numericBefore = schema({
      values: tuple([slot('integer', [1])], slot('number', [1]), {
        minItems: 2,
        uniqueItems: false,
      }),
    });
    const numericAfter = schema({
      values: tuple([slot('integer', [1])], slot('number', [1]), {
        minItems: 2,
        uniqueItems: true,
      }),
    });
    expect(compareModelTupleTailUniqueness(numericBefore, numericAfter).diagnostics).toEqual([
      {
        code: 'newly-impossible-required-tuple-tail',
        property: 'values',
        prefixLength: 1,
        minItems: 2,
        tailRequired: 1,
        positions: [0, 1],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('rejects repeated enum values and ambiguous numeric identities without echoing content', () => {
    const valid = schema({
      values: tuple([slot('string', ['a'])], slot('string', ['b']), {
        minItems: 2,
        uniqueItems: true,
      }),
    });
    const marker = 'PRIVATE_ENUM_MARKER';
    const bad: unknown[] = [
      schema({
        values: tuple([slot('string', [marker, marker])], slot('string', ['b']), {
          minItems: 2,
          uniqueItems: true,
        }),
      }),
      schema({
        values: tuple([slot('string', ['a'])], slot('string', [marker, marker]), {
          minItems: 2,
          uniqueItems: true,
        }),
      }),
      schema({
        values: tuple([slot('number', [0, -0])], slot('number', [1]), {
          minItems: 2,
          uniqueItems: true,
        }),
      }),
      schema({
        values: tuple([slot('number', [1, 1.0])], slot('number', [2]), {
          minItems: 2,
          uniqueItems: true,
        }),
      }),
    ];
    // Duplicate required name
    bad.push({
      type: 'object',
      properties: {
        values: tuple([slot('string', [marker])], slot('string', ['b']), {
          minItems: 2,
          uniqueItems: true,
        }),
      },
      required: ['values', 'values'],
    });

    for (const candidate of bad) {
      const result = compareModelTupleTailUniqueness(valid, candidate);
      expect(result.status).toBe('inconclusive');
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(JSON.stringify(result)).not.toContain(marker);
    }
  });

  it('leaves unbounded or unsupported domains inconclusive without emitting model content', () => {
    const valid = schema({
      values: tuple([slot('string', ['a'])], slot('string', ['b']), {
        minItems: 2,
        uniqueItems: true,
      }),
    });
    const marker = 'UNSUPPORTED_MARKER';
    const bad: unknown[] = [
      undefined,
      null,
      // missing items
      schema({
        values: {
          type: 'array',
          prefixItems: [slot('string', [marker])],
          minItems: 2,
          uniqueItems: true,
        },
      }),
      // unbounded items (no enum)
      schema({
        values: tuple(
          [slot('string', [marker])],
          { type: 'string' },
          {
            minItems: 2,
            uniqueItems: true,
          },
        ),
      }),
      // boolean items
      schema({
        values: tuple([slot('string', [marker])], true, { minItems: 2, uniqueItems: true }),
      }),
      // unsupported keyword
      schema({
        values: {
          type: 'array',
          prefixItems: [slot('string', [marker])],
          items: slot('string', [marker]),
          minItems: 2,
          uniqueItems: true,
          maxItems: 4,
        },
      }),
      // invalid minItems
      schema({
        values: tuple([slot('string', [marker])], slot('string', [marker]), {
          minItems: -1,
          uniqueItems: true,
        }),
      }),
    ];
    for (const candidate of bad) {
      const result = compareModelTupleTailUniqueness(valid, candidate);
      expect(result.status).toBe('inconclusive');
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(JSON.stringify(result)).not.toContain(marker);
    }
  });

  it('matches exhaustive enumeration across small generated cases', () => {
    const universe = ['a', 'b', 'c'];
    const subsets: string[][] = [];
    for (let mask = 1; mask < 1 << universe.length; mask++) {
      subsets.push(universe.filter((_, idx) => (mask & (1 << idx)) !== 0));
    }

    const nonUnique = (p0: string[], p1: string[], tail: string[], minItems: number) =>
      schema({
        values: tuple([slot('string', p0), slot('string', p1)], slot('string', tail), {
          minItems,
          uniqueItems: false,
        }),
      });
    const unique = (p0: string[], p1: string[], tail: string[], minItems: number) =>
      schema({
        values: tuple([slot('string', p0), slot('string', p1)], slot('string', tail), {
          minItems,
          uniqueItems: true,
        }),
      });

    let checked = 0;
    for (const p0 of subsets) {
      for (const p1 of subsets) {
        const prefixOk = bruteForceSatisfiable([p0, p1]);
        for (const tail of subsets) {
          for (const minItems of [2, 3, 4]) {
            const tailCount = minItems - 2;
            const jointDomains = [p0, p1, ...Array.from({ length: tailCount }, () => tail)];
            const jointOk = bruteForceSatisfiable(jointDomains);
            const expectedConflict = tailCount > 0 && prefixOk && !jointOk;

            const result = compareModelTupleTailUniqueness(
              nonUnique(p0, p1, tail, minItems),
              unique(p0, p1, tail, minItems),
            );
            expect(result.status).toBe('complete');
            expect(result.diagnostics.length === 1).toBe(expectedConflict);
            if (expectedConflict) {
              expect(result.diagnostics[0]).toMatchObject({
                code: 'newly-impossible-required-tuple-tail',
                property: 'values',
                prefixLength: 2,
                minItems,
                tailRequired: tailCount,
                evidenceLevel: 'model_inferred',
              });
            }
            checked++;
          }
        }
      }
    }
    expect(checked).toBe(7 * 7 * 7 * 3);
  });

  it('enforces exact prefix, tail, enum, and diagnostic output bounds', () => {
    const values = Array.from({ length: 64 }, (_, index) => `v${index}`);
    const atPrefixAndEnumLimit = schema({
      values: tuple(
        values.map(() => slot('string', values)),
        slot('string', values),
        { minItems: 128, uniqueItems: true },
      ),
    });
    expect(compareModelTupleTailUniqueness(atPrefixAndEnumLimit, atPrefixAndEnumLimit).status).toBe(
      'complete',
    );

    const tooManyEnums = schema({
      values: tuple([slot('string', ['a'])], slot('string', [...values, 'v64']), {
        minItems: 2,
        uniqueItems: true,
      }),
    });
    expect(compareModelTupleTailUniqueness(atPrefixAndEnumLimit, tooManyEnums).status).toBe(
      'inconclusive',
    );

    const tooManyPrefix = schema({
      values: tuple(
        Array.from({ length: 65 }, () => slot('string', ['a'])),
        slot('string', ['b']),
        { minItems: 66, uniqueItems: true },
      ),
    });
    expect(compareModelTupleTailUniqueness(atPrefixAndEnumLimit, tooManyPrefix).status).toBe(
      'inconclusive',
    );

    const tooManyTail = schema({
      values: tuple([slot('string', ['a'])], slot('string', ['b']), {
        minItems: 66, // tailRequired = 65 > MAX_TAIL (64)
        uniqueItems: true,
      }),
    });
    expect(compareModelTupleTailUniqueness(atPrefixAndEnumLimit, tooManyTail).status).toBe(
      'inconclusive',
    );

    const manyProps = (count: number, uniqueItems: boolean) => {
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      for (let i = 0; i < count; i++) {
        const name = `p${i}`;
        required.push(name);
        properties[name] = tuple([slot('string', ['a'])], slot('string', ['a']), {
          minItems: 2,
          uniqueItems,
        });
      }
      return schema(properties, required);
    };
    expect(
      compareModelTupleTailUniqueness(manyProps(128, false), manyProps(128, true)).status,
    ).toBe('complete');
    expect(
      compareModelTupleTailUniqueness(manyProps(129, false), manyProps(129, true)).status,
    ).toBe('inconclusive');
  });

  it('sorts diagnostics deterministically across property and enum permutations', () => {
    const before = (order: readonly string[]) => {
      const defs: Record<string, unknown> = {
        z: tuple([slot('string', ['a'])], slot('string', ['a']), {
          minItems: 2,
          uniqueItems: false,
        }),
        a: tuple([slot('string', ['x', 'y'])], slot('string', ['y', 'x']), {
          minItems: 3,
          uniqueItems: false,
        }),
      };
      const properties: Record<string, unknown> = {};
      for (const key of order) properties[key] = defs[key];
      return schema(properties, order);
    };
    const after = (order: readonly string[], enumFlip: boolean) => {
      const defs: Record<string, unknown> = {
        z: tuple([slot('string', ['a'])], slot('string', ['a']), {
          minItems: 2,
          uniqueItems: true,
        }),
        a: tuple(
          [slot('string', enumFlip ? ['y', 'x'] : ['x', 'y'])],
          slot('string', enumFlip ? ['x', 'y'] : ['y', 'x']),
          { minItems: 3, uniqueItems: true },
        ),
      };
      const properties: Record<string, unknown> = {};
      for (const key of order) properties[key] = defs[key];
      return schema(properties, order);
    };
    const first = compareModelTupleTailUniqueness(before(['z', 'a']), after(['z', 'a'], false));
    const second = compareModelTupleTailUniqueness(before(['a', 'z']), after(['a', 'z'], true));
    expect(first).toEqual(second);
    expect(first.diagnostics.map((d) => ('property' in d ? d.property : d.code))).toEqual([
      'a',
      'z',
    ]);
  });

  it('does not re-report a tuple whose tail was already impossible in the baseline', () => {
    const impossible = schema({
      values: tuple([slot('string', ['a'])], slot('string', ['a']), {
        minItems: 2,
        uniqueItems: true,
      }),
    });
    expect(compareModelTupleTailUniqueness(impossible, impossible).diagnostics).toEqual([]);
  });
});
