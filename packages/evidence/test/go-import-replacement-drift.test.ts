import { describe, expect, it } from 'vitest';
import {
  detectGoImportReplacementDrift,
  type GoImportReplacementEdge,
  type GoImportReplacementInventory,
} from '../src/go-import-replacement-drift.js';

const profile = {
  targetOS: 'linux',
  architecture: 'amd64',
  buildTags: ['feature'],
  importScope: 'production' as const,
};
const edge = (
  importingPackage: string,
  packagePath: string,
  originalModule = { path: 'example.com/shared', version: 'v1.0.0' },
  replacement: GoImportReplacementEdge['replacement'] = null,
): GoImportReplacementEdge => ({
  profile,
  importingPackage,
  packagePath,
  originalModule,
  replacement,
});
const inventory = (edges: GoImportReplacementEdge[]): GoImportReplacementInventory => ({
  complete: true,
  edges,
});

describe('detectGoImportReplacementDrift', () => {
  it('reports changed replacement targets with before and after resolved identities', () => {
    const result = detectGoImportReplacementDrift({
      before: inventory([
        edge('example.com/app', 'example.com/shared/api', undefined, {
          path: 'fork.example/shared',
          version: 'v1.0.0',
        }),
      ]),
      after: inventory([
        edge('example.com/app', 'example.com/shared/api', undefined, {
          path: 'fork.example/shared',
          version: 'v2.0.0',
        }),
      ]),
    });
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.drifts).toEqual([
      {
        profile,
        importingPackage: 'example.com/app',
        packagePath: 'example.com/shared/api',
        originalModule: { path: 'example.com/shared', version: 'v1.0.0' },
        beforeReplacement: { path: 'fork.example/shared', version: 'v1.0.0' },
        afterReplacement: { path: 'fork.example/shared', version: 'v2.0.0' },
        beforeResolvedModule: { path: 'fork.example/shared', version: 'v1.0.0' },
        afterResolvedModule: { path: 'fork.example/shared', version: 'v2.0.0' },
      },
    ]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('distinguishes a replacement being added or removed and ignores ordinary version updates', () => {
    const baseOriginal = { path: 'example.com/shared', version: 'v1.0.0' };
    const updatedOriginal = { path: 'example.com/shared', version: 'v1.1.0' };
    const result = detectGoImportReplacementDrift({
      before: inventory([
        edge('example.com/add', 'example.com/shared/a', baseOriginal),
        edge('example.com/remove', 'example.com/shared/b', baseOriginal, {
          path: 'fork.example/shared',
          version: 'v1.0.0',
        }),
        edge('example.com/version', 'example.com/shared/c', baseOriginal),
      ]),
      after: inventory([
        edge('example.com/add', 'example.com/shared/a', baseOriginal, {
          path: 'fork.example/shared',
          version: 'v1.0.0',
        }),
        edge('example.com/remove', 'example.com/shared/b', baseOriginal),
        edge('example.com/version', 'example.com/shared/c', updatedOriginal),
      ]),
    });
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(
      result.drifts.map((item) => [
        item.importingPackage,
        item.beforeResolvedModule,
        item.afterResolvedModule,
      ]),
    ).toEqual([
      ['example.com/add', baseOriginal, { path: 'fork.example/shared', version: 'v1.0.0' }],
      ['example.com/remove', { path: 'fork.example/shared', version: 'v1.0.0' }, baseOriginal],
    ]);
  });

  it('matches exact profile and package path while keeping importers and nested modules distinct', () => {
    const before = inventory([
      edge('example.com/app/one', 'example.com/shared/pkg', undefined, {
        path: 'fork.example/shared',
        version: 'v1.0.0',
      }),
      edge('example.com/app/two', 'example.com/shared/pkg', undefined, {
        path: 'fork.example/shared',
        version: 'v1.0.0',
      }),
      edge(
        'example.com/app/one',
        'example.com/shared/pkg/sub',
        { path: 'example.com/shared/pkg', version: 'v1.0.0' },
        { path: 'fork.example/nested', version: 'v1.0.0' },
      ),
    ]);
    const after = inventory([
      edge('example.com/app/one', 'example.com/shared/pkg', undefined, {
        path: 'fork.example/shared',
        version: 'v2.0.0',
      }),
      edge('example.com/app/two', 'example.com/shared/pkg', undefined, {
        path: 'fork.example/shared',
        version: 'v1.0.0',
      }),
      edge(
        'example.com/app/one',
        'example.com/shared/pkg/sub',
        { path: 'example.com/shared/pkg', version: 'v1.0.0' },
        { path: 'fork.example/nested', version: 'v2.0.0' },
      ),
      {
        ...edge('example.com/app/one', 'example.com/shared/pkg', undefined, {
          path: 'fork.example/shared',
          version: 'v3.0.0',
        }),
        profile: { ...profile, targetOS: 'darwin' },
      },
      {
        ...edge('example.com/app/one', 'example.com/shared/pkg', undefined, {
          path: 'fork.example/shared',
          version: 'v3.0.0',
        }),
        profile: { ...profile, importScope: 'includes-tests' },
      },
    ]);
    const result = detectGoImportReplacementDrift({ before, after });
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.drifts.map((item) => [item.importingPackage, item.packagePath])).toEqual([
      ['example.com/app/one', 'example.com/shared/pkg'],
      ['example.com/app/one', 'example.com/shared/pkg/sub'],
    ]);
  });

  it('keeps test-only profile edges separate and sorts deterministically', () => {
    const testEdge = {
      ...edge('example.com/app', 'example.com/shared/testutil', undefined, {
        path: 'fork.example/testutil',
        version: 'v2.0.0',
      }),
      profile: { ...profile, importScope: 'includes-tests' as const },
    };
    const before = inventory([
      testEdge,
      edge('example.com/app', 'example.com/shared/z', undefined, {
        path: 'fork.example/z',
        version: 'v1.0.0',
      }),
      edge('example.com/app', 'example.com/shared/a', undefined, {
        path: 'fork.example/a',
        version: 'v1.0.0',
      }),
    ]);
    const after = inventory([
      { ...testEdge, replacement: { path: 'fork.example/testutil', version: 'v3.0.0' } },
      edge('example.com/app', 'example.com/shared/z', undefined, {
        path: 'fork.example/z',
        version: 'v2.0.0',
      }),
      edge('example.com/app', 'example.com/shared/a', undefined, {
        path: 'fork.example/a',
        version: 'v2.0.0',
      }),
    ]);
    const first = detectGoImportReplacementDrift({ before, after });
    const second = detectGoImportReplacementDrift({
      before: inventory([...before.edges].reverse()),
      after: inventory([...after.edges].reverse()),
    });
    expect(first).toEqual(second);
    expect(first.status === 'complete' && first.drifts.map((item) => item.packagePath)).toEqual([
      'example.com/shared/testutil',
      'example.com/shared/a',
      'example.com/shared/z',
    ]);
  });

  it('is inconclusive for incomplete inventories, missing identities, and duplicate edge keys', () => {
    const valid = inventory([edge('example.com/app', 'example.com/shared/pkg')]);
    const malformed = inventory([
      {
        ...edge('example.com/app', 'example.com/shared/pkg'),
        replacement: { path: '', version: 'v1' },
      },
    ]);
    const duplicate = inventory([
      edge('example.com/app', 'example.com/shared/pkg'),
      edge('example.com/app', 'example.com/shared/pkg'),
    ]);
    for (const candidate of [
      { ...valid, complete: false },
      malformed,
      duplicate,
      inventory([
        {
          ...edge('example.com/app', 'example.com/shared/pkg'),
          originalModule: undefined as never,
        },
      ]),
    ]) {
      expect(detectGoImportReplacementDrift({ before: valid, after: candidate }).status).toBe(
        'inconclusive',
      );
    }
  });
});
