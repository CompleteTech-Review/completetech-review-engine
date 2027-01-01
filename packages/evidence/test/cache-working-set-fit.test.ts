import { describe, expect, it } from 'vitest';
import { compareCacheWorkingSetFit } from '../src/cache-working-set-fit.js';

const family = (
  id: string,
  count: number,
  bytes: { state: 'known'; bytes: number } | { state: 'unknown' } = { state: 'known', bytes: 10 },
  scope = 'prod',
  cache = 'redis',
) => ({ scope, cache, family: id, minimumResidentCount: count, minimumEntryBytes: bytes });
const budget = (
  bytes: { state: 'known'; bytes: number } | { state: 'unknown' } = { state: 'known', bytes: 100 },
  scope = 'prod',
  cache = 'redis',
) => ({ scope, cache, usableCapacity: bytes });
const snapshot = (families: ReturnType<typeof family>[], complete = true, disjoint = true) => ({
  complete,
  disjoint,
  families,
});
const compare = (
  baseFamilies: ReturnType<typeof family>[],
  headFamilies: ReturnType<typeof family>[],
  capacity: number | { state: 'unknown' } = 100,
) =>
  compareCacheWorkingSetFit({
    base: snapshot(baseFamilies),
    head: snapshot(headFamilies),
    budgets: {
      base: [budget(typeof capacity === 'number' ? { state: 'known', bytes: capacity } : capacity)],
      head: [budget(typeof capacity === 'number' ? { state: 'known', bytes: capacity } : capacity)],
    },
  });

describe('compareCacheWorkingSetFit', () => {
  it('reports equality as fitting and a one-byte shortfall as a new deficit', () => {
    expect(compare([family('a', 5)], [family('a', 10)]).observations[0]).toMatchObject({
      code: 'within-capacity',
      beforeBytes: '50',
      afterBytes: '100',
      capacityBytes: '100',
    });
    expect(compare([family('a', 5)], [family('a', 11)]).observations[0]).toMatchObject({
      code: 'new-deficit',
      beforeBytes: '50',
      afterBytes: '110',
      deficitBytes: '10',
      contributions: [
        { family: 'a', minimumResidentCount: 11, minimumEntryBytes: 10, requiredBytes: '110' },
      ],
      evidenceLevel: 'model_inferred',
    });
  });

  it('uses exact large products and totals without number overflow', () => {
    const result = compare(
      [family('a', 1_000_000, { state: 'known', bytes: 1_000_000_000 })],
      [family('a', 1_000_000_001, { state: 'known', bytes: 1_000_000_000 })],
      Number.MAX_SAFE_INTEGER,
    );
    expect(result.observations[0]).toMatchObject({
      code: 'new-deficit',
      afterBytes: '1000000001000000000',
    });
  });

  it('groups by deployment scope and cache identity, even when cache names match', () => {
    const result = compareCacheWorkingSetFit({
      base: snapshot([family('a', 1), family('a', 1, { state: 'known', bytes: 10 }, 'stage')]),
      head: snapshot([family('a', 11), family('a', 2, { state: 'known', bytes: 10 }, 'stage')]),
      budgets: {
        base: [budget(), budget({ state: 'known', bytes: 100 }, 'stage')],
        head: [budget(), budget({ state: 'known', bytes: 100 }, 'stage')],
      },
    });
    expect(result.observations.map(({ scope, code }) => [scope, code])).toEqual([
      ['prod', 'new-deficit'],
      ['stage', 'within-capacity'],
    ]);
  });

  it('returns stable per-family contributions regardless of input order', () => {
    const left = compare([family('b', 1), family('a', 1)], [family('b', 6), family('a', 6)]);
    const right = compare([family('a', 1), family('b', 1)], [family('a', 6), family('b', 6)]);
    expect(left).toEqual(right);
    expect(left.observations[0]?.contributions.map(({ family: id }) => id)).toEqual(['a', 'b']);
  });

  it('makes unknown sizes, unresolved budgets, incomplete or overlapping sets inconclusive', () => {
    expect(
      compare([family('a', 1)], [family('a', 2, { state: 'unknown' })]).observations[0]?.code,
    ).toBe('inconclusive');
    expect(
      compare([family('a', 1)], [family('a', 2)], { state: 'unknown' }).observations[0]?.code,
    ).toBe('inconclusive');
    const incomplete = compareCacheWorkingSetFit({
      base: snapshot([family('a', 1)]),
      head: snapshot([family('a', 2)], false),
      budgets: { base: [budget()], head: [budget()] },
    });
    expect(incomplete.observations[0]?.code).toBe('inconclusive');
    const overlapping = compareCacheWorkingSetFit({
      base: snapshot([family('a', 1)], true, false),
      head: snapshot([family('a', 2)]),
      budgets: { base: [budget()], head: [budget()] },
    });
    expect(overlapping.observations[0]?.code).toBe('inconclusive');
  });

  it('treats families missing from either snapshot and missing budgets as inconclusive', () => {
    expect(compare([family('a', 1)], [family('a', 2), family('b', 1)]).observations[0]?.code).toBe(
      'inconclusive',
    );
    const result = compareCacheWorkingSetFit({
      base: snapshot([family('a', 1)]),
      head: snapshot([family('a', 2)]),
      budgets: { base: [budget()], head: [] },
    });
    expect(result.observations[0]?.code).toBe('inconclusive');
  });

  it('rejects malformed and unsafe numeric values', () => {
    expect(() =>
      compareCacheWorkingSetFit({
        base: snapshot([family('a', -1)]),
        head: snapshot([family('a', 1)]),
        budgets: { base: [budget()], head: [budget()] },
      }),
    ).toThrow();
    expect(() =>
      compareCacheWorkingSetFit({
        base: snapshot([family('a', 1, { state: 'known', bytes: Number.MAX_SAFE_INTEGER + 1 })]),
        head: snapshot([family('a', 1)]),
        budgets: { base: [budget()], head: [budget()] },
      }),
    ).toThrow();
  });
});
