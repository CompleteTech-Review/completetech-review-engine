import { describe, expect, it } from 'vitest';
import {
  IMPORT_ENTRYPOINT_DISTANCE_VERSION,
  compareImportEntrypointDistance,
} from '../src/import-entrypoint-distance.js';

const snapshot = (records: Record<string, string[]>, complete = true) => ({
  complete,
  modules: Object.entries(records).map(([module, imports]) => ({ module, imports })),
});

const compare = (
  base: Record<string, string[]>,
  head: Record<string, string[]>,
  entrypoints = ['entry'],
) =>
  compareImportEntrypointDistance({
    base: snapshot(base),
    head: snapshot(head),
    entrypoints,
  });

describe('import entrypoint distance transitions', () => {
  it('reports a retained target that becomes direct with a deterministic shortest prior path', () => {
    const result = compare(
      { entry: ['z', 'a'], a: ['target'], z: ['middle'], middle: ['target'], target: [] },
      { entry: ['target', 'a'], a: ['target'], z: ['middle'], middle: ['target'], target: [] },
    );
    expect(result).toEqual({
      validatorVersion: IMPORT_ENTRYPOINT_DISTANCE_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'complete',
      diagnostics: [],
      directTransitions: [
        {
          entrypoint: 'entry',
          target: 'target',
          previousWitness: ['entry', 'a', 'target'],
          newEdge: { source: 'entry', target: 'target' },
        },
      ],
    });
  });

  it('omits new targets, self references, and unchanged direct edges', () => {
    const result = compare(
      { entry: ['direct', 'a'], direct: [], a: ['deep'], deep: [] },
      {
        entry: ['direct', 'a', 'new', 'entry'],
        direct: [],
        a: ['deep'],
        deep: [],
        new: [],
      },
    );
    expect(result.directTransitions).toEqual([]);
  });

  it('checks each root independently and handles cycles', () => {
    const result = compare(
      { rootA: ['x'], rootB: ['a'], a: ['b'], b: ['a', 'x'], x: [] },
      { rootA: ['x'], rootB: ['a', 'x'], a: ['b'], b: ['a', 'x'], x: [] },
      ['rootB', 'rootA'],
    );
    expect(result.directTransitions).toEqual([
      {
        entrypoint: 'rootB',
        target: 'x',
        previousWitness: ['rootB', 'a', 'b', 'x'],
        newEdge: { source: 'rootB', target: 'x' },
      },
    ]);
  });

  it('is deterministic under reordered records, edges, and roots', () => {
    const input = {
      base: snapshot({ rootB: ['z', 'a'], rootA: ['a'], a: ['target'], z: ['target'], target: [] }),
      head: snapshot({
        rootB: ['target', 'z', 'a'],
        rootA: ['target', 'a'],
        a: ['target'],
        z: ['target'],
        target: [],
      }),
      entrypoints: ['rootB', 'rootA'],
    };
    const reordered = {
      base: {
        ...input.base,
        modules: [...input.base.modules]
          .reverse()
          .map((m) => ({ ...m, imports: [...m.imports].reverse() })),
      },
      head: {
        ...input.head,
        modules: [...input.head.modules]
          .reverse()
          .map((m) => ({ ...m, imports: [...m.imports].reverse() })),
      },
      entrypoints: [...input.entrypoints].reverse(),
    };
    expect(compareImportEntrypointDistance(reordered)).toEqual(
      compareImportEntrypointDistance(input),
    );
  });

  it('returns inconclusive for incomplete inventories and missing modules', () => {
    expect(
      compareImportEntrypointDistance({
        base: snapshot({ entry: [], target: [] }, false),
        head: snapshot({ entry: [], target: [] }),
        entrypoints: ['entry'],
      }),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: ['incomplete-input'],
      directTransitions: [],
    });
    expect(compare({ entry: ['missing'] }, { entry: [] })).toMatchObject({
      status: 'inconclusive',
      diagnostics: ['unresolved-module'],
      directTransitions: [],
    });
  });

  it('returns inconclusive rather than partial results when traversal work is exhausted', () => {
    const roots = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`root${i}`, ['hub']]));
    const nodes = Array.from({ length: 979 }, (_, i) => `m${i}`);
    const shared = Object.fromEntries(
      nodes.map((node, i) => [
        node,
        Array.from({ length: 10 }, (_, offset) => nodes[(i + offset + 1) % nodes.length]!),
      ]),
    );
    const records = { ...roots, hub: [nodes[0]!], ...shared };
    const result = compare(records, records, Object.keys(roots));
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: ['work-limit'],
      directTransitions: [],
    });
  });

  it('rejects malformed inventories without echoing input', () => {
    expect(() =>
      compareImportEntrypointDistance({
        base: snapshot({ entry: [] }),
        head: { complete: true, modules: [{ module: 'entry', imports: new Array(1) }] },
        entrypoints: ['entry'],
      }),
    ).toThrow('invalid normalized input');
  });

  it('rejects malformed entrypoints before sorting or resolving modules', () => {
    const base = snapshot({ entry: [] });
    const head = snapshot({ entry: [] });
    const invalidEntrypoints: unknown[][] = [
      ['../secret'],
      [''],
      [123],
      new Array(1),
      [Symbol('entry'), 'entry'],
    ];

    for (const entrypoints of invalidEntrypoints) {
      expect(() =>
        compareImportEntrypointDistance({
          base,
          head,
          entrypoints: entrypoints as string[],
        }),
      ).toThrow('invalid normalized input');
    }
  });
});
