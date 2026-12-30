import { describe, expect, it } from 'vitest';
import { IMPORT_CYCLE_DELTA_VERSION } from '../src/import-cycle-delta.js';
import {
  TREE_SITTER_IMPORT_INVENTORY_VERSION,
  compareTreeSitterImportCycles,
  projectTreeSitterImportGraph,
  type TreeSitterImportInventoryInput,
} from '../src/tree-sitter-import-inventory.js';

const site = (
  module: string,
  line: number,
  resolution: TreeSitterImportInventoryInput['imports'][number]['resolution'],
  column?: number,
) => ({
  module,
  location: { path: `${module}.ts`, line, ...(column !== undefined ? { column } : {}) },
  resolution,
});

describe('tree-sitter import inventory adapter', () => {
  it('constructs deterministic direct edges, preserves isolated modules, collapses repeats, and excludes external imports', () => {
    const input: TreeSitterImportInventoryInput = {
      revision: 'sha:abc123',
      modules: ['src/web', 'src/core', 'src/isolated'],
      extractionComplete: true,
      trusted: true,
      pinned: true,
      imports: [
        site('src/web', 1, { kind: 'internal', target: 'src/core' }, 1),
        site('src/web', 4, { kind: 'internal', target: 'src/core' }, 1),
        site('src/web', 2, { kind: 'external', specifier: 'node:path' }, 1),
        site('src/core', 3, { kind: 'external', specifier: '@scope/logger' }, 1),
      ],
    };

    const result = projectTreeSitterImportGraph(input);
    expect(result).toEqual({
      adapterVersion: TREE_SITTER_IMPORT_INVENTORY_VERSION,
      revision: 'sha:abc123',
      evidenceCeiling: 'static_tool',
      trustedPinned: true,
      complete: true,
      incompleteReasons: [],
      moduleCount: 3,
      collapsedEdgeCount: 1,
      excludedExternalCount: 2,
      modules: [
        { module: 'src/core', imports: [] },
        { module: 'src/isolated', imports: [] },
        { module: 'src/web', imports: ['src/core'] },
      ],
    });
  });

  it('detects a new cycle with a valid witness when comparing complete before and after graphs', () => {
    const base: TreeSitterImportInventoryInput = {
      revision: 'base-1',
      modules: ['pkg/a', 'pkg/b', 'pkg/c'],
      extractionComplete: true,
      trusted: true,
      pinned: true,
      imports: [
        site('pkg/a', 1, { kind: 'internal', target: 'pkg/b' }),
        site('pkg/a', 2, { kind: 'external', specifier: 'zod' }),
      ],
    };

    const head: TreeSitterImportInventoryInput = {
      revision: 'head-2',
      modules: ['pkg/c', 'pkg/a', 'pkg/b'],
      extractionComplete: true,
      trusted: true,
      pinned: true,
      imports: [
        site('pkg/b', 5, { kind: 'internal', target: 'pkg/a' }),
        site('pkg/a', 1, { kind: 'internal', target: 'pkg/b' }),
      ],
    };

    const comparison = compareTreeSitterImportCycles({ base, head });
    expect(comparison).toEqual({
      adapterVersion: TREE_SITTER_IMPORT_INVENTORY_VERSION,
      evidenceCeiling: 'static_tool',
      trustedPinned: true,
      status: 'compared',
      baseRevision: 'base-1',
      headRevision: 'head-2',
      validatorVersion: IMPORT_CYCLE_DELTA_VERSION,
      cycles: [
        {
          status: 'new',
          modules: ['pkg/a', 'pkg/b'],
          witness: ['pkg/a', 'pkg/b', 'pkg/a'],
        },
      ],
    });
  });

  it('reports a persistent cycle as existing', () => {
    const base: TreeSitterImportInventoryInput = {
      revision: 'rev-1',
      modules: ['a', 'b'],
      extractionComplete: true,
      trusted: true,
      pinned: true,
      imports: [
        site('a', 1, { kind: 'internal', target: 'b' }),
        site('b', 1, { kind: 'internal', target: 'a' }),
      ],
    };

    const head: TreeSitterImportInventoryInput = {
      revision: 'rev-2',
      modules: ['a', 'b', 'c'],
      extractionComplete: true,
      trusted: true,
      pinned: true,
      imports: [
        site('a', 10, { kind: 'internal', target: 'b' }),
        site('b', 12, { kind: 'internal', target: 'a' }),
        site('c', 1, { kind: 'internal', target: 'a' }),
      ],
    };

    const comparison = compareTreeSitterImportCycles({ base, head });
    expect(comparison.status).toBe('compared');
    if (comparison.status === 'compared') {
      expect(comparison.cycles).toEqual([
        {
          status: 'existing',
          modules: ['a', 'b'],
          witness: ['a', 'b', 'a'],
        },
      ]);
    }
  });

  it('reports a self import as a new or existing singleton cycle', () => {
    const noSelf: TreeSitterImportInventoryInput = {
      revision: 'rev-base',
      modules: ['solo'],
      extractionComplete: true,
      imports: [],
    };
    const withSelf: TreeSitterImportInventoryInput = {
      revision: 'rev-head',
      modules: ['solo'],
      extractionComplete: true,
      imports: [
        site('solo', 2, { kind: 'internal', target: 'solo' }),
        site('solo', 8, { kind: 'internal', target: 'solo' }),
      ],
    };

    const introduced = compareTreeSitterImportCycles({ base: noSelf, head: withSelf });
    expect(introduced.status).toBe('compared');
    if (introduced.status === 'compared') {
      expect(introduced.trustedPinned).toBe(false);
      expect(introduced.evidenceCeiling).toBe('static_tool');
      expect(introduced.cycles).toEqual([
        {
          status: 'new',
          modules: ['solo'],
          witness: ['solo', 'solo'],
        },
      ]);
    }

    const persistent = compareTreeSitterImportCycles({
      base: withSelf,
      head: { ...withSelf, revision: 'rev-head-2' },
    });
    expect(persistent.status).toBe('compared');
    if (persistent.status === 'compared') {
      expect(persistent.cycles).toEqual([
        {
          status: 'existing',
          modules: ['solo'],
          witness: ['solo', 'solo'],
        },
      ]);
    }
  });

  it('produces identical output under reordered modules and observations without mutating input', () => {
    const original: TreeSitterImportInventoryInput = {
      revision: 'rev-order',
      modules: ['m/c', 'm/a', 'm/b'],
      extractionComplete: true,
      trusted: true,
      pinned: true,
      imports: [
        site('m/a', 1, { kind: 'internal', target: 'm/c' }),
        site('m/b', 2, { kind: 'internal', target: 'm/a' }),
        site('m/a', 3, { kind: 'internal', target: 'm/b' }),
        site('m/a', 4, { kind: 'internal', target: 'm/b' }),
        site('m/c', 5, { kind: 'external', specifier: 'lodash' }),
      ],
    };
    const reordered: TreeSitterImportInventoryInput = {
      ...original,
      modules: [...original.modules].reverse(),
      imports: [...original.imports].reverse(),
    };
    const snapshot = structuredClone(original);

    const first = projectTreeSitterImportGraph(original);
    const second = projectTreeSitterImportGraph(reordered);

    expect(second).toEqual(first);
    expect(original).toEqual(snapshot);
  });

  it('blocks clean graph comparison on missing internal targets, unresolved dynamic imports, ambiguous targets, and incomplete extraction', () => {
    const clean: TreeSitterImportInventoryInput = {
      revision: 'base-clean',
      modules: ['a', 'b'],
      extractionComplete: true,
      trusted: true,
      pinned: true,
      imports: [site('a', 1, { kind: 'internal', target: 'b' })],
    };

    const cases: Array<{
      name: string;
      head: TreeSitterImportInventoryInput;
      expected: string[];
    }> = [
      {
        name: 'missing internal target',
        head: {
          revision: 'head-missing',
          modules: ['a'],
          extractionComplete: true,
          imports: [site('a', 1, { kind: 'internal', target: 'ghost' })],
        },
        expected: ['missing_internal_target'],
      },
      {
        name: 'unresolved dynamic import',
        head: {
          revision: 'head-dynamic',
          modules: ['a'],
          extractionComplete: true,
          imports: [site('a', 2, { kind: 'unresolved_dynamic', specifier: './plugins/' })],
        },
        expected: ['unresolved_dynamic_import'],
      },
      {
        name: 'ambiguous target',
        head: {
          revision: 'head-ambiguous',
          modules: ['a', 'b', 'c'],
          extractionComplete: true,
          imports: [site('a', 3, { kind: 'ambiguous', candidates: ['b', 'c'] })],
        },
        expected: ['ambiguous_target'],
      },
      {
        name: 'incomplete extraction',
        head: {
          revision: 'head-partial',
          modules: ['a', 'b'],
          extractionComplete: false,
          imports: [],
        },
        expected: ['extraction_incomplete'],
      },
      {
        name: 'unknown source module',
        head: {
          revision: 'head-unknown-src',
          modules: ['a'],
          extractionComplete: true,
          imports: [site('unlisted', 1, { kind: 'internal', target: 'a' })],
        },
        expected: ['unknown_source_module'],
      },
    ];

    for (const testCase of cases) {
      const comparison = compareTreeSitterImportCycles({ base: clean, head: testCase.head });
      expect(comparison, testCase.name).toEqual({
        adapterVersion: TREE_SITTER_IMPORT_INVENTORY_VERSION,
        evidenceCeiling: 'static_tool',
        trustedPinned: false,
        status: 'incomplete',
        baseRevision: 'base-clean',
        headRevision: testCase.head.revision,
        baseIncompleteReasons: [],
        headIncompleteReasons: testCase.expected,
        cycles: null,
      });
    }
  });

  it('combines multiple incomplete reasons in deterministic order', () => {
    const result = projectTreeSitterImportGraph({
      revision: 'rev-multi',
      modules: ['a'],
      extractionComplete: false,
      imports: [
        site('a', 1, { kind: 'ambiguous', candidates: ['b', 'c'] }),
        site('a', 2, { kind: 'unresolved_dynamic' }),
        site('a', 3, { kind: 'internal', target: 'missing' }),
        site('ghost-src', 4, { kind: 'external', specifier: 'react' }),
      ],
    });

    expect(result.complete).toBe(false);
    expect(result.incompleteReasons).toEqual([
      'extraction_incomplete',
      'unknown_source_module',
      'missing_internal_target',
      'unresolved_dynamic_import',
      'ambiguous_target',
    ]);
  });

  it('caps evidence at static_tool and tracks trusted+pinned status without copying extra fields', () => {
    const result = projectTreeSitterImportGraph({
      revision: 'rev-pin',
      modules: ['a'],
      extractionComplete: true,
      trusted: true,
      pinned: true,
      extraSecret: '/home/private/secret.ts',
      imports: [
        {
          module: 'a',
          location: { path: 'a.ts', line: 1, column: 1, snippet: 'import secret' },
          resolution: { kind: 'external', specifier: 'private-pkg' },
        },
      ],
    } as unknown as TreeSitterImportInventoryInput);

    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.trustedPinned).toBe(true);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('/home/private/secret.ts');
    expect(serialized).not.toContain('import secret');
    expect(serialized).not.toContain('private-pkg');

    const unpinned = projectTreeSitterImportGraph({
      revision: 'rev-unpin',
      modules: ['a'],
      extractionComplete: true,
      trusted: true,
      pinned: false,
      imports: [],
    });
    expect(unpinned.evidenceCeiling).toBe('static_tool');
    expect(unpinned.trustedPinned).toBe(false);
  });

  it('rejects malformed, unsafe, duplicate, sparse, and oversized inputs with a fixed error', () => {
    const invalidInputs: unknown[] = [
      null,
      'invalid',
      { revision: '', modules: [], imports: [], extractionComplete: true },
      { revision: 'rev with spaces', modules: [], imports: [], extractionComplete: true },
      { revision: 'r1', modules: new Array(1), imports: [], extractionComplete: true },
      { revision: 'r1', modules: [], imports: new Array(1), extractionComplete: true },
      { revision: 'r1', modules: ['a', 'a'], imports: [], extractionComplete: true },
      { revision: 'r1', modules: ['../escape'], imports: [], extractionComplete: true },
      { revision: 'r1', modules: ['a'], imports: [], extractionComplete: 'yes' },
      {
        revision: 'r1',
        modules: ['a'],
        imports: [
          { module: 'a', location: { path: 'a.ts', line: 0 }, resolution: { kind: 'external' } },
        ],
        extractionComplete: true,
      },
      {
        revision: 'r1',
        modules: ['a'],
        imports: [
          {
            module: 'a',
            location: { path: 'a.ts', line: 1, column: 0 },
            resolution: { kind: 'external' },
          },
        ],
        extractionComplete: true,
      },
      {
        revision: 'r1',
        modules: ['a'],
        imports: [
          { module: 'a', location: { path: 'a.ts', line: 1 }, resolution: { kind: 'unknown' } },
        ],
        extractionComplete: true,
      },
      {
        revision: 'r1',
        modules: ['a'],
        imports: [
          {
            module: 'a',
            location: { path: 'a.ts', line: 1 },
            resolution: { kind: 'ambiguous', candidates: ['../bad'] },
          },
        ],
        extractionComplete: true,
      },
      {
        revision: 'r1',
        modules: Array.from({ length: 1001 }, (_, i) => `m-${i}`),
        imports: [],
        extractionComplete: true,
      },
      {
        revision: 'r1',
        modules: ['a'],
        imports: Array.from({ length: 10001 }, (_, i) =>
          site('a', (i % 1000) + 1, { kind: 'internal', target: 'a' }),
        ),
        extractionComplete: true,
      },
    ];

    for (const input of invalidInputs) {
      expect(() => projectTreeSitterImportGraph(input as TreeSitterImportInventoryInput)).toThrow(
        'invalid tree-sitter import inventory input',
      );
    }
  });
});
