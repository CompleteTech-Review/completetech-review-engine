import { describe, expect, it } from 'vitest';
import { compareImportCycleMergers } from '../src/import-cycle-mergers.js';

const graph = (entries: Record<string, string[]>) =>
  Object.entries(entries).map(([module, imports]) => ({ module, imports }));
const compare = (base: Record<string, string[]>, head: Record<string, string[]>) =>
  compareImportCycleMergers({ base: graph(base), head: graph(head) });

describe('offline import cycle mergers', () => {
  it('does not call a one-way link between existing cycles a merger', () => {
    expect(
      compare(
        { a: ['b'], b: ['a', 'c'], c: ['d'], d: ['c'] },
        { a: ['b'], b: ['a', 'c'], c: ['d'], d: ['c'] },
      ),
    ).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      mergers: [],
      growth: [],
    });
  });

  it('reports a merger when a return edge passes through a new module', () => {
    expect(
      compare(
        { a: ['b'], b: ['a', 'c'], c: ['d'], d: ['c'] },
        { a: ['b'], b: ['a', 'c'], c: ['d'], d: ['c', 'bridge'], bridge: ['a'] },
      ).mergers,
    ).toEqual([
      {
        modules: ['a', 'b', 'bridge', 'c', 'd'],
        formerGroups: [
          ['a', 'b'],
          ['c', 'd'],
        ],
        linkingPath: ['a', 'b', 'c', 'd', 'bridge', 'a'],
      },
    ]);
  });

  it('links three former groups in a deterministic path', () => {
    expect(
      compare(
        { a: ['b'], b: ['a', 'c'], c: ['d'], d: ['c', 'e'], e: ['f'], f: ['e'] },
        {
          a: ['b'],
          b: ['a', 'c'],
          c: ['d'],
          d: ['c', 'e'],
          e: ['f'],
          f: ['e', 'a'],
        },
      ).mergers,
    ).toEqual([
      {
        modules: ['a', 'b', 'c', 'd', 'e', 'f'],
        formerGroups: [
          ['a', 'b'],
          ['c', 'd'],
          ['e', 'f'],
        ],
        linkingPath: ['a', 'b', 'c', 'd', 'e', 'f', 'a'],
      },
    ]);
  });

  it('separates growth of one old group by previously acyclic modules', () => {
    expect(
      compare({ a: ['b'], b: ['a'], leaf: [] }, { a: ['b'], b: ['a', 'leaf'], leaf: ['a'] }),
    ).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      mergers: [],
      growth: [{ modules: ['a', 'b', 'leaf'], formerGroup: ['a', 'b'], addedModules: ['leaf'] }],
    });
  });

  it('treats a base self loop as a former cyclic group when it is merged', () => {
    expect(
      compare({ a: ['a'], b: ['c'], c: ['b'] }, { a: ['a', 'b'], b: ['c'], c: ['a', 'b'] }).mergers,
    ).toEqual([
      {
        modules: ['a', 'b', 'c'],
        formerGroups: [['a'], ['b', 'c']],
        linkingPath: ['a', 'b', 'c', 'a'],
      },
    ]);
  });

  it('is stable under shuffled imports and records, and preserves self loops and unresolved validation', () => {
    const base = graph({ a: ['a'], b: [], c: ['d'], d: ['c'] });
    const head = graph({ a: ['a'], b: [], c: ['d'], d: ['c'] });
    const expected = compareImportCycleMergers({ base, head });
    expect(
      compareImportCycleMergers({
        base: [...base].reverse().map((row) => ({ ...row, imports: [...row.imports].reverse() })),
        head: [...head].reverse().map((row) => ({ ...row, imports: [...row.imports].reverse() })),
      }),
    ).toEqual(expected);
    expect(expected).toMatchObject({
      mergers: [],
      growth: [],
      evidenceCeiling: 'static_tool',
    });
    expect(() => compareImportCycleMergers({ base: [], head: graph({ a: ['missing'] }) })).toThrow(
      'invalid normalized input',
    );
  });
});
