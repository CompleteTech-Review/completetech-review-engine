import { describe, expect, it } from 'vitest';
import {
  compareGoInternalImportBoundaries,
  type GoInternalImportRevision,
} from '../src/go-internal-import-boundary.js';

const revision = (
  records: GoInternalImportRevision['inventory']['packages'],
  sameModulePackagePaths: string[],
  complete = true,
): GoInternalImportRevision => ({
  modulePath: 'example.com/acme',
  inventory: { complete, packages: records },
  sameModulePackagePaths,
});

const compare = (
  beforeRecords: GoInternalImportRevision['inventory']['packages'],
  afterRecords: GoInternalImportRevision['inventory']['packages'],
  paths: string[],
) =>
  compareGoInternalImportBoundaries({
    before: revision(beforeRecords, paths),
    after: revision(afterRecords, paths),
  });

describe('decoded Go internal import boundary', () => {
  it('allows sibling packages in the enclosing parent subtree', () => {
    const paths = [
      'example.com/acme/feature/one',
      'example.com/acme/feature/two',
      'example.com/acme/feature/internal/secret',
    ];
    const records = [
      { importPath: paths[0]!, imports: [paths[2]!] },
      { importPath: paths[1]!, imports: [paths[2]!] },
      { importPath: paths[2]!, imports: [] },
    ];
    expect(compare(records, records, paths)).toMatchObject({ status: 'complete', violations: [] });
  });

  it('finds newly disallowed edges and retains importer, target, and parent boundary', () => {
    const paths = ['example.com/acme/feature/internal/secret', 'example.com/acme/other/client'];
    const before = [
      { importPath: paths[0]!, imports: [] },
      { importPath: paths[1]!, imports: [] },
    ];
    const after = [
      { importPath: paths[0]!, imports: [] },
      { importPath: paths[1]!, imports: [paths[0]!, paths[0]!] },
    ];
    expect(compare(before, after, paths)).toMatchObject({
      status: 'complete',
      evidenceCeiling: 'static_tool',
      violations: [
        {
          status: 'new',
          importer: 'example.com/acme/other/client',
          target: 'example.com/acme/feature/internal/secret',
          boundary: 'example.com/acme/feature',
        },
      ],
    });
  });

  it('matches complete path segments, including a directory named internalize', () => {
    const paths = [
      'example.com/acme/feature/internal/secret',
      'example.com/acme/featurex/client',
      'example.com/acme/feature/internalize/secret',
    ];
    const records = [
      { importPath: paths[0]!, imports: [] },
      { importPath: paths[1]!, imports: [paths[0]!] },
      { importPath: paths[2]!, imports: [] },
    ];
    expect(compare(records, records, paths)).toMatchObject({
      status: 'complete',
      violations: [
        {
          importer: 'example.com/acme/featurex/client',
          target: 'example.com/acme/feature/internal/secret',
          boundary: 'example.com/acme/feature',
        },
      ],
    });
  });

  it('enforces each enclosing boundary for nested internal directories', () => {
    const paths = [
      'example.com/acme/feature/internal/inner/internal/secret',
      'example.com/acme/feature/internal/inner/allowed',
      'example.com/acme/feature/allowed',
    ];
    const records = [
      { importPath: paths[0]!, imports: [] },
      { importPath: paths[1]!, imports: [paths[0]!] },
      { importPath: paths[2]!, imports: [paths[0]!] },
    ];
    const result = compare(records, records, paths);
    expect(result.status === 'complete' && result.violations).toEqual([
      {
        status: 'persistent',
        importer: 'example.com/acme/feature/allowed',
        target: 'example.com/acme/feature/internal/inner/internal/secret',
        boundary: 'example.com/acme/feature/internal/inner',
      },
    ]);
  });

  it('marks existing violations persistent and reports removed edges no longer', () => {
    const paths = ['example.com/acme/a/internal/b', 'example.com/acme/c/client'];
    const before = [
      { importPath: paths[0]!, imports: [] },
      { importPath: paths[1]!, imports: [paths[0]!] },
    ];
    const after = [
      { importPath: paths[0]!, imports: [] },
      { importPath: paths[1]!, imports: [paths[0]!] },
    ];
    expect(compare(before, after, paths)).toMatchObject({
      status: 'complete',
      violations: [{ status: 'persistent' }],
    });
  });

  it('is inconclusive for external or unresolved imports and incomplete listings', () => {
    const paths = ['example.com/acme/a', 'example.com/acme/a/internal/b'];
    const valid = revision(
      [
        { importPath: paths[0]!, imports: [] },
        { importPath: paths[1]!, imports: [] },
      ],
      paths,
    );
    for (const uncertain of [
      revision(
        [
          { importPath: paths[0]!, imports: ['github.com/external/lib'] },
          { importPath: paths[1]!, imports: [] },
        ],
        paths,
      ),
      revision(
        [
          { importPath: paths[0]!, imports: ['alias-that-cannot-be-resolved'] },
          { importPath: paths[1]!, imports: [] },
        ],
        paths,
      ),
      revision(valid.inventory.packages, paths, false),
    ]) {
      expect(compareGoInternalImportBoundaries({ before: valid, after: uncertain }).status).toBe(
        'inconclusive',
      );
    }
  });

  it('requires caller-confirmed same-module package paths and matching module identity', () => {
    const records = [
      { importPath: 'example.com/acme/a', imports: [] },
      { importPath: 'example.com/acme/a/internal/b', imports: [] },
    ];
    const before = revision(
      records,
      records.map((record) => record.importPath),
    );
    expect(
      compareGoInternalImportBoundaries({
        before,
        after: revision(records, ['example.com/acme/a']),
      }).status,
    ).toBe('inconclusive');
    expect(
      compareGoInternalImportBoundaries({
        before,
        after: { ...before, modulePath: 'example.com/other' },
      }).status,
    ).toBe('inconclusive');
  });
});
