import { describe, expect, it } from 'vitest';
import {
  compareDependencyCruiserTransitiveImpact,
  CRUISER_TRANSITIVE_IMPACT_VERSION,
} from '../src/cruiser-transitive-impact.js';
import type {
  DependencyCruiserDependency,
  DependencyCruiserReportInput,
} from '../src/dependency-cruiser-inventory.js';

const report = (
  edges: Record<string, readonly DependencyCruiserDependency[]>,
  repositoryFiles = Object.keys(edges).sort(),
  extractionComplete = true,
): DependencyCruiserReportInput => ({
  repositoryFiles,
  modules: Object.entries(edges).map(([source, dependencies]) => ({ source, dependencies })),
  extractionComplete,
});

const local = (resolved?: string): DependencyCruiserDependency =>
  resolved === undefined ? { kind: 'local' } : { kind: 'local', resolved };

const external = (resolved?: string): DependencyCruiserDependency =>
  resolved === undefined ? { kind: 'external' } : { kind: 'external', resolved };

describe('dependency-cruiser transitive impact adapter', () => {
  it('picks deterministic shortest lexical path through a diamond with equal paths', () => {
    const base = report({
      'src/root.ts': [],
      'src/mid-b.ts': [local('src/root.ts')],
      'src/mid-a.ts': [local('src/root.ts')],
      'src/app.ts': [],
    });
    const head = report({
      'src/root.ts': [],
      'src/mid-b.ts': [local('src/root.ts')],
      'src/mid-a.ts': [local('src/root.ts')],
      'src/app.ts': [local('src/mid-b.ts'), local('src/mid-a.ts')],
    });

    expect(compareDependencyCruiserTransitiveImpact({ target: 'src/root.ts', base, head })).toEqual(
      {
        adapterVersion: CRUISER_TRANSITIVE_IMPACT_VERSION,
        inventoryAdapterVersion: '1.0.0',
        comparatorVersion: '1.0.0',
        evidenceCeiling: 'static_tool',
        target: 'src/root.ts',
        complete: true,
        incompleteReasons: { base: [], head: [] },
        truncated: false,
        totalDependencies: 1,
        dependencies: [
          {
            module: 'src/app.ts',
            kind: 'indirect',
            chain: ['src/app.ts', 'src/mid-a.ts', 'src/root.ts'],
          },
        ],
      },
    );
  });

  it('handles direct and indirect cycles without repeating nodes or listing the root', () => {
    const base = report({
      'src/root.ts': [],
      'src/a.ts': [],
      'src/b.ts': [],
    });
    const head = report({
      'src/root.ts': [local('src/a.ts')],
      'src/a.ts': [local('src/b.ts'), local('src/root.ts')],
      'src/b.ts': [local('src/a.ts')],
    });

    expect(
      compareDependencyCruiserTransitiveImpact({ target: 'src/root.ts', base, head }).dependencies,
    ).toEqual([
      { module: 'src/a.ts', kind: 'direct', chain: ['src/a.ts', 'src/root.ts'] },
      { module: 'src/b.ts', kind: 'indirect', chain: ['src/b.ts', 'src/a.ts', 'src/root.ts'] },
    ]);
  });

  it('ignores removed dependencies and pre-existing dependencies', () => {
    const base = report({
      'src/root.ts': [],
      'src/kept.ts': [local('src/root.ts')],
      'src/removed.ts': [local('src/root.ts')],
      'src/added.ts': [],
    });
    const head = report({
      'src/root.ts': [],
      'src/kept.ts': [local('src/root.ts')],
      'src/removed.ts': [],
      'src/added.ts': [local('src/root.ts')],
    });

    expect(
      compareDependencyCruiserTransitiveImpact({ target: 'src/root.ts', base, head }).dependencies,
    ).toEqual([{ module: 'src/added.ts', kind: 'direct', chain: ['src/added.ts', 'src/root.ts'] }]);
  });

  it('ignores external edges and deduplicates repeated resolved local edges', () => {
    const base = report({
      'src/root.ts': [],
      'src/ext-only.ts': [external('node_modules/pkg/index.js')],
      'src/caller.ts': [],
    });
    const head = report({
      'src/root.ts': [],
      'src/ext-only.ts': [external('node_modules/other/index.js')],
      'src/caller.ts': [
        external('node_modules/pkg/index.js'),
        local('src/root.ts'),
        local('src/root.ts'),
      ],
    });

    expect(
      compareDependencyCruiserTransitiveImpact({ target: 'src/root.ts', base, head }),
    ).toMatchObject({
      evidenceCeiling: 'static_tool',
      complete: true,
      dependencies: [
        { module: 'src/caller.ts', kind: 'direct', chain: ['src/caller.ts', 'src/root.ts'] },
      ],
    });
  });

  it('is stable under permutations of repositoryFiles, modules, and dependencies', () => {
    const base = report({
      'src/root.ts': [],
      'src/a.ts': [],
      'src/b.ts': [],
      'src/entry.ts': [],
    });
    const head = report({
      'src/root.ts': [],
      'src/a.ts': [local('src/root.ts')],
      'src/b.ts': [local('src/root.ts')],
      'src/entry.ts': [local('src/b.ts'), local('src/a.ts')],
    });
    const permutedHead: DependencyCruiserReportInput = {
      repositoryFiles: [...head.repositoryFiles].reverse(),
      modules: [...head.modules]
        .reverse()
        .map((m) => ({ ...m, dependencies: [...m.dependencies].reverse() })),
      extractionComplete: true,
    };
    const permutedBase: DependencyCruiserReportInput = {
      repositoryFiles: [...base.repositoryFiles].reverse(),
      modules: [...base.modules].reverse(),
      extractionComplete: true,
    };

    const snapshot = structuredClone({ base, head });
    const first = compareDependencyCruiserTransitiveImpact({ target: 'src/root.ts', base, head });
    const second = compareDependencyCruiserTransitiveImpact({
      target: 'src/root.ts',
      base: permutedBase,
      head: permutedHead,
    });

    expect(second).toEqual(first);
    expect({ base, head }).toEqual(snapshot);
  });

  it('rejects a renamed or missing root in complete snapshots', () => {
    const base = report({
      'src/root.ts': [],
      'src/caller.ts': [],
    });
    const renamedHead = report({
      'src/root-renamed.ts': [],
      'src/caller.ts': [local('src/root-renamed.ts')],
    });
    const missingInBoth = report({
      'src/other.ts': [],
    });

    expect(() =>
      compareDependencyCruiserTransitiveImpact({
        target: 'src/root.ts',
        base,
        head: renamedHead,
      }),
    ).toThrow('invalid dependency-cruiser transitive impact input');

    expect(() =>
      compareDependencyCruiserTransitiveImpact({
        target: 'src/root.ts',
        base: renamedHead,
        head: base,
      }),
    ).toThrow('invalid dependency-cruiser transitive impact input');

    expect(() =>
      compareDependencyCruiserTransitiveImpact({
        target: 'src/root.ts',
        base: missingInBoth,
        head: missingInBoth,
      }),
    ).toThrow('invalid dependency-cruiser transitive impact input');
  });

  it('makes incomplete resolution visible instead of reporting an empty affected set', () => {
    const completeBase = report({
      'src/root.ts': [],
      'src/caller.ts': [],
    });
    const unresolvedHead = report({
      'src/root.ts': [],
      'src/caller.ts': [local()],
    });
    const missingModuleHead: DependencyCruiserReportInput = {
      repositoryFiles: ['src/root.ts', 'src/caller.ts'],
      modules: [{ source: 'src/root.ts', dependencies: [] }],
      extractionComplete: true,
    };
    const outsideTargetHead = report({
      'src/root.ts': [],
      'src/caller.ts': [local('src/outside.ts')],
    });
    const incompleteExtractionBase = report(
      { 'src/root.ts': [], 'src/caller.ts': [] },
      undefined,
      false,
    );

    expect(
      compareDependencyCruiserTransitiveImpact({
        target: 'src/root.ts',
        base: completeBase,
        head: unresolvedHead,
      }),
    ).toMatchObject({
      evidenceCeiling: 'static_tool',
      complete: false,
      incompleteReasons: { base: [], head: ['unresolved_local_dependency'] },
      truncated: false,
      totalDependencies: 0,
      dependencies: [],
    });

    expect(
      compareDependencyCruiserTransitiveImpact({
        target: 'src/root.ts',
        base: completeBase,
        head: missingModuleHead,
      }),
    ).toMatchObject({
      complete: false,
      incompleteReasons: { base: [], head: ['missing_report_module'] },
      dependencies: [],
    });

    expect(
      compareDependencyCruiserTransitiveImpact({
        target: 'src/root.ts',
        base: completeBase,
        head: outsideTargetHead,
      }),
    ).toMatchObject({
      complete: false,
      incompleteReasons: { base: [], head: ['local_target_not_in_repository'] },
      dependencies: [],
    });

    expect(
      compareDependencyCruiserTransitiveImpact({
        target: 'src/root.ts',
        base: incompleteExtractionBase,
        head: completeBase,
      }),
    ).toMatchObject({
      complete: false,
      incompleteReasons: { base: ['extraction_incomplete'], head: [] },
      dependencies: [],
    });
  });

  it('bounds returned dependencies with maxDependencies and marks truncation', () => {
    const base = report({
      'src/root.ts': [],
      'src/a.ts': [],
      'src/b.ts': [],
      'src/c.ts': [],
    });
    const head = report({
      'src/root.ts': [],
      'src/a.ts': [local('src/root.ts')],
      'src/b.ts': [local('src/root.ts')],
      'src/c.ts': [local('src/root.ts')],
    });

    expect(
      compareDependencyCruiserTransitiveImpact({
        target: 'src/root.ts',
        base,
        head,
        maxDependencies: 2,
      }),
    ).toMatchObject({
      complete: true,
      truncated: true,
      totalDependencies: 3,
      dependencies: [
        { module: 'src/a.ts', kind: 'direct', chain: ['src/a.ts', 'src/root.ts'] },
        { module: 'src/b.ts', kind: 'direct', chain: ['src/b.ts', 'src/root.ts'] },
      ],
    });
  });

  it('rejects unsafe target paths, invalid output caps, and oversized graph inputs', () => {
    const valid = report({ 'src/root.ts': [] });
    expect(() =>
      compareDependencyCruiserTransitiveImpact({ target: '../root.ts', base: valid, head: valid }),
    ).toThrow('invalid dependency-cruiser transitive impact input');
    expect(() =>
      compareDependencyCruiserTransitiveImpact({
        target: 'src/root.ts',
        base: valid,
        head: valid,
        maxDependencies: 0,
      }),
    ).toThrow('invalid dependency-cruiser transitive impact input');
    expect(() =>
      compareDependencyCruiserTransitiveImpact({
        target: 'src/root.ts',
        base: valid,
        head: valid,
        maxDependencies: 1001,
      }),
    ).toThrow('invalid dependency-cruiser transitive impact input');

    const oversizedFiles = Array.from({ length: 1001 }, (_, i) => `src/m${i}.ts`);
    expect(() =>
      compareDependencyCruiserTransitiveImpact({
        target: 'src/m0.ts',
        base: { repositoryFiles: oversizedFiles, modules: [], extractionComplete: true },
        head: { repositoryFiles: oversizedFiles, modules: [], extractionComplete: true },
      }),
    ).toThrow('invalid dependency-cruiser inventory');
  });
});
