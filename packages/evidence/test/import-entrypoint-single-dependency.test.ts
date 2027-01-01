import { describe, expect, it } from 'vitest';
import {
  IMPORT_ENTRYPOINT_SINGLE_DEPENDENCY_VERSION,
  compareImportEntrypointSingleDependency,
} from '../src/import-entrypoint-single-dependency.js';

type Edge = { target: string; kind?: 'runtime' | 'type-only' };
const snapshot = (records: Record<string, (string | Edge)[]>, complete = true) => ({
  complete,
  modules: Object.entries(records).map(([module, imports]) => ({
    module,
    imports: imports.map((edge) =>
      typeof edge === 'string'
        ? { target: edge, kind: 'runtime' as const }
        : { kind: 'runtime' as const, ...edge },
    ),
  })),
});
const compare = (
  base: Record<string, (string | Edge)[]>,
  head: Record<string, (string | Edge)[]>,
  entrypoints = ['entry'],
) =>
  compareImportEntrypointSingleDependency({
    base: snapshot(base),
    head: snapshot(head),
    entrypoints,
  });

describe('newly unavoidable import intermediates', () => {
  it('finds the surviving branch of a diamond becoming the only route and proves the earlier alternative', () => {
    const result = compare(
      { entry: ['left', 'right'], left: ['target'], right: ['target'], target: [] },
      { entry: ['right'], left: ['target'], right: ['target'], target: [] },
    );
    expect(result.dependencies).toEqual([
      {
        entrypoint: 'entry',
        target: 'target',
        intermediate: 'right',
        headWitness: ['entry', 'right', 'target'],
        previousAvoidingWitness: ['entry', 'left', 'target'],
      },
    ]);
  });

  it('detects a longer prior detour, but omits targets lost in head and endpoints', () => {
    const result = compare(
      {
        entry: ['mid', 'detour'],
        mid: ['target'],
        detour: ['deep'],
        deep: ['target'],
        target: [],
        lost: [],
      },
      { entry: ['mid'], mid: ['target'], detour: ['deep'], deep: ['target'], target: [], lost: [] },
    );
    expect(result.dependencies).toContainEqual({
      entrypoint: 'entry',
      target: 'target',
      intermediate: 'mid',
      headWitness: ['entry', 'mid', 'target'],
      previousAvoidingWitness: ['entry', 'detour', 'deep', 'target'],
    });
    expect(result.dependencies.some((item) => item.target === 'lost')).toBe(false);
    expect(
      result.dependencies.some(
        (item) => item.intermediate === 'entry' || item.intermediate === 'target',
      ),
    ).toBe(false);
  });

  it('handles cycles and independently analyzes multiple entrypoints', () => {
    const result = compare(
      { rootA: ['a', 'target'], rootB: ['b', 'target'], a: ['b'], b: ['a', 'target'], target: [] },
      { rootA: ['a'], rootB: ['b'], a: ['b'], b: ['a', 'target'], target: [] },
      ['rootB', 'rootA'],
    );
    expect(
      result.dependencies.map(({ entrypoint, target, intermediate }) => [
        entrypoint,
        target,
        intermediate,
      ]),
    ).toEqual([
      ['rootA', 'target', 'a'],
      ['rootA', 'target', 'b'],
      ['rootB', 'target', 'b'],
    ]);
  });

  it('collapses parallel runtime edges and excludes type-only edges from paths', () => {
    const result = compare(
      {
        entry: ['left', 'right', { target: 'target', kind: 'type-only' }],
        left: ['target'],
        right: ['target'],
        target: [],
      },
      {
        entry: [{ target: 'right' }, { target: 'right' }, { target: 'target', kind: 'type-only' }],
        left: ['target'],
        right: ['target'],
        target: [],
      },
    );
    expect(result.dependencies).toHaveLength(1);
    expect(result.dependencies[0]).toMatchObject({
      intermediate: 'right',
      previousAvoidingWitness: ['entry', 'left', 'target'],
    });
  });

  it('omits already unavoidable modules and returns inconclusive for incomplete or unresolved extracts', () => {
    const stable = compare(
      { entry: ['mid'], mid: ['target'], target: [] },
      { entry: ['mid'], mid: ['target'], target: [] },
    );
    expect(stable.dependencies).toEqual([]);
    expect(
      compareImportEntrypointSingleDependency({
        base: snapshot({ entry: [], target: [] }, false),
        head: snapshot({ entry: [], target: [] }),
        entrypoints: ['entry'],
      }),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: ['incomplete-input'],
      dependencies: [],
    });
    expect(compare({ entry: ['missing'] }, { entry: [] })).toMatchObject({
      status: 'inconclusive',
      diagnostics: ['unresolved-module'],
      dependencies: [],
    });
  });

  it('returns no partial findings when the graph work budget is exhausted', () => {
    const records = Object.fromEntries(
      Array.from({ length: 320 }, (_, i) => [`m${i}`, [`m${(i + 1) % 320}`]]),
    );
    records.entry = ['m0'];
    const result = compare(records, records);
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: ['work-limit'],
      dependencies: [],
    });
  });

  it('returns stable bounded evidence and rejects malformed edge inventories', () => {
    const result = compare(
      { entry: ['left', 'right'], left: ['target'], right: ['target'], target: [] },
      { entry: ['right'], left: ['target'], right: ['target'], target: [] },
    );
    expect(result).toMatchObject({
      validatorVersion: IMPORT_ENTRYPOINT_SINGLE_DEPENDENCY_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'complete',
    });
    expect(() =>
      compareImportEntrypointSingleDependency({
        base: snapshot({ entry: [] }),
        head: {
          complete: true,
          modules: [{ module: 'entry', imports: [{ target: 'entry', kind: 'dynamic' }] }],
        } as never,
        entrypoints: ['entry'],
      }),
    ).toThrow('invalid normalized input');
  });
});
