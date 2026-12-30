import { describe, expect, it } from 'vitest';
import {
  compareTreeSitterImpactPaths,
  type TreeSitterImpactPathsInput,
} from '../src/tree-sitter-impact-paths.js';
import type { TreeSitterImportInventoryInput } from '../src/tree-sitter-import-inventory.js';

const site = (
  module: string,
  target: string,
  line = 1,
): TreeSitterImportInventoryInput['imports'][number] => ({
  module,
  location: { path: `${module}.ts`, line },
  resolution: { kind: 'internal', target },
});

const snapshot = (
  revision: string,
  modules: string[],
  imports: TreeSitterImportInventoryInput['imports'] = [],
  extra: Partial<TreeSitterImportInventoryInput> = {},
): TreeSitterImportInventoryInput => ({
  revision,
  modules,
  imports,
  extractionComplete: true,
  trusted: true,
  pinned: true,
  ...extra,
});

const input = (
  base: TreeSitterImportInventoryInput,
  head: TreeSitterImportInventoryInput,
  overrides: Partial<TreeSitterImpactPathsInput> = {},
): TreeSitterImpactPathsInput => ({
  target: 'target',
  expectedBaseRevision: 'base-1',
  expectedHeadRevision: 'head-2',
  base,
  head,
  ...overrides,
});

describe('tree-sitter transitive impact paths', () => {
  it('reports newly reachable indirect paths without repeating cycle nodes', () => {
    const result = compareTreeSitterImpactPaths(
      input(
        snapshot('base-1', ['target', 'a', 'caller'], [site('caller', 'a')]),
        snapshot('head-2', ['target', 'a', 'caller'], [site('caller', 'a'), site('a', 'target')]),
      ),
    );
    expect(result).toMatchObject({ status: 'compared', evidenceCeiling: 'static_tool' });
    if (result.status !== 'compared') throw new Error('expected compared result');
    expect(result.dependencies).toEqual([
      { module: 'a', kind: 'direct', chain: ['a', 'target'] },
      { module: 'caller', kind: 'indirect', chain: ['caller', 'a', 'target'] },
    ]);

    const cycle = compareTreeSitterImpactPaths(
      input(
        snapshot('base-1', ['target', 'a']),
        snapshot('head-2', ['target', 'a'], [site('a', 'target'), site('target', 'a')]),
      ),
    );
    expect(cycle.status).toBe('compared');
    if (cycle.status === 'compared')
      expect(cycle.dependencies).toEqual([{ module: 'a', kind: 'direct', chain: ['a', 'target'] }]);
  });

  it('chooses the same lexical shortest path for shuffled equal-length routes', () => {
    const base = snapshot('base-1', ['target', 'a', 'b', 'caller']);
    const first = snapshot(
      'head-2',
      ['target', 'a', 'b', 'caller'],
      [site('caller', 'b'), site('b', 'target'), site('caller', 'a'), site('a', 'target')],
    );
    const second = snapshot(
      'head-2',
      ['caller', 'b', 'a', 'target'],
      [site('a', 'target'), site('caller', 'a'), site('b', 'target'), site('caller', 'b')],
    );
    const one = compareTreeSitterImpactPaths(input(base, first));
    const two = compareTreeSitterImpactPaths(input(base, second));
    expect(one).toEqual(two);
    if (one.status !== 'compared') throw new Error('expected compared result');
    expect(one.dependencies.find(({ module }) => module === 'caller')?.chain).toEqual([
      'caller',
      'a',
      'target',
    ]);
  });

  it('excludes external imports while retaining complete comparison', () => {
    const result = compareTreeSitterImpactPaths(
      input(
        snapshot('base-1', ['target', 'caller']),
        snapshot(
          'head-2',
          ['target', 'caller'],
          [
            {
              module: 'caller',
              location: { path: 'caller.ts', line: 2 },
              resolution: { kind: 'external', specifier: 'pkg' },
            },
            site('caller', 'target'),
          ],
        ),
      ),
    );
    expect(result.status).toBe('compared');
    if (result.status === 'compared')
      expect(result.dependencies).toEqual([
        { module: 'caller', kind: 'direct', chain: ['caller', 'target'] },
      ]);
  });

  it('preserves ambiguous and unresolved dynamic extraction reasons and reports no paths', () => {
    const base = snapshot('base-1', ['target']);
    const head = snapshot(
      'head-2',
      ['target', 'caller'],
      [
        {
          module: 'caller',
          location: { path: 'caller.ts', line: 1 },
          resolution: { kind: 'ambiguous', candidates: ['target'] },
        },
        {
          module: 'caller',
          location: { path: 'caller.ts', line: 2 },
          resolution: { kind: 'unresolved_dynamic', specifier: './x' },
        },
      ],
    );
    const result = compareTreeSitterImpactPaths(input(base, head));
    expect(result).toMatchObject({
      status: 'incomplete',
      reason: 'incomplete_graph',
      baseIncompleteReasons: [],
      headIncompleteReasons: ['unresolved_dynamic_import', 'ambiguous_target'],
      dependencies: null,
    });
  });

  it('distinguishes a missing target from a clean comparison', () => {
    const result = compareTreeSitterImpactPaths(
      input(snapshot('base-1', ['caller']), snapshot('head-2', ['caller'])),
    );
    expect(result).toMatchObject({
      status: 'missing_target',
      missingFrom: 'both',
      dependencies: null,
    });
  });

  it('rejects swapped revisions and requires both snapshots trusted and pinned', () => {
    const base = snapshot('head-2', ['target']);
    const head = snapshot('base-1', ['target']);
    expect(compareTreeSitterImpactPaths(input(base, head))).toMatchObject({
      status: 'incomplete',
      reason: 'revision_mismatch',
      dependencies: null,
    });
    expect(
      compareTreeSitterImpactPaths(
        input(
          snapshot('base-1', ['target'], [], { trusted: false }),
          snapshot('head-2', ['target']),
        ),
      ),
    ).toMatchObject({ status: 'incomplete', reason: 'untrusted_or_unpinned' });
    expect(
      compareTreeSitterImpactPaths(
        input(
          snapshot('base-1', ['target'], [], { pinned: false }),
          snapshot('head-2', ['target']),
        ),
      ),
    ).toMatchObject({ status: 'incomplete', reason: 'untrusted_or_unpinned' });
  });
});
