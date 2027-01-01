import { describe, expect, it } from 'vitest';
import { compareImportCycleSplits } from '../src/import-cycle-splits.js';

const graph = (entries: Record<string, string[]>) =>
  Object.entries(entries).map(([module, imports]) => ({ module, imports }));
const compare = (base: Record<string, string[]>, head: Record<string, string[]>) =>
  compareImportCycleSplits({ base: graph(base), head: graph(head) });

describe('offline import cycle splits', () => {
  it('reports residual groups after a bridge is removed from a four module cycle', () => {
    expect(
      compare(
        { a: ['b'], b: ['c'], c: ['d'], d: ['a'] },
        { a: ['b'], b: ['a'], c: ['d'], d: ['c'] },
      ),
    ).toEqual({
      validatorVersion: '1.0.0',
      adapterVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      status: 'complete',
      splits: [
        {
          status: 'split',
          originalModules: ['a', 'b', 'c', 'd'],
          survivingGroups: [
            { modules: ['a', 'b'], witness: ['a', 'b', 'a'] },
            { modules: ['c', 'd'], witness: ['c', 'd', 'c'] },
          ],
          deletedModules: [],
          repairedModules: [],
        },
      ],
    });
  });

  it('keeps self loops as residual cyclic groups under compareImportCycles rules', () => {
    expect(
      compare({ a: ['b'], b: ['c'], c: ['a'] }, { a: ['a'], b: ['b'], c: [] }).splits[0]
        ?.survivingGroups,
    ).toEqual([
      { modules: ['a'], witness: ['a', 'a'] },
      { modules: ['b'], witness: ['b', 'b'] },
    ]);
  });

  it('marks an outsider merger and reports a deleted old member', () => {
    expect(
      compare(
        { a: ['b'], b: ['c'], c: ['d'], d: ['e'], e: ['a'], x: [] },
        { a: ['b'], b: ['a'], c: ['e'], e: ['x'], x: ['c'] },
      ).splits[0],
    ).toEqual({
      status: 'split_with_outsider_merger',
      originalModules: ['a', 'b', 'c', 'd', 'e'],
      survivingGroups: [
        { modules: ['a', 'b'], witness: ['a', 'b', 'a'] },
        { modules: ['c', 'e', 'x'], witness: ['e', 'x', 'c', 'e'] },
      ],
      deletedModules: ['d'],
      repairedModules: [],
    });
  });

  it('is stable under reordered modules and edges', () => {
    const base = { a: ['b'], b: ['c'], c: ['d'], d: ['a'] };
    const head = { a: ['b'], b: ['a'], c: ['d'], d: ['c'] };
    expect(compare(base, head)).toEqual(
      compare(
        Object.fromEntries(
          Object.entries(base)
            .reverse()
            .map(([name, edges]) => [name, [...edges].reverse()]),
        ),
        Object.fromEntries(
          Object.entries(head)
            .reverse()
            .map(([name, edges]) => [name, [...edges].reverse()]),
        ),
      ),
    );
  });

  it('omits an old cycle when only one subgroup survives or the cycle is fully repaired', () => {
    const base = { a: ['b'], b: ['c'], c: ['d'], d: ['a'] };
    expect(compare(base, { a: ['b'], b: ['a'], c: [], d: [] }).splits).toEqual([]);
    expect(compare(base, { a: [], b: [], c: [], d: [] }).splits).toEqual([]);
  });

  it('returns no partial split output when repeated merged groups exceed the output budget', () => {
    const count = 300;
    const base = Array.from({ length: count }, (_, i) => {
      const a = `a${String(i).padStart(4, '0')}`;
      const b = `b${String(i).padStart(4, '0')}`;
      return [
        { module: a, imports: [b] },
        { module: b, imports: [a] },
      ];
    }).flat();
    const head = Array.from({ length: count }, (_, i) => {
      const current = String(i).padStart(4, '0');
      const next = String((i + 1) % count).padStart(4, '0');
      return [
        { module: `a${current}`, imports: [`a${next}`] },
        { module: `b${current}`, imports: [`b${next}`] },
      ];
    }).flat();

    expect(compareImportCycleSplits({ base, head })).toMatchObject({
      status: 'budget_exceeded',
      splits: [],
    });
  });
});
