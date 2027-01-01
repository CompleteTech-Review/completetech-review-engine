import { describe, expect, it } from 'vitest';
import type { GoImportRevision } from '../src/go-import-graph.js';
import {
  detectGoPackageExternalization,
  GO_PACKAGE_EXTERNALIZATION_VERSION,
} from '../src/go-package-externalization.js';

const revision = (
  packages: GoImportRevision['inventory']['packages'],
  inScope: string[],
  externalDependencies: string[] = [],
  complete = true,
): GoImportRevision => ({ inventory: { complete, packages }, inScope, externalDependencies });

const expectInconclusive = (base: GoImportRevision, head: GoImportRevision) =>
  expect(detectGoPackageExternalization({ base, head })).toEqual({
    status: 'inconclusive',
    validatorVersion: GO_PACKAGE_EXTERNALIZATION_VERSION,
    evidenceCeiling: 'static_tool',
    diagnostics: [{ code: 'inconclusive' }],
  });

describe('detectGoPackageExternalization', () => {
  it('reports retained edges to a target that moved from in-scope to external once per importer', () => {
    const base = revision(
      [
        { importPath: 'example/z', imports: ['example/lib', 'example/lib'] },
        { importPath: 'example/a', imports: ['example/lib'] },
        { importPath: 'example/lib', imports: [] },
        { importPath: 'example/stable', imports: [] },
      ],
      ['example/z', 'example/a', 'example/lib', 'example/stable'],
    );
    const head = revision(
      [
        { importPath: 'example/z', imports: ['example/lib', 'example/lib'] },
        { importPath: 'example/a', imports: ['example/lib'] },
        { importPath: 'example/stable', imports: [] },
      ],
      ['example/z', 'example/a', 'example/stable'],
      ['example/lib'],
    );

    expect(detectGoPackageExternalization({ base, head })).toEqual({
      status: 'complete',
      validatorVersion: GO_PACKAGE_EXTERNALIZATION_VERSION,
      evidenceCeiling: 'static_tool',
      externalizations: [
        {
          importer: 'example/a',
          target: 'example/lib',
          fromScope: 'in_scope',
          toScope: 'external',
        },
        {
          importer: 'example/z',
          target: 'example/lib',
          fromScope: 'in_scope',
          toScope: 'external',
        },
      ],
    });
  });

  it('keeps removed edges, renamed targets, and already external edges out of this finding', () => {
    const base = revision(
      [
        { importPath: 'example/a', imports: ['example/removed', 'example/old', 'example/already'] },
        { importPath: 'example/removed', imports: [] },
        { importPath: 'example/old', imports: [] },
      ],
      ['example/a', 'example/removed', 'example/old'],
      ['example/already'],
    );
    const head = revision(
      [{ importPath: 'example/a', imports: ['example/new', 'example/already'] }],
      ['example/a'],
      ['example/new', 'example/already'],
    );

    const result = detectGoPackageExternalization({ base, head });
    expect(result.status).toBe('complete');
    if (result.status === 'complete') expect(result.externalizations).toEqual([]);
  });

  it('is stable under inventory, scope, import, and duplicate-edge ordering', () => {
    const base = revision(
      [
        { importPath: 'example/a', imports: ['example/y', 'example/x', 'example/x'] },
        { importPath: 'example/b', imports: ['example/x'] },
        { importPath: 'example/x', imports: [] },
        { importPath: 'example/y', imports: [] },
      ],
      ['example/a', 'example/b', 'example/x', 'example/y'],
    );
    const head = revision(
      [
        { importPath: 'example/a', imports: ['example/y', 'example/x', 'example/x'] },
        { importPath: 'example/b', imports: ['example/x'] },
        { importPath: 'example/y', imports: [] },
      ],
      ['example/b', 'example/a', 'example/y'],
      ['example/x'],
    );
    const shuffled = (value: GoImportRevision): GoImportRevision => ({
      inventory: {
        complete: true,
        packages: [...value.inventory.packages].reverse().map((pkg) => ({
          ...pkg,
          imports: [...pkg.imports].reverse(),
        })),
      },
      inScope: [...value.inScope].reverse(),
      externalDependencies: [...value.externalDependencies].reverse(),
    });

    const first = detectGoPackageExternalization({ base, head });
    const second = detectGoPackageExternalization({ base: shuffled(base), head: shuffled(head) });
    expect(first).toEqual(second);
    expect(first.status).toBe('complete');
    if (first.status === 'complete') expect(first.externalizations).toHaveLength(2);
  });

  it('suppresses conclusions when either inventory is incomplete or has listing errors', () => {
    const validBase = revision(
      [
        { importPath: 'example/a', imports: ['example/lib'] },
        { importPath: 'example/lib', imports: [] },
      ],
      ['example/a', 'example/lib'],
    );
    const validHead = revision(
      [{ importPath: 'example/a', imports: ['example/lib'] }],
      ['example/a'],
      ['example/lib'],
    );
    expectInconclusive(
      validBase,
      revision(
        validHead.inventory.packages,
        [...validHead.inScope],
        [...validHead.externalDependencies],
        false,
      ),
    );
    expectInconclusive(
      validBase,
      revision(
        [{ importPath: 'example/a', imports: ['example/lib'], error: 'listing failed' }],
        ['example/a'],
        ['example/lib'],
      ),
    );
  });

  it('suppresses conclusions for missing packages and conflicting scope declarations on either side', () => {
    const valid = revision(
      [
        { importPath: 'example/a', imports: ['example/lib'] },
        { importPath: 'example/lib', imports: [] },
      ],
      ['example/a', 'example/lib'],
    );
    expectInconclusive(
      valid,
      revision([{ importPath: 'example/a', imports: ['example/lib'] }], ['example/a']),
    );
    expectInconclusive(valid, revision(valid.inventory.packages, ['example/a', 'example/missing']));
    expectInconclusive(
      valid,
      revision(valid.inventory.packages, ['example/a', 'example/lib'], ['example/lib']),
    );
    expectInconclusive(
      revision(valid.inventory.packages, ['example/a', 'example/lib'], ['example/lib']),
      valid,
    );
  });
});
