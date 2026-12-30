import { describe, expect, it } from 'vitest';
import {
  IMPORT_ENTRYPOINT_REACHABILITY_VERSION,
  compareImportEntrypointReachability,
} from '../src/import-entrypoint-reachability.js';

const graph = (entries: Record<string, string[]>) =>
  Object.entries(entries).map(([module, imports]) => ({ module, imports }));

const compare = (
  base: Record<string, string[]>,
  head: Record<string, string[]>,
  entrypoints: string[],
) =>
  compareImportEntrypointReachability({
    base: graph(base),
    head: graph(head),
    entrypoints,
  });

describe('offline import entrypoint reachability delta', () => {
  it('reports retained modules that lose their last path with a previous witness and first removed edge', () => {
    const result = compare(
      { entry: ['a'], a: ['b'], b: ['c'], c: [] },
      { entry: ['a'], a: [], b: ['c'], c: [] },
      ['entry'],
    );
    expect(result).toEqual({
      validatorVersion: IMPORT_ENTRYPOINT_REACHABILITY_VERSION,
      evidenceCeiling: 'static_tool',
      unreachableModules: [
        {
          module: 'b',
          previousWitness: ['entry', 'a', 'b'],
          firstRemovedEdge: { source: 'a', target: 'b' },
        },
        {
          module: 'c',
          previousWitness: ['entry', 'a', 'b', 'c'],
          firstRemovedEdge: { source: 'a', target: 'b' },
        },
      ],
    });
  });

  it('keeps modules reachable through alternate paths and multiple entries', () => {
    const result = compare(
      {
        entryA: ['left', 'right'],
        entryB: ['shared'],
        left: ['target'],
        right: ['target'],
        shared: ['onlyB'],
        target: [],
        onlyB: [],
      },
      {
        entryA: ['right'],
        entryB: ['shared'],
        left: ['target'],
        right: ['target'],
        shared: ['onlyB'],
        target: [],
        onlyB: [],
      },
      ['entryA', 'entryB'],
    );
    expect(result.unreachableModules).toEqual([
      {
        module: 'left',
        previousWitness: ['entryA', 'left'],
        firstRemovedEdge: { source: 'entryA', target: 'left' },
      },
    ]);
  });

  it('reports a module that loses reachability when an alternate entry stops importing it', () => {
    const result = compare(
      { entryA: ['x'], entryB: ['x'], x: [] },
      { entryA: [], entryB: [], x: [] },
      ['entryB', 'entryA'],
    );
    expect(result.unreachableModules).toEqual([
      {
        module: 'x',
        previousWitness: ['entryA', 'x'],
        firstRemovedEdge: { source: 'entryA', target: 'x' },
      },
    ]);
  });

  it('traverses across cycles and self cycles without looping or missing newly unreachable cycles', () => {
    const result = compare(
      {
        entry: ['self', 'a'],
        self: ['self'],
        a: ['b'],
        b: ['a', 'c'],
        c: [],
      },
      {
        entry: [],
        self: ['self'],
        a: ['b'],
        b: ['a', 'c'],
        c: [],
      },
      ['entry'],
    );
    expect(result.unreachableModules).toEqual([
      {
        module: 'a',
        previousWitness: ['entry', 'a'],
        firstRemovedEdge: { source: 'entry', target: 'a' },
      },
      {
        module: 'b',
        previousWitness: ['entry', 'a', 'b'],
        firstRemovedEdge: { source: 'entry', target: 'a' },
      },
      {
        module: 'c',
        previousWitness: ['entry', 'a', 'b', 'c'],
        firstRemovedEdge: { source: 'entry', target: 'a' },
      },
      {
        module: 'self',
        previousWitness: ['entry', 'self'],
        firstRemovedEdge: { source: 'entry', target: 'self' },
      },
    ]);
  });

  it('ignores disconnected modules, removed modules, and newly added modules', () => {
    const result = compare(
      {
        entry: ['kept', 'removed'],
        kept: [],
        removed: [],
        alreadyDisconnected: ['otherDisconnected'],
        otherDisconnected: [],
      },
      {
        entry: ['kept'],
        kept: [],
        alreadyDisconnected: ['otherDisconnected'],
        otherDisconnected: [],
        addedUnreachable: [],
      },
      ['entry'],
    );
    expect(result.unreachableModules).toEqual([]);
    expect(JSON.stringify(result).toLowerCase()).not.toContain('dead');
  });

  it('reports the edge into a deleted intermediate module as the first removed edge', () => {
    const result = compare({ entry: ['mid'], mid: ['leaf'], leaf: [] }, { entry: [], leaf: [] }, [
      'entry',
    ]);
    expect(result.unreachableModules).toEqual([
      {
        module: 'leaf',
        previousWitness: ['entry', 'mid', 'leaf'],
        firstRemovedEdge: { source: 'entry', target: 'mid' },
      },
    ]);
  });

  it('is deterministic under reordered records, edges, and entrypoints and does not mutate inputs', () => {
    const input = {
      base: graph({
        entryB: ['target'],
        entryA: ['target'],
        target: ['deep'],
        deep: [],
      }),
      head: graph({
        entryB: [],
        entryA: [],
        target: ['deep'],
        deep: [],
      }),
      entrypoints: ['entryB', 'entryA', 'entryA'],
    };
    const before = structuredClone(input);
    const expected = compareImportEntrypointReachability(input);
    const reordered = {
      base: [...input.base].reverse().map((m) => ({ ...m, imports: [...m.imports].reverse() })),
      head: [...input.head].reverse().map((m) => ({ ...m, imports: [...m.imports].reverse() })),
      entrypoints: [...input.entrypoints].reverse(),
    };
    expect(compareImportEntrypointReachability(reordered)).toEqual(expected);
    expect(input).toEqual(before);
  });

  it('does not copy extra fields from input records', () => {
    const result = compareImportEntrypointReachability({
      base: [
        { module: 'entry', imports: ['a'], message: 'private message' },
        { module: 'a', imports: [] },
      ],
      head: [
        { module: 'entry', imports: [] },
        { module: 'a', imports: [] },
      ],
      entrypoints: ['entry'],
    } as never);
    expect(result.unreachableModules).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('private message');
  });

  it('rejects missing entry evidence, unresolved imports, duplicates, unsafe names, sparse arrays, and resource limits without echoing input', () => {
    // Missing or invalid entrypoints
    for (const entrypoints of [
      undefined,
      [],
      ['missing-entry'],
      ['only-in-base'],
      ['only-in-head'],
      ['../private'],
      new Array(1),
    ]) {
      expect(() =>
        compareImportEntrypointReachability({
          base: graph({ entry: [], 'only-in-base': [] }),
          head: graph({ entry: [], 'only-in-head': [] }),
          entrypoints: entrypoints as never,
        }),
      ).toThrow('invalid normalized input');
    }

    // Unresolved imports, duplicates, unsafe names, sparse arrays, module limit
    for (const head of [
      graph({ entry: ['unresolved'] }),
      [
        { module: 'entry', imports: [] },
        { module: 'entry', imports: [] },
      ],
      graph({ entry: [], '../private': [] }),
      new Array(1),
      [{ module: 'entry', imports: new Array(1) }],
      Array.from({ length: 1001 }, (_, i) => ({ module: `m${i}`, imports: [] })),
    ]) {
      expect(() =>
        compareImportEntrypointReachability({
          base: graph({ entry: [] }),
          head: head as never,
          entrypoints: ['entry'],
        }),
      ).toThrow('invalid normalized input');
    }

    // Edge limit (including duplicates)
    expect(() =>
      compareImportEntrypointReachability({
        base: graph({ entry: [] }),
        head: graph({ entry: Array(10001).fill('entry') }),
        entrypoints: ['entry'],
      }),
    ).toThrow('invalid normalized input');

    // Entrypoint count limit
    const maxModules = Array.from({ length: 1000 }, (_, i) => ({ module: `m${i}`, imports: [] }));
    expect(() =>
      compareImportEntrypointReachability({
        base: maxModules,
        head: maxModules,
        entrypoints: Array.from({ length: 1001 }, (_, i) => `m${i % 1000}`),
      }),
    ).toThrow('invalid normalized input');
  });
});
