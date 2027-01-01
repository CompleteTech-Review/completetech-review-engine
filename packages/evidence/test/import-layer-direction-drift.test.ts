import { describe, expect, it } from 'vitest';
import {
  compareImportLayerDirectionDrift,
  type ImportLayerDirectionSnapshot,
  type ImportModuleLayer,
} from '../src/import-layer-direction-drift.js';

const graph = (entries: Record<string, string[]>): ImportLayerDirectionSnapshot => ({
  complete: true,
  modules: Object.entries(entries).map(([module, imports]) => ({ module, imports })),
});
const ownership = (...entries: [string, string][]): ImportModuleLayer[] =>
  entries.map(([module, layer]) => ({ module, layer }));
const compare = (
  base: Record<string, string[]>,
  head: Record<string, string[]>,
  layers: ImportModuleLayer[],
) =>
  compareImportLayerDirectionDrift({
    base: graph(base),
    head: graph(head),
    ownership: { complete: true, modules: layers },
  });

describe('offline import layer direction drift', () => {
  it('finds a reverse direction across disjoint module pairs without requiring a cycle', () => {
    const result = compare(
      { 'a/old.ts': ['b/old.ts'], 'b/old.ts': [], 'a/new.ts': [], 'b/new.ts': [] },
      { 'a/old.ts': ['b/old.ts'], 'b/old.ts': [], 'a/new.ts': [], 'b/new.ts': ['a/new.ts'] },
      ownership(['a/old.ts', 'A'], ['a/new.ts', 'A'], ['b/old.ts', 'B'], ['b/new.ts', 'B']),
    );
    expect(result).toMatchObject({
      status: 'complete',
      evidenceCeiling: 'static_tool',
      findings: [
        {
          status: 'new-reverse-direction',
          fromLayer: 'A',
          toLayer: 'B',
          forward: { source: 'a/old.ts', target: 'b/old.ts' },
          reverse: { source: 'b/new.ts', target: 'a/new.ts' },
        },
      ],
    });
  });

  it('collapses duplicate edges and chooses stable witnesses independent of input order', () => {
    const layers = ownership(['a/1', 'A'], ['a/2', 'A'], ['b/1', 'B'], ['b/2', 'B']);
    const base = { 'a/2': ['b/2', 'b/1'], 'a/1': ['b/2'], 'b/2': [], 'b/1': [] };
    const head = { ...base, 'b/2': ['a/2'], 'b/1': ['a/1'] };
    const expected = compare(base, head, layers);
    expect(expected.findings[0]).toEqual({
      status: 'new-reverse-direction',
      fromLayer: 'A',
      toLayer: 'B',
      forward: { source: 'a/1', target: 'b/2' },
      reverse: { source: 'b/1', target: 'a/1' },
    });
    expect(
      compare(
        Object.fromEntries(Object.entries(base).reverse()),
        Object.fromEntries(Object.entries(head).reverse()),
        [...layers].reverse(),
      ),
    ).toEqual(expected);
  });

  it('ignores layer-local edges and reports an already bidirectional pair as pre-existing', () => {
    const base = { a: ['aa', 'b'], aa: [], b: ['a'] };
    expect(compare(base, base, ownership(['a', 'A'], ['aa', 'A'], ['b', 'B'])).findings).toEqual([
      {
        status: 'pre-existing-bidirectional',
        fromLayer: 'A',
        toLayer: 'B',
        forward: { source: 'a', target: 'b' },
        reverse: { source: 'b', target: 'a' },
      },
    ]);
  });

  it('does not report a reverse edge when the original forward direction was removed', () => {
    expect(
      compare({ a: ['b'], b: [] }, { a: [], b: ['a'] }, ownership(['a', 'A'], ['b', 'B'])).findings,
    ).toEqual([]);
  });

  it('distinguishes incomplete graphs or ownership from a clean complete comparison', () => {
    const args = {
      base: graph({ a: [], b: [] }),
      head: graph({ a: [], b: [] }),
      ownership: { complete: true, modules: ownership(['a', 'A'], ['b', 'B']) },
    };
    expect(
      compareImportLayerDirectionDrift({ ...args, head: { ...args.head, complete: false } }),
    ).toMatchObject({ status: 'incomplete', findings: [] });
    expect(
      compareImportLayerDirectionDrift({
        ...args,
        ownership: { complete: false, modules: args.ownership.modules },
      }),
    ).toMatchObject({ status: 'incomplete', findings: [] });
    expect(compareImportLayerDirectionDrift(args)).toMatchObject({
      status: 'complete',
      findings: [],
    });
  });

  it('rejects missing, duplicate, extraneous and malformed ownership and graph edges', () => {
    const base = graph({ a: ['b'], b: [] });
    const input = (modules: ImportModuleLayer[]) => ({
      base,
      head: base,
      ownership: { complete: true, modules },
    });
    for (const modules of [
      ownership(['a', 'A']),
      ownership(['a', 'A'], ['a', 'A'], ['b', 'B']),
      ownership(['a', 'A'], ['b', '']),
      ownership(['a', 'A'], ['b', 'B'], ['c', 'C']),
    ])
      expect(() => compareImportLayerDirectionDrift(input(modules))).toThrow(
        'invalid normalized input',
      );
    expect(() =>
      compareImportLayerDirectionDrift({
        ...input(ownership(['a', 'A'], ['b', 'B'])),
        head: graph({ a: ['missing'], b: [] }),
      }),
    ).toThrow('invalid normalized input');
  });
});
