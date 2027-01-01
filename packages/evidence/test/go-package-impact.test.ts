import { describe, expect, it } from 'vitest';
import { compareGoPackageImpact } from '../src/go-package-impact.js';
import type { GoImportRevision } from '../src/go-import-graph.js';

const revision = (
  packages: GoImportRevision['inventory']['packages'],
  inScope: readonly string[],
  externalDependencies: readonly string[] = [],
  complete = true,
): GoImportRevision => ({
  inventory: { complete, packages },
  inScope,
  externalDependencies,
});

const packageRecord = (importPath: string, imports: string[] = []) => ({ importPath, imports });

describe('decoded Go package impact adapter', () => {
  it('reports direct and transitive importers newly reaching the explicit target', () => {
    const result = compareGoPackageImpact({
      target: 'example/target',
      base: revision(
        [
          packageRecord('example/target'),
          packageRecord('example/direct'),
          packageRecord('example/indirect', ['example/direct']),
          packageRecord('example/unchanged', ['example/target']),
        ],
        ['example/target', 'example/direct', 'example/indirect', 'example/unchanged'],
      ),
      head: revision(
        [
          packageRecord('example/target'),
          packageRecord('example/direct', ['example/target']),
          packageRecord('example/indirect', ['example/direct']),
          packageRecord('example/unchanged', ['example/target']),
        ],
        ['example/target', 'example/direct', 'example/indirect', 'example/unchanged'],
      ),
    });
    expect(result).toMatchObject({ status: 'complete', target: 'example/target' });
    expect(result.status === 'complete' && result.dependencies).toEqual([
      { module: 'example/direct', kind: 'direct', chain: ['example/direct', 'example/target'] },
      {
        module: 'example/indirect',
        kind: 'indirect',
        chain: ['example/indirect', 'example/direct', 'example/target'],
      },
    ]);
  });

  it('chooses deterministic shortest witnesses in a diamond and handles cycles', () => {
    const base = revision(
      [
        packageRecord('example/target'),
        packageRecord('example/a'),
        packageRecord('example/b'),
        packageRecord('example/caller'),
      ],
      ['example/target', 'example/a', 'example/b', 'example/caller'],
    );
    const head = revision(
      [
        packageRecord('example/target'),
        packageRecord('example/a', ['example/target']),
        packageRecord('example/b', ['example/target']),
        packageRecord('example/caller', ['example/b', 'example/a']),
      ],
      ['example/target', 'example/a', 'example/b', 'example/caller'],
    );
    const result = compareGoPackageImpact({ target: 'example/target', base, head });
    expect(result.status === 'complete' && result.dependencies).toContainEqual({
      module: 'example/caller',
      kind: 'indirect',
      chain: ['example/caller', 'example/a', 'example/target'],
    });

    const cyclicHead = revision(
      [
        packageRecord('example/target', ['example/a']),
        packageRecord('example/a', ['example/target', 'example/b']),
        packageRecord('example/b', ['example/a']),
      ],
      ['example/target', 'example/a', 'example/b'],
    );
    const cyclicBase = revision(
      [packageRecord('example/target'), packageRecord('example/a'), packageRecord('example/b')],
      ['example/target', 'example/a', 'example/b'],
    );
    const cyclic = compareGoPackageImpact({
      target: 'example/target',
      base: cyclicBase,
      head: cyclicHead,
    });
    expect(cyclic.status === 'complete' && cyclic.dependencies).toEqual([
      { module: 'example/a', kind: 'direct', chain: ['example/a', 'example/target'] },
      {
        module: 'example/b',
        kind: 'indirect',
        chain: ['example/b', 'example/a', 'example/target'],
      },
    ]);
  });

  it('omits removed edges and independently excludes each revision external dependencies and out-of-scope rows', () => {
    const base = revision(
      [
        packageRecord('example/target'),
        packageRecord('example/caller', ['example/target', 'example/ext-base']),
        packageRecord('example/ext-base'),
        packageRecord('example/outside', ['example/target']),
      ],
      ['example/target', 'example/caller'],
      ['example/ext-base'],
    );
    const head = revision(
      [
        packageRecord('example/target'),
        packageRecord('example/caller', ['example/ext-head']),
        packageRecord('example/ext-head'),
        packageRecord('example/outside', ['example/target']),
      ],
      ['example/target', 'example/caller'],
      ['example/ext-head'],
    );
    const result = compareGoPackageImpact({ target: 'example/target', base, head });
    expect(result.status === 'complete' && result.dependencies).toEqual([]);
  });

  it('is stable for shuffled observations and is inconclusive for partial or unresolved inventories and errors', () => {
    const base = revision(
      [packageRecord('example/target'), packageRecord('example/a'), packageRecord('example/b')],
      ['example/target', 'example/a', 'example/b'],
    );
    const head = revision(
      [
        packageRecord('example/target'),
        packageRecord('example/a', ['example/target']),
        packageRecord('example/b', ['example/a']),
      ],
      ['example/target', 'example/a', 'example/b'],
    );
    const expected = compareGoPackageImpact({ target: 'example/target', base, head });
    const shuffled = (value: GoImportRevision): GoImportRevision => ({
      ...value,
      inventory: {
        ...value.inventory,
        packages: [...value.inventory.packages].reverse().map((item) => ({
          ...item,
          imports: [...item.imports].reverse(),
        })),
      },
      inScope: [...value.inScope].reverse(),
    });
    expect(
      compareGoPackageImpact({
        target: 'example/target',
        base: shuffled(base),
        head: shuffled(head),
      }),
    ).toEqual(expected);

    const invalid = [
      revision(head.inventory.packages, head.inScope, [], false),
      revision(
        [packageRecord('example/target'), packageRecord('example/a', ['example/missing'])],
        ['example/target', 'example/a'],
      ),
      revision(
        [
          packageRecord('example/target'),
          packageRecord('example/a', ['example/outside']),
          packageRecord('example/outside'),
        ],
        ['example/target', 'example/a'],
      ),
      revision(
        [packageRecord('example/target'), { ...packageRecord('example/a'), error: 'load failed' }],
        ['example/target', 'example/a'],
      ),
    ];
    for (const candidate of invalid)
      expect(
        compareGoPackageImpact({ target: 'example/target', base, head: candidate }).status,
      ).toBe('inconclusive');
  });
});
