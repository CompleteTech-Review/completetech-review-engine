import { describe, expect, it } from 'vitest';
import {
  IMPORT_BOUNDARY_EDGE_CUTS_VERSION,
  findImportBoundaryEdgeCuts,
  type ImportModule,
} from '../src/import-boundary-edge-cuts.js';

const graph = (entries: Record<string, string[]>): ImportModule[] =>
  Object.entries(entries).map(([module, imports]) => ({ module, imports }));

describe('offline import boundary edge cuts', () => {
  it('identifies the single added common bridge in a diamond with static_tool ceiling', () => {
    const result = findImportBoundaryEdgeCuts({
      base: graph({
        'src/entry.ts': [],
        'src/left.ts': [],
        'src/right.ts': [],
        'src/bridge.ts': [],
        'src/forbidden.ts': [],
      }),
      head: graph({
        'src/entry.ts': ['src/right.ts', 'src/left.ts'],
        'src/left.ts': ['src/bridge.ts'],
        'src/right.ts': ['src/bridge.ts'],
        'src/bridge.ts': ['src/forbidden.ts'],
        'src/forbidden.ts': [],
      }),
      entryModules: ['src/entry.ts'],
      forbiddenModules: ['src/forbidden.ts'],
    });

    expect(result).toEqual({
      validatorVersion: IMPORT_BOUNDARY_EDGE_CUTS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'complete',
      pairs: [
        {
          entry: 'src/entry.ts',
          forbidden: 'src/forbidden.ts',
          witness: ['src/entry.ts', 'src/left.ts', 'src/bridge.ts', 'src/forbidden.ts'],
          singleEdgeCuts: [{ from: 'src/bridge.ts', to: 'src/forbidden.ts' }],
        },
      ],
    });
  });

  it('reports no single-edge cut when two independent new routes reach the forbidden module', () => {
    const result = findImportBoundaryEdgeCuts({
      base: graph({
        'src/entry.ts': [],
        'src/route-a.ts': [],
        'src/route-b.ts': [],
        'src/forbidden.ts': [],
      }),
      head: graph({
        'src/entry.ts': ['src/route-b.ts', 'src/route-a.ts'],
        'src/route-a.ts': ['src/forbidden.ts'],
        'src/route-b.ts': ['src/forbidden.ts'],
        'src/forbidden.ts': [],
      }),
      entryModules: ['src/entry.ts'],
      forbiddenModules: ['src/forbidden.ts'],
    });

    expect(result).toEqual({
      validatorVersion: IMPORT_BOUNDARY_EDGE_CUTS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'complete',
      pairs: [
        {
          entry: 'src/entry.ts',
          forbidden: 'src/forbidden.ts',
          witness: ['src/entry.ts', 'src/route-a.ts', 'src/forbidden.ts'],
          singleEdgeCuts: [],
        },
      ],
    });
  });

  it('handles cycles without looping and finds cuts on the shortest path', () => {
    const result = findImportBoundaryEdgeCuts({
      base: graph({
        entry: ['a'],
        a: ['b'],
        b: ['a'],
        c: [],
        forbidden: [],
      }),
      head: graph({
        entry: ['a'],
        a: ['b'],
        b: ['a', 'c'],
        c: ['a', 'forbidden'],
        forbidden: ['b'],
      }),
      entryModules: ['entry'],
      forbiddenModules: ['forbidden'],
    });

    expect(result).toEqual({
      validatorVersion: IMPORT_BOUNDARY_EDGE_CUTS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'complete',
      pairs: [
        {
          entry: 'entry',
          forbidden: 'forbidden',
          witness: ['entry', 'a', 'b', 'c', 'forbidden'],
          singleEdgeCuts: [
            { from: 'b', to: 'c' },
            { from: 'c', to: 'forbidden' },
          ],
        },
      ],
    });
  });

  it('excludes existing exposure even when a shorter new path is added', () => {
    const result = findImportBoundaryEdgeCuts({
      base: graph({
        entry: ['mid'],
        mid: ['forbidden'],
        forbidden: [],
      }),
      head: graph({
        entry: ['mid', 'forbidden'],
        mid: ['forbidden'],
        forbidden: [],
      }),
      entryModules: ['entry'],
      forbiddenModules: ['forbidden'],
    });

    expect(result).toEqual({
      validatorVersion: IMPORT_BOUNDARY_EDGE_CUTS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'complete',
      pairs: [],
    });
  });

  it('ignores unrelated edits and pre-existing edges when selecting added single-edge cuts', () => {
    const result = findImportBoundaryEdgeCuts({
      base: graph({
        entry: ['a'],
        a: [],
        b: ['forbidden'],
        forbidden: [],
        unrelated1: [],
        unrelated2: [],
      }),
      head: graph({
        entry: ['a'],
        a: ['b'],
        b: ['forbidden'],
        forbidden: [],
        unrelated1: ['unrelated2'],
        unrelated2: ['unrelated1'],
      }),
      entryModules: ['entry'],
      forbiddenModules: ['forbidden'],
    });

    expect(result).toEqual({
      validatorVersion: IMPORT_BOUNDARY_EDGE_CUTS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'complete',
      pairs: [
        {
          entry: 'entry',
          forbidden: 'forbidden',
          witness: ['entry', 'a', 'b', 'forbidden'],
          singleEdgeCuts: [{ from: 'a', to: 'b' }],
        },
      ],
    });
  });

  it('returns empty pairs when a module is in both entryModules and forbiddenModules', () => {
    const result = findImportBoundaryEdgeCuts({
      base: graph({ shared: [] }),
      head: graph({ shared: [] }),
      entryModules: ['shared'],
      forbiddenModules: ['shared'],
    });

    expect(result.status).toBe('complete');
    expect(result.pairs).toEqual([]);
  });

  it('produces deterministic output independent of input ordering and duplicates without mutating inputs', () => {
    const input = {
      base: graph({
        e2: [],
        e1: [],
        m: [],
        f2: [],
        f1: [],
      }),
      head: graph({
        e2: ['m', 'm'],
        e1: ['m'],
        m: ['f2', 'f1', 'f1'],
        f2: [],
        f1: [],
      }),
      entryModules: ['e2', 'e1', 'e2'],
      forbiddenModules: ['f2', 'f1', 'f1'],
    };
    const before = structuredClone(input);
    const expected = findImportBoundaryEdgeCuts(input);
    const reordered = {
      base: [...input.base].reverse(),
      head: [...input.head].reverse().map((record) => ({
        ...record,
        imports: [...record.imports].reverse(),
      })),
      entryModules: [...input.entryModules].reverse(),
      forbiddenModules: [...input.forbiddenModules].reverse(),
    };

    expect(expected.pairs).toEqual([
      {
        entry: 'e1',
        forbidden: 'f1',
        witness: ['e1', 'm', 'f1'],
        singleEdgeCuts: [
          { from: 'e1', to: 'm' },
          { from: 'm', to: 'f1' },
        ],
      },
      {
        entry: 'e1',
        forbidden: 'f2',
        witness: ['e1', 'm', 'f2'],
        singleEdgeCuts: [
          { from: 'e1', to: 'm' },
          { from: 'm', to: 'f2' },
        ],
      },
      {
        entry: 'e2',
        forbidden: 'f1',
        witness: ['e2', 'm', 'f1'],
        singleEdgeCuts: [
          { from: 'e2', to: 'm' },
          { from: 'm', to: 'f1' },
        ],
      },
      {
        entry: 'e2',
        forbidden: 'f2',
        witness: ['e2', 'm', 'f2'],
        singleEdgeCuts: [
          { from: 'e2', to: 'm' },
          { from: 'm', to: 'f2' },
        ],
      },
    ]);
    expect(findImportBoundaryEdgeCuts(reordered)).toEqual(expected);
    expect(input).toEqual(before);
  });

  it('distinguishes work-budget exhaustion as inconclusive rather than returning empty complete pairs', () => {
    const names = Array.from({ length: 1000 }, (_, i) => `m${String(i).padStart(4, '0')}`);
    const base = names.map((module) => ({ module, imports: [] as string[] }));
    const head = names.map((module, i) => ({
      module,
      imports: names.slice(i + 1, i + 11),
    }));

    const result = findImportBoundaryEdgeCuts({
      base,
      head,
      entryModules: names.slice(0, 20),
      forbiddenModules: [names[999]!],
    });

    expect(result).toEqual({
      validatorVersion: IMPORT_BOUNDARY_EDGE_CUTS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'inconclusive',
      pairs: [],
    });
  });

  it('rejects malformed, incomplete, unsafe, sparse, empty-set, and oversized inputs with a fixed diagnostic', () => {
    const valid = graph({ a: [], b: [] });
    const badInputs: unknown[] = [
      null,
      [],
      { base: 'bad', head: valid, entryModules: ['a'], forbiddenModules: ['b'] },
      {
        base: valid,
        head: graph({ a: ['missing'] }),
        entryModules: ['a'],
        forbiddenModules: ['b'],
      },
      {
        base: graph({ a: ['missing'] }),
        head: valid,
        entryModules: ['a'],
        forbiddenModules: ['b'],
      },
      {
        base: [
          { module: 'a', imports: [] },
          { module: 'a', imports: [] },
        ],
        head: valid,
        entryModules: ['a'],
        forbiddenModules: ['b'],
      },
      {
        base: graph({ '../secret': [] }),
        head: graph({ '../secret': [] }),
        entryModules: ['../secret'],
        forbiddenModules: ['../secret'],
      },
      {
        base: graph({ 'a//b': [] }),
        head: graph({ 'a//b': [] }),
        entryModules: ['a//b'],
        forbiddenModules: ['a//b'],
      },
      {
        base: graph({ 'a/./b': [] }),
        head: graph({ 'a/./b': [] }),
        entryModules: ['a/./b'],
        forbiddenModules: ['a/./b'],
      },
      { base: valid, head: valid, entryModules: [], forbiddenModules: ['b'] },
      { base: valid, head: valid, entryModules: ['a'], forbiddenModules: [] },
      { base: valid, head: valid, entryModules: ['missing'], forbiddenModules: ['b'] },
      { base: valid, head: valid, entryModules: ['a'], forbiddenModules: ['missing'] },
      {
        base: graph({ a: [] }),
        head: graph({ a: [], b: [] }),
        entryModules: ['a'],
        forbiddenModules: ['b'],
      },
      { base: new Array(1), head: valid, entryModules: ['a'], forbiddenModules: ['b'] },
      {
        base: [{ module: 'a', imports: new Array(1) }],
        head: graph({ a: [] }),
        entryModules: ['a'],
        forbiddenModules: ['a'],
      },
      {
        base: valid,
        head: valid,
        entryModules: new Array(1),
        forbiddenModules: ['b'],
      },
      {
        base: Array.from({ length: 1001 }, (_, i) => ({ module: `m${i}`, imports: [] })),
        head: valid,
        entryModules: ['a'],
        forbiddenModules: ['b'],
      },
      {
        base: graph({ a: Array(10001).fill('a') }),
        head: graph({ a: [] }),
        entryModules: ['a'],
        forbiddenModules: ['a'],
      },
    ];

    for (const bad of badInputs) {
      expect(() => findImportBoundaryEdgeCuts(bad as never)).toThrow('invalid normalized input');
    }
  });
});
