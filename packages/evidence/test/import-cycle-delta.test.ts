import { describe, expect, it } from 'vitest';
import { compareImportCycles } from '../src/import-cycle-delta.js';

const graph = (entries: Record<string, string[]>) =>
  Object.entries(entries).map(([module, imports]) => ({ module, imports }));
const compare = (base: Record<string, string[]>, head: Record<string, string[]>) =>
  compareImportCycles({ base: graph(base), head: graph(head) });

describe('offline import cycle delta', () => {
  it('finds a newly closed cycle and a real deterministic witness', () => {
    const result = compare({ a: ['b'], b: [] }, { a: ['b'], b: ['a'] });
    expect(result.cycles).toEqual([
      { status: 'new', modules: ['a', 'b'], witness: ['a', 'b', 'a'] },
    ]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });
  it('distinguishes existing cycles, self imports, removed edges and disconnected modules', () => {
    expect(
      compare(
        { a: ['b'], b: ['a'], c: ['c'], d: ['e'], e: ['d'], z: [] },
        { a: ['b'], b: ['a'], c: ['c'], d: [], e: ['d'], z: ['z'] },
      ).cycles,
    ).toEqual([
      { status: 'existing', modules: ['a', 'b'], witness: ['a', 'b', 'a'] },
      { status: 'existing', modules: ['c'], witness: ['c', 'c'] },
      { status: 'new', modules: ['z'], witness: ['z', 'z'] },
    ]);
  });
  it('recognizes merged and expanded components as new, and splits as existing', () => {
    const base = { a: ['b'], b: ['a'], c: ['c'] };
    expect(compare(base, { a: ['b'], b: ['a', 'c'], c: ['c', 'a'] }).cycles).toEqual([
      { status: 'new', modules: ['a', 'b', 'c'], witness: ['b', 'c', 'a', 'b'] },
    ]);
    expect(
      compare({ a: ['b'], b: ['a', 'c'], c: ['b'] }, base).cycles.map((c) => c.status),
    ).toEqual(['existing', 'new']);
  });
  it('is stable under reordered records and edges, and does not mutate inputs', () => {
    const input = {
      base: graph({ a: ['b', 'c'], b: [], c: [] }),
      head: graph({ a: ['b', 'c'], b: ['a'], c: ['a'] }),
    };
    const before = structuredClone(input);
    const expected = compareImportCycles(input);
    const reordered = {
      base: [...input.base].reverse().map((x) => ({ ...x, imports: [...x.imports].reverse() })),
      head: [...input.head].reverse().map((x) => ({ ...x, imports: [...x.imports].reverse() })),
    };
    expect(compareImportCycles(reordered)).toEqual(expected);
    expect(input).toEqual(before);
  });
  it('rejects missing modules, duplicates, unsafe names, sparse and oversized input without echoing it', () => {
    for (const head of [
      graph({ a: ['missing'] }),
      [
        { module: 'a', imports: [] },
        { module: 'a', imports: [] },
      ],
      graph({ '../private': [] }),
      new Array(1),
      [{ module: 'a', imports: new Array(1) }],
      Array.from({ length: 1001 }, (_, i) => ({ module: `m${i}`, imports: [] })),
    ]) {
      expect(() => compareImportCycles({ base: [], head } as never)).toThrow(
        'invalid normalized input',
      );
    }
    expect(() =>
      compareImportCycles({ base: [], head: graph({ a: Array(10001).fill('a') }) }),
    ).toThrow('invalid normalized input');
  });
  it('does not treat ordinary imports as prohibited and does not copy extra report data', () => {
    const result = compareImportCycles({
      base: [],
      head: [
        { module: 'a', imports: ['b'], message: 'private message' },
        { module: 'b', imports: [] },
      ],
    } as never);
    expect(result.cycles).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('private message');
  });
});
