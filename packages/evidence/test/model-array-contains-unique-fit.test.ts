import { describe, expect, it } from 'vitest';
import { compareModelArrayContainsUniqueFit as compare } from '../src/model-array-contains-unique-fit.js';

const domain = (type: unknown, values: unknown[]) => ({ type, enum: values });
const items = domain('string', ['private-match', 'private-other', 'third']);
const contains = domain('string', ['private-match', 'outside']);
const array = { type: 'array', items, contains, uniqueItems: true, minItems: 3 };
const conflict = { ...array, minContains: 2 };
const schema = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
});
const single = (values: unknown) => schema({ values });
const baseline = single(array);
const finding = { status: 'complete', diagnostics: [{ code: 'newly-impossible-required-array' }] };
const noFinding = { status: 'complete', diagnostics: [] };
const inconclusive = {
  status: 'inconclusive',
  validatorVersion: '1.0.0',
  evidenceLevel: 'model_inferred',
  diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
};

describe('ModelGuard unique array contains fit', () => {
  it('reports only counts when enough distinct items exist but too few match', () => {
    const result = compare(baseline, single(conflict));
    expect(result).toEqual({
      status: 'complete',
      validatorVersion: '1.0.0',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'newly-impossible-required-array',
          property: 'values',
          minItems: 3,
          minContains: 2,
          distinctItems: 3,
          distinctMatches: 1,
          distinctNonMatches: 2,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
    expect(compare(single(conflict), baseline)).toMatchObject(noFinding);
    expect(compare(single(conflict), single(conflict))).toMatchObject(noFinding);
  });

  it('checks nonmatching capacity under maxContains and respects zero limits', () => {
    const capped = {
      ...array,
      contains: domain('string', ['third', 'private-match']),
      maxItems: 3,
      maxContains: 1,
    };
    expect(compare(baseline, single(capped)).diagnostics).toMatchObject([
      {
        minContains: 1,
        maxContains: 1,
        minItems: 3,
        maxItems: 3,
        distinctMatches: 2,
        distinctNonMatches: 1,
      },
    ]);
    expect(compare(baseline, single({ ...capped, minItems: 2 }))).toMatchObject(noFinding);
    const zero = { ...array, minContains: 0, maxContains: 0 };
    expect(compare(baseline, single(zero)).diagnostics).toMatchObject([
      { minContains: 0, maxContains: 0 },
    ]);
    expect(compare(baseline, single({ ...zero, minItems: 2 }))).toMatchObject(noFinding);
    expect(compare(baseline, single({ ...zero, minItems: 0, maxItems: 0 }))).toMatchObject(
      noFinding,
    );
  });

  it('filters both enums by type and compares JSON scalars without coercion', () => {
    const mixed = {
      type: 'array',
      uniqueItems: true,
      items: domain(['string', 'integer', 'boolean', 'null'], [1, '1', false, null, -0, 1.5]),
      contains: domain(['number', 'integer', 'null'], [1, '1', false, null, 0, 1.5]),
      minContains: 4,
    };
    expect(compare(baseline, single(mixed)).diagnostics).toMatchObject([
      {
        distinctItems: 5,
        distinctMatches: 3,
        distinctNonMatches: 2,
        minItems: 0,
      },
    ]);
    expect(compare(baseline, single({ ...mixed, minContains: 3 }))).toMatchObject(noFinding);
  });

  it('detects a lost match when only the string form of a number leaves contains', () => {
    const both = domain(['number', 'string'], [1, '1']);
    const before = { ...conflict, minItems: 2, items: both, contains: both };
    const after = { ...before, contains: domain(['number', 'string'], [1, '2']) };
    expect(compare(single(before), single(after)).diagnostics).toMatchObject([
      { distinctItems: 2, distinctMatches: 1, distinctNonMatches: 1 },
    ]);
    expect(compare(single(after), single(before))).toMatchObject(noFinding);
  });

  it('requires both constraints to cause the contradiction', () => {
    for (const field of [
      { ...conflict, uniqueItems: false },
      { type: 'array', items, contains, minContains: 2 },
      { ...conflict, minItems: 4 },
      { ...conflict, minItems: 0, maxItems: 1 },
      { ...array, contains: domain('string', ['outside']) },
      { ...array, contains: items, maxContains: 1 },
      { type: 'array', items, uniqueItems: true, minContains: 4 },
      { ...array, minContains: 0 },
    ]) {
      expect(compare(baseline, single(field))).toMatchObject(noFinding);
    }
  });

  it('compares retained required properties and suppresses previously impossible arrays', () => {
    const after = single(conflict);
    expect(compare(schema({}), after)).toMatchObject(noFinding);
    expect(compare(baseline, schema({}))).toMatchObject(noFinding);
    expect(compare(baseline, schema({ values: conflict }, []))).toMatchObject(noFinding);
    expect(compare(schema({ values: conflict }, []), after)).toMatchObject(finding);
    expect(compare(single({ ...array, minItems: 4 }), after)).toMatchObject(noFinding);
    const disjoint = { ...array, uniqueItems: false, contains: domain('string', ['outside']) };
    expect(compare(single(disjoint), after)).toMatchObject(noFinding);
    expect(compare(single({ ...conflict, uniqueItems: false }), after)).toMatchObject(finding);
    expect(compare(single({ type: 'array', items, uniqueItems: true }), after)).toMatchObject(
      finding,
    );
  });

  it('orders by property regardless of declaration, required or enum order', () => {
    const before = schema({ z: array, a: array });
    const reversed = {
      ...conflict,
      items: domain('string', [...items.enum].reverse()),
      contains: domain('string', [...contains.enum].reverse()),
    };
    const result = compare(before, schema({ z: conflict, a: conflict }));
    expect(result.diagnostics).toMatchObject([{ property: 'a' }, { property: 'z' }]);
    expect(compare(before, schema({ a: reversed, z: reversed }))).toEqual(result);
  });

  it('accepts matching modern dialects and rejects mismatches and older drafts', () => {
    const draft = (version: string) => ({
      $schema: 'https://json-schema.org/draft/' + version + '/schema',
    });
    for (const version of ['2019-09', '2020-12']) {
      const before = { ...baseline, ...draft(version) };
      const after = { ...single(conflict), ...draft(version) };
      expect(compare(before, after)).toMatchObject(finding);
      expect(compare(before, { ...after, ...draft('07') })).toEqual(inconclusive);
    }
    expect(
      compare({ ...baseline, ...draft('2019-09') }, { ...baseline, ...draft('2020-12') }),
    ).toEqual(inconclusive);
  });

  it('rejects mixed compositions or malformed siblings on either side without partial findings', () => {
    for (const bad of [
      { ...array, anyOf: [array] },
      { ...array, prefixItems: [items] },
      { ...array, contains: { ...contains, allOf: [items] } },
      { ...array, items: { $ref: '#/private-match' } },
      { ...array, items: domain('number', [0, -0]) },
      { ...array, contains: domain('string', []) },
      { ...array, contains: domain('string', [{}]) },
      { ...array, items: domain(['string', 'string'], ['x']) },
      { ...array, uniqueItems: 'true' },
      { ...array, maxContains: 0 },
      { ...array, minContains: -1 },
      { ...array, minItems: 0.5 },
      { ...array, maxItems: 2 },
      { ...array, maxContains: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      const input = schema({ values: conflict, other: bad }, ['values']);
      expect(compare(baseline, input)).toEqual(inconclusive);
      expect(compare(input, single(conflict))).toEqual(inconclusive);
    }
    expect(compare(baseline, schema({ values: conflict }, ['missing']))).toEqual(inconclusive);
    expect(compare(baseline, schema({ values: conflict }, ['values', 'values']))).toEqual(
      inconclusive,
    );
  });

  it('bounds decoded inputs and never calls accessors or iterates to a schema limit', () => {
    const values = Array.from({ length: 64 }, (_, index) => index);
    const large = {
      ...conflict,
      items: domain('number', values),
      contains: domain('integer', values),
      minContains: Number.MAX_SAFE_INTEGER,
    };
    expect(compare(baseline, single(large)).diagnostics).toMatchObject([{ distinctMatches: 64 }]);
    let reads = 0;
    const accessor = {
      ...conflict,
      get items() {
        reads++;
        return items;
      },
    };
    const cycle: unknown[] = [];
    cycle.push(cycle);
    for (const invalid of [cycle, Array(1), [NaN], ['x'.repeat(513)], [...values, 64]]) {
      expect(
        compare(baseline, single({ ...conflict, contains: domain('string', invalid) })),
      ).toEqual(inconclusive);
    }
    expect(compare(single(accessor), baseline)).toEqual(inconclusive);
    const oversized = Object.fromEntries(Array.from({ length: 160 }, (_, i) => [String(i), large]));
    expect(compare(baseline, schema(oversized))).toEqual(inconclusive);
    expect(reads).toBe(0);
  });

  it('agrees with enumeration of small arrays including repetitions', () => {
    const values = [0, 1, 2];
    const arrays: number[][] = [[]];
    for (const prefix of arrays) {
      if (prefix.length < 3) for (const value of values) arrays.push([...prefix, value]);
    }
    const intervals = [0, 1, 2, 3].flatMap((min) =>
      [0, 1, 2, 3].filter((max) => max >= min).map((max) => [min, max] as const),
    );
    for (let mask = 0; mask < 8; mask++) {
      const matches = values.filter((value) => mask & (1 << value));
      if (!matches.length) matches.push(9);
      for (const [minItems, maxItems] of intervals) {
        const sized = arrays.filter((a) => a.length >= minItems && a.length <= maxItems);
        for (const [minContains, maxContains] of intervals) {
          const unique = (a: number[]) => new Set(a).size === a.length;
          const satisfies = (a: number[]) => {
            const count = a.filter((value) => matches.includes(value)).length;
            return count >= minContains && count <= maxContains;
          };
          const expected =
            sized.some(unique) &&
            sized.some(satisfies) &&
            !sized.some((a) => unique(a) && satisfies(a));
          const candidate = {
            type: 'array',
            uniqueItems: true,
            items: domain('number', values),
            contains: domain('number', matches),
            minItems,
            maxItems,
            minContains,
            maxContains,
          };
          expect(compare(baseline, single(candidate))).toMatchObject({
            status: 'complete',
            diagnostics: expected ? [{ property: 'values' }] : [],
          });
        }
      }
    }
  });
});
