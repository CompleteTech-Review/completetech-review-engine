import { describe, expect, it } from 'vitest';
import { compareModelTupleContainsCapacity as compare } from '../src/model-tuple-contains-capacity.js';

const hit = { type: 'string', const: 'target' };
const miss = { type: 'string', enum: ['other'] };
const mixed = { type: 'string', enum: ['target', 'other'] };
const tuple = (prefixItems: unknown[], options: Record<string, unknown> = {}) => ({
  type: 'array',
  prefixItems,
  items: false,
  contains: hit,
  ...options,
});
const feasible = tuple([mixed]);
const provenance = { validatorVersion: '1.0.0', evidenceLevel: 'model_inferred' };
const quiet = { ...provenance, status: 'complete', diagnostics: [] };
const inconclusive = {
  ...provenance,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
};

describe('ModelGuard tuple contains capacity', () => {
  it('counts only forced matches in the required prefix against maxContains', () => {
    const slots = [hit, mixed, hit, hit];
    const before = tuple(slots, { minItems: 2, maxContains: 1 });
    const after = tuple(slots, { minItems: 3, maxContains: 1 });
    expect(compare(before, after)).toEqual({
      ...provenance,
      status: 'complete',
      diagnostics: [
        {
          code: 'newly-impossible-max-contains',
          limit: 1,
          minMatches: 2,
          maxMatches: 4,
          limitingPositions: [0, 2],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('counts possible matches through maxItems and identifies nonmatching positions', () => {
    const slots = [miss, hit, mixed, miss, hit];
    const before = tuple(slots, { minItems: 2, minContains: 3 });
    const after = tuple(slots, { minItems: 2, minContains: 3, maxItems: 4 });
    expect(compare(before, after)).toEqual({
      ...provenance,
      status: 'complete',
      diagnostics: [
        {
          code: 'newly-impossible-min-contains',
          limit: 3,
          minMatches: 1,
          maxMatches: 2,
          limitingPositions: [0, 3],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('accepts a shorter prefix, an intermediate prefix, and equality at either extreme', () => {
    for (const count of [0, 1, 2]) {
      const after = tuple([miss, hit, hit], {
        minItems: 1,
        minContains: count,
        maxContains: count,
      });
      expect(compare(feasible, after)).toEqual(quiet);
    }
    expect(
      compare(feasible, tuple([hit, mixed], { minItems: 2, minContains: 1, maxContains: 1 })),
    ).toEqual(quiet);
  });

  it('uses the default minimum of one even for an empty tuple and honors zero', () => {
    const empty = tuple([], { minContains: 0, maxContains: 0 });
    expect(compare(feasible, empty)).toEqual(quiet);
    expect(compare(empty, tuple([])).diagnostics).toEqual([
      {
        code: 'newly-impossible-min-contains',
        limit: 1,
        minMatches: 0,
        maxMatches: 0,
        limitingPositions: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(compare(empty, tuple([hit], { maxItems: 0 }))).toEqual(compare(empty, tuple([])));
  });

  it('reports a lost match but suppresses existing impossibility and recovery', () => {
    const impossible = tuple([miss]);
    expect(compare(feasible, impossible).diagnostics).toMatchObject([
      {
        code: 'newly-impossible-min-contains',
        limitingPositions: [0],
      },
    ]);
    expect(compare(impossible, impossible)).toEqual(quiet);
    expect(compare(impossible, tuple([hit, hit], { minItems: 2, maxContains: 1 }))).toEqual(quiet);
    expect(compare(impossible, feasible)).toEqual(quiet);
  });

  it('distinguishes primitive values and handles integer membership without coercion', () => {
    const positions = [
      { type: 'number', enum: [0, 1] },
      { type: 'number', const: 1.5 },
      { type: ['boolean', 'null'], enum: [false, null] },
      { type: 'string', const: '0' },
    ];
    for (const [contains, minMatches, maxMatches] of [
      [{ type: 'integer' }, 1, 1],
      [{ type: 'number' }, 2, 2],
      [{ type: 'number', const: -0 }, 0, 1],
      [{ type: 'boolean', const: false }, 0, 1],
      [{ type: 'null', const: null }, 0, 1],
    ] as const) {
      const after = tuple(positions, { contains, minItems: 4, minContains: 3 });
      expect(compare(feasible, after).diagnostics).toMatchObject([{ minMatches, maxMatches }]);
    }
  });

  it('filters domains by type and includes implicit boolean and null domains', () => {
    const after = tuple(
      [
        { enum: [null] },
        { type: 'boolean' },
        { type: 'null' },
        { type: 'string', enum: ['other', null] },
      ],
      {
        minItems: 4,
        contains: { type: 'null' },
        minContains: 0,
        maxContains: 0,
      },
    );
    expect(compare(feasible, after).diagnostics).toMatchObject([
      {
        code: 'newly-impossible-max-contains',
        limit: 0,
        minMatches: 2,
        maxMatches: 2,
        limitingPositions: [0, 2],
      },
    ]);
  });

  it('requires an explicit predicate and a bound on every reachable position', () => {
    const prefix = { type: 'array', prefixItems: [hit] };
    expect(compare(feasible, { ...prefix, items: false })).toEqual(inconclusive);
    expect(compare(feasible, { ...prefix, contains: hit })).toEqual(inconclusive);
    expect(compare(feasible, { ...prefix, contains: hit, maxItems: 2 })).toEqual(inconclusive);
    expect(compare(feasible, { ...prefix, contains: hit, maxItems: 1 })).toEqual(quiet);
    expect(
      compare(feasible, { ...prefix, contains: hit, items: false, maxItems: 2, minContains: 2 })
        .diagnostics,
    ).toMatchObject([{ minMatches: 0, maxMatches: 1, limitingPositions: [] }]);
  });

  it('handles a finite repeated tail and ignores an open tail beyond the length cap', () => {
    const before = tuple([miss], { items: hit, maxItems: 4, minContains: 3 });
    expect(compare(feasible, before)).toEqual(quiet);
    expect(
      compare(before, { ...before, minItems: 4, minContains: 1, maxContains: 2 }).diagnostics,
    ).toMatchObject([{ minMatches: 3, maxMatches: 3, limitingPositions: [1, 2, 3] }]);
    expect(compare(before, tuple([hit], { items: true, maxItems: 1 }))).toEqual(quiet);
  });

  it('declines unbounded, unresolved or oversized tails on either side', () => {
    for (const options of [
      { items: true },
      { items: mixed },
      { items: true, maxItems: 2 },
      { items: { type: 'string' }, maxItems: 2 },
      { items: hit, maxItems: Number.MAX_SAFE_INTEGER },
    ]) {
      const unresolved = tuple([miss], options);
      expect(compare(feasible, unresolved)).toEqual(inconclusive);
      expect(compare(unresolved, tuple([miss]))).toEqual(inconclusive);
    }
  });

  it('returns only an inconclusive diagnostic for unsupported predicates, domains and limits', () => {
    for (const options of [
      { uniqueItems: true },
      { $schema: 'https://json-schema.org/draft/2019-09/schema' },
      { prefixItems: [{ type: 'number', enum: [Number.MAX_SAFE_INTEGER + 1] }] },
      { prefixItems: [{ type: 'boolean', enum: [null] }] },
      { prefixItems: [{ type: ['null', 'null'] }] },
      { prefixItems: [{ const: 1, enum: [1] }] },
      { contains: { anyOf: [hit, miss] } },
      { contains: { type: 'integer', const: '1' } },
      { contains: { type: 'string', pattern: 'target' } },
      { prefixItems: [{ $ref: '#/other' }] },
      { prefixItems: [{ type: 'string' }] },
      { prefixItems: [{ enum: [] }] },
      { prefixItems: [{ enum: [0, -0] }] },
      { prefixItems: [{ enum: [{}] }] },
      { minItems: 2 },
      { maxItems: -1 },
      { minContains: 1.5 },
      { maxContains: 0 },
      { minContains: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      const unsupported = tuple([miss], options);
      expect(compare(feasible, unsupported)).toEqual(inconclusive);
      expect(compare(unsupported, feasible)).toEqual(inconclusive);
    }
  });

  it('is deterministic under enum reordering and leaves the input untouched', () => {
    const after = tuple([mixed, miss], { minContains: 2 });
    const copy = structuredClone(after);
    const result = compare(feasible, after);
    expect(after).toEqual(copy);
    expect(
      compare(feasible, tuple([{ ...mixed, enum: ['other', 'target'] }, miss], { minContains: 2 })),
    ).toEqual(result);
  });

  it('enforces decoded graph limits on both sides without reading accessors', () => {
    const cycle: unknown[] = [];
    cycle.push(cycle);
    const getter = Object.defineProperty({}, 'contains', {
      enumerable: true,
      get() {
        throw new Error('unexpected read');
      },
    });
    const deep = Array.from({ length: 13 }).reduce<unknown>((node) => [node], null);
    const wide = Array.from({ length: 1001 }, () => null);
    const large = Array.from({ length: 20 }, () => wide.slice(1));
    for (const invalid of [
      cycle,
      getter,
      deep,
      wide,
      large,
      'x'.repeat(513),
      new Array(2),
      NaN,
      undefined,
    ]) {
      expect(() => compare(feasible, invalid)).toThrow('invalid or oversized input');
      expect(() => compare(invalid, feasible)).toThrow('invalid or oversized input');
    }
  });
});
