import { describe, expect, it } from 'vitest';
import { compareImportCycleEdgeAdditions } from '../src/import-cycle-edge-additions.js';

const graph = (entries: Record<string, string[]>) =>
  Object.entries(entries).map(([module, imports]) => ({ module, imports }));
const compare = (base: Record<string, string[]>, head: Record<string, string[]>) =>
  compareImportCycleEdgeAdditions({ base: graph(base), head: graph(head) });

describe('offline import cycle edge additions', () => {
  it('finds a chord that adds an edge to an unchanged existing component', () => {
    expect(
      compare({ a: ['b'], b: ['c'], c: ['a'] }, { a: ['b', 'c'], b: ['c'], c: ['a'] }),
    ).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      status: 'complete',
      additions: [{ from: 'a', to: 'c', witness: ['a', 'c', 'a'] }],
    });
  });

  it('omits one-way edges between components and reports a newly cyclic edge', () => {
    expect(compare({ a: [], b: [] }, { a: ['b'], b: [] }).additions).toEqual([]);
    expect(compare({ a: [], b: [] }, { a: ['b'], b: ['a'] }).additions).toEqual([
      { from: 'a', to: 'b', witness: ['a', 'b', 'a'] },
      { from: 'b', to: 'a', witness: ['b', 'a', 'b'] },
    ]);
  });

  it('accepts head-only modules under the complete graph contract', () => {
    expect(compare({}, { a: ['b'], b: ['a'] }).additions).toEqual([
      { from: 'a', to: 'b', witness: ['a', 'b', 'a'] },
      { from: 'b', to: 'a', witness: ['b', 'a', 'b'] },
    ]);
  });

  it('handles self imports and collapses duplicate edges', () => {
    expect(compare({ a: [] }, { a: ['a', 'a'] }).additions).toEqual([
      { from: 'a', to: 'a', witness: ['a', 'a'] },
    ]);
  });

  it('uses the lexicographically first shortest return path', () => {
    expect(
      compare({ a: [], b: [], c: [], d: [] }, { a: ['d'], b: ['a'], c: ['a'], d: ['c', 'b'] })
        .additions,
    ).toEqual([
      { from: 'a', to: 'd', witness: ['a', 'd', 'b', 'a'] },
      { from: 'b', to: 'a', witness: ['b', 'a', 'd', 'b'] },
      { from: 'c', to: 'a', witness: ['c', 'a', 'd', 'c'] },
      { from: 'd', to: 'b', witness: ['d', 'b', 'a', 'd'] },
      { from: 'd', to: 'c', witness: ['d', 'c', 'a', 'd'] },
    ]);
  });

  it('rejects missing nodes using the complete normalized graph contract', () => {
    expect(() =>
      compareImportCycleEdgeAdditions({ base: [], head: graph({ a: ['missing'] }) }),
    ).toThrow('invalid normalized input');
  });

  it('distinguishes a work budget exhaustion from a complete empty result', () => {
    const names = Array.from({ length: 1000 }, (_, i) => `m${String(i).padStart(4, '0')}`);
    const head = names.map((module, i) => ({
      module,
      imports: names.slice(i + 1, i + 11),
    }));
    expect(
      compareImportCycleEdgeAdditions({
        base: graph(Object.fromEntries(names.map((n) => [n, []]))),
        head,
      }),
    ).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      status: 'budget_exceeded',
      additions: [],
    });
  });
});
