import { describe, expect, it } from 'vitest';
import {
  compareDependencyCruiserImportCycles,
  normalizeDependencyCruiserInventory,
  type DependencyCruiserReportInput,
} from '../src/dependency-cruiser-inventory.js';

const inventory = (
  edges: Record<string, readonly { kind: 'local' | 'external'; resolved?: string }[]>,
  repositoryFiles = Object.keys(edges).sort(),
): DependencyCruiserReportInput => ({
  repositoryFiles,
  modules: Object.entries(edges).map(([source, dependencies]) => ({ source, dependencies })),
  extractionComplete: true,
});

describe('dependency-cruiser inventory adapter', () => {
  it('detects a newly closed cycle from resolved local dependencies', () => {
    const base = inventory({
      'src/a.ts': [{ kind: 'local', resolved: 'src/b.ts' }],
      'src/b.ts': [],
    });
    const head = inventory({
      'src/a.ts': [{ kind: 'local', resolved: 'src/b.ts' }],
      'src/b.ts': [{ kind: 'local', resolved: 'src/a.ts' }],
    });

    expect(compareDependencyCruiserImportCycles({ base, head })).toEqual({
      evidenceCeiling: 'static_tool',
      complete: true,
      incompleteReasons: { base: [], head: [] },
      cycles: [
        {
          status: 'new',
          modules: ['src/a.ts', 'src/b.ts'],
          witness: ['src/a.ts', 'src/b.ts', 'src/a.ts'],
        },
      ],
    });
  });

  it('keeps an unchanged cycle existing', () => {
    const snapshot = inventory({
      'src/a.ts': [{ kind: 'local', resolved: 'src/b.ts' }],
      'src/b.ts': [{ kind: 'local', resolved: 'src/a.ts' }],
    });
    expect(compareDependencyCruiserImportCycles({ base: snapshot, head: snapshot }).cycles).toEqual(
      [
        {
          status: 'existing',
          modules: ['src/a.ts', 'src/b.ts'],
          witness: ['src/a.ts', 'src/b.ts', 'src/a.ts'],
        },
      ],
    );
  });

  it('uses explicit repository membership and keeps external dependencies out of the graph', () => {
    const result = normalizeDependencyCruiserInventory(
      inventory({
        'src/a.ts': [
          { kind: 'local', resolved: 'src/b.ts' },
          { kind: 'local', resolved: 'src/b.ts' },
          { kind: 'external', resolved: 'node_modules/pkg/index.js' },
        ],
        'src/b.ts': [],
      }),
    );
    expect(result).toMatchObject({ complete: true, evidenceCeiling: 'static_tool' });
    expect(result.modules).toEqual([
      { module: 'src/a.ts', imports: ['src/b.ts'] },
      { module: 'src/b.ts', imports: [] },
    ]);
  });

  it('marks unresolved local edges inconclusive and does not compare partial graphs', () => {
    const base = inventory({
      'src/a.ts': [{ kind: 'local' }],
      'src/b.ts': [],
    });
    const head = inventory({ 'src/a.ts': [], 'src/b.ts': [] });
    expect(normalizeDependencyCruiserInventory(base)).toMatchObject({
      complete: false,
      incompleteReasons: ['unresolved_local_dependency'],
    });
    expect(compareDependencyCruiserImportCycles({ base, head })).toMatchObject({
      complete: false,
      cycles: [],
    });
  });

  it('marks missing report modules and local targets outside membership inconclusive', () => {
    const missingModule = normalizeDependencyCruiserInventory({
      repositoryFiles: ['src/a.ts', 'src/b.ts'],
      modules: [{ source: 'src/a.ts', dependencies: [] }],
      extractionComplete: true,
    });
    const missingTarget = normalizeDependencyCruiserInventory(
      inventory({ 'src/a.ts': [{ kind: 'local', resolved: 'src/missing.ts' }] }),
    );
    expect(missingModule.incompleteReasons).toEqual(['missing_report_module']);
    expect(missingTarget.incompleteReasons).toEqual(['local_target_not_in_repository']);
  });

  it('returns the same projection when file and report module order changes', () => {
    const first = inventory(
      {
        'src/a.ts': [{ kind: 'local', resolved: 'src/b.ts' }],
        'src/b.ts': [],
      },
      ['src/a.ts', 'src/b.ts'],
    );
    const reordered: DependencyCruiserReportInput = {
      repositoryFiles: ['src/b.ts', 'src/a.ts'],
      modules: [...first.modules].reverse(),
      extractionComplete: true,
    };
    expect(normalizeDependencyCruiserInventory(reordered)).toEqual(
      normalizeDependencyCruiserInventory(first),
    );
  });

  it('rejects duplicate repository paths, duplicate report modules, unsafe paths and oversized graphs', () => {
    expect(() =>
      normalizeDependencyCruiserInventory({
        repositoryFiles: ['src/a.ts', 'src/a.ts'],
        modules: [],
        extractionComplete: true,
      }),
    ).toThrow('invalid dependency-cruiser inventory');
    expect(() =>
      normalizeDependencyCruiserInventory({
        repositoryFiles: ['src/a.ts'],
        modules: [
          { source: 'src/a.ts', dependencies: [] },
          { source: 'src/a.ts', dependencies: [] },
        ],
        extractionComplete: true,
      }),
    ).toThrow('invalid dependency-cruiser inventory');
    expect(() => normalizeDependencyCruiserInventory(inventory({ '../private.ts': [] }))).toThrow(
      'invalid dependency-cruiser inventory',
    );
  });

  it('requires complete extraction information', () => {
    const incomplete = { ...inventory({ 'src/a.ts': [] }), extractionComplete: false };
    expect(normalizeDependencyCruiserInventory(incomplete)).toMatchObject({
      complete: false,
      incompleteReasons: ['extraction_incomplete'],
    });
  });
});
