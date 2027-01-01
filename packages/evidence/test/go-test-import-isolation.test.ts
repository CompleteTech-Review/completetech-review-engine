import { describe, expect, it } from 'vitest';
import {
  compareGoTestImportIsolation,
  GO_TEST_IMPORT_ISOLATION_VERSION,
  type GoTestImportRevision,
} from '../src/go-test-import-isolation.js';

const revision = (
  packages: GoTestImportRevision['inventory']['packages'],
  inScope: string[],
  externalDependencies: string[] = [],
  complete = true,
): GoTestImportRevision => ({
  inventory: { complete, packages },
  inScope,
  externalDependencies,
});

const inconclusive = {
  status: 'inconclusive',
  validatorVersion: GO_TEST_IMPORT_ISOLATION_VERSION,
  diagnostics: [{ code: 'inconclusive' }],
  evidenceCeiling: 'static_tool',
} as const;

describe('Go test import isolation', () => {
  it('separates internal and external test imports from production imports', () => {
    const base = revision(
      [
        { importPath: 'example/a', imports: ['example/b'], testImports: [], xTestImports: [] },
        { importPath: 'example/b', imports: [], testImports: [], xTestImports: [] },
        { importPath: 'example/helper', imports: [], testImports: [], xTestImports: [] },
      ],
      ['example/a', 'example/b', 'example/helper'],
    );
    const head = revision(
      [
        {
          importPath: 'example/a',
          imports: ['example/b'],
          testImports: ['example/helper'],
          xTestImports: ['example/b'],
        },
        { importPath: 'example/b', imports: [], testImports: [], xTestImports: [] },
        { importPath: 'example/helper', imports: [], testImports: [], xTestImports: [] },
      ],
      ['example/a', 'example/b', 'example/helper'],
    );

    const result = compareGoTestImportIsolation({ base, head });
    expect(result).toEqual({
      status: 'complete',
      validatorVersion: GO_TEST_IMPORT_ISOLATION_VERSION,
      evidenceCeiling: 'static_tool',
      productionCycles: [],
      testOnlyEdges: [
        {
          package: 'example/a',
          source: 'example/a',
          kind: 'internal_test',
          target: 'example/helper',
          status: 'new',
        },
      ],
      gainedTestOnlyEdges: [
        {
          package: 'example/a',
          source: 'example/a',
          kind: 'internal_test',
          target: 'example/helper',
          status: 'new',
        },
      ],
    });
  });

  it('keeps external test packages distinct so importing the package under test creates no false self-cycle', () => {
    const state = revision(
      [
        {
          importPath: 'example/pkg',
          imports: [],
          testImports: [],
          xTestImports: ['example/pkg'],
        },
      ],
      ['example/pkg'],
    );

    const result = compareGoTestImportIsolation({ base: state, head: state });
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;

    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.productionCycles).toEqual([]);
    expect(result.testOnlyEdges).toEqual([
      {
        package: 'example/pkg',
        source: 'example/pkg_test',
        kind: 'external_test',
        target: 'example/pkg',
        status: 'existing',
      },
    ]);
    expect(result.gainedTestOnlyEdges).toEqual([]);
  });

  it('reports a new production cycle when a test-only dependency moves into production imports', () => {
    const base = revision(
      [
        { importPath: 'example/a', imports: ['example/b'], testImports: [], xTestImports: [] },
        {
          importPath: 'example/b',
          imports: [],
          testImports: ['example/a'],
          xTestImports: [],
        },
      ],
      ['example/a', 'example/b'],
    );
    const head = revision(
      [
        { importPath: 'example/a', imports: ['example/b'], testImports: [], xTestImports: [] },
        {
          importPath: 'example/b',
          imports: ['example/a'],
          testImports: ['example/a'],
          xTestImports: [],
        },
      ],
      ['example/a', 'example/b'],
    );

    const result = compareGoTestImportIsolation({ base, head });
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;

    expect(result.productionCycles).toEqual([
      {
        status: 'new',
        modules: ['example/a', 'example/b'],
        witness: ['example/a', 'example/b', 'example/a'],
      },
    ]);
    expect(result.testOnlyEdges).toEqual([]);
    expect(result.gainedTestOnlyEdges).toEqual([]);
  });

  it('does not let test-only back-edges trigger production cycles', () => {
    const state = revision(
      [
        { importPath: 'example/a', imports: ['example/b'], testImports: [], xTestImports: [] },
        {
          importPath: 'example/b',
          imports: [],
          testImports: ['example/a'],
          xTestImports: ['example/a'],
        },
      ],
      ['example/a', 'example/b'],
    );

    const result = compareGoTestImportIsolation({ base: state, head: state });
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;

    expect(result.productionCycles).toEqual([]);
    expect(result.testOnlyEdges).toEqual([
      {
        package: 'example/b',
        source: 'example/b_test',
        kind: 'external_test',
        target: 'example/a',
        status: 'existing',
      },
      {
        package: 'example/b',
        source: 'example/b',
        kind: 'internal_test',
        target: 'example/a',
        status: 'existing',
      },
    ]);
    expect(result.gainedTestOnlyEdges).toEqual([]);
  });

  it('handles overlapping imports across production, internal test, and external test lists', () => {
    const base = revision(
      [
        {
          importPath: 'example/a',
          imports: ['example/prod'],
          testImports: ['example/prod'],
          xTestImports: ['example/prod'],
        },
        { importPath: 'example/prod', imports: [], testImports: [], xTestImports: [] },
        { importPath: 'example/shared-test', imports: [], testImports: [], xTestImports: [] },
      ],
      ['example/a', 'example/prod', 'example/shared-test'],
    );
    const head = revision(
      [
        {
          importPath: 'example/a',
          imports: ['example/prod'],
          testImports: ['example/prod', 'example/shared-test', 'example/shared-test'],
          xTestImports: ['example/prod', 'example/shared-test'],
        },
        { importPath: 'example/prod', imports: [], testImports: [], xTestImports: [] },
        { importPath: 'example/shared-test', imports: [], testImports: [], xTestImports: [] },
      ],
      ['example/a', 'example/prod', 'example/shared-test'],
    );

    const result = compareGoTestImportIsolation({ base, head });
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;

    expect(result.gainedTestOnlyEdges).toEqual([
      {
        package: 'example/a',
        source: 'example/a_test',
        kind: 'external_test',
        target: 'example/shared-test',
        status: 'new',
      },
      {
        package: 'example/a',
        source: 'example/a',
        kind: 'internal_test',
        target: 'example/shared-test',
        status: 'new',
      },
    ]);
    expect(result.testOnlyEdges).toEqual(result.gainedTestOnlyEdges);
  });

  it('keeps identical short package names distinct across separate modules', () => {
    const base = revision(
      [
        { importPath: 'example.com/mod-a/store', imports: [], testImports: [], xTestImports: [] },
        { importPath: 'example.com/mod-b/store', imports: [], testImports: [], xTestImports: [] },
        { importPath: 'example.com/mod-a/fake', imports: [], testImports: [], xTestImports: [] },
        { importPath: 'example.com/mod-b/fake', imports: [], testImports: [], xTestImports: [] },
      ],
      [
        'example.com/mod-a/store',
        'example.com/mod-b/store',
        'example.com/mod-a/fake',
        'example.com/mod-b/fake',
      ],
    );
    const head = revision(
      [
        {
          importPath: 'example.com/mod-a/store',
          imports: [],
          testImports: ['example.com/mod-a/fake'],
          xTestImports: ['example.com/mod-a/store'],
        },
        {
          importPath: 'example.com/mod-b/store',
          imports: [],
          testImports: ['example.com/mod-b/fake'],
          xTestImports: ['example.com/mod-b/store'],
        },
        { importPath: 'example.com/mod-a/fake', imports: [], testImports: [], xTestImports: [] },
        { importPath: 'example.com/mod-b/fake', imports: [], testImports: [], xTestImports: [] },
      ],
      [
        'example.com/mod-a/store',
        'example.com/mod-b/store',
        'example.com/mod-a/fake',
        'example.com/mod-b/fake',
      ],
    );

    const result = compareGoTestImportIsolation({ base, head });
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;

    expect(result.productionCycles).toEqual([]);
    expect(result.gainedTestOnlyEdges).toEqual([
      {
        package: 'example.com/mod-a/store',
        source: 'example.com/mod-a/store_test',
        kind: 'external_test',
        target: 'example.com/mod-a/store',
        status: 'new',
      },
      {
        package: 'example.com/mod-a/store',
        source: 'example.com/mod-a/store',
        kind: 'internal_test',
        target: 'example.com/mod-a/fake',
        status: 'new',
      },
      {
        package: 'example.com/mod-b/store',
        source: 'example.com/mod-b/store_test',
        kind: 'external_test',
        target: 'example.com/mod-b/store',
        status: 'new',
      },
      {
        package: 'example.com/mod-b/store',
        source: 'example.com/mod-b/store',
        kind: 'internal_test',
        target: 'example.com/mod-b/fake',
        status: 'new',
      },
    ]);
  });

  it('excludes known external dependencies and ignores out-of-scope packages', () => {
    const base = revision(
      [
        {
          importPath: 'example/a',
          imports: ['github.com/ext/prod'],
          testImports: ['github.com/ext/test'],
          xTestImports: ['github.com/ext/xtest'],
        },
        {
          importPath: 'example/outside',
          imports: [],
          testImports: ['example/a'],
          xTestImports: ['example/unlisted'],
        },
      ],
      ['example/a'],
      ['github.com/ext/prod', 'github.com/ext/test', 'github.com/ext/xtest'],
    );
    const head = revision(
      [
        {
          importPath: 'example/a',
          imports: ['github.com/ext/prod'],
          testImports: ['github.com/ext/test'],
          xTestImports: ['github.com/ext/xtest'],
        },
        {
          importPath: 'example/outside',
          imports: [],
          testImports: ['example/a'],
          xTestImports: ['example/unlisted'],
        },
      ],
      ['example/a'],
      ['github.com/ext/prod', 'github.com/ext/test', 'github.com/ext/xtest'],
    );

    const result = compareGoTestImportIsolation({ base, head });
    expect(result).toEqual({
      status: 'complete',
      validatorVersion: GO_TEST_IMPORT_ISOLATION_VERSION,
      evidenceCeiling: 'static_tool',
      productionCycles: [],
      testOnlyEdges: [],
      gainedTestOnlyEdges: [],
    });
  });

  it('is inconclusive for package errors, incomplete listings, and unresolved test imports', () => {
    const valid = revision(
      [{ importPath: 'example/a', imports: [], testImports: [], xTestImports: [] }],
      ['example/a'],
    );

    const candidates: GoTestImportRevision[] = [
      revision(
        [{ importPath: 'example/a', imports: [], testImports: [], xTestImports: [] }],
        ['example/a'],
        [],
        false,
      ),
      revision(
        [
          {
            importPath: 'example/a',
            imports: [],
            testImports: [],
            xTestImports: [],
            error: 'package failed to load',
          },
        ],
        ['example/a'],
      ),
      revision(
        [
          {
            importPath: 'example/a',
            imports: [],
            testImports: ['example/missing'],
            xTestImports: [],
          },
        ],
        ['example/a'],
      ),
      revision(
        [
          {
            importPath: 'example/a',
            imports: [],
            testImports: [],
            xTestImports: ['example/missing'],
          },
        ],
        ['example/a'],
      ),
      revision([], ['example/a']),
      revision(
        [{ importPath: 'example/a', imports: [], testImports: [], xTestImports: [] }],
        ['example/a'],
        ['example/a'],
      ),
    ];

    for (const candidate of candidates) {
      expect(compareGoTestImportIsolation({ base: valid, head: candidate })).toEqual(inconclusive);
      expect(compareGoTestImportIsolation({ base: candidate, head: valid })).toEqual(inconclusive);
    }
  });

  it('is inconclusive when package counts or combined imports exceed bounds', () => {
    const valid = revision(
      [{ importPath: 'example/a', imports: [], testImports: [], xTestImports: [] }],
      ['example/a'],
    );

    const tooManyPackages = Array.from({ length: 1001 }, (_, i) => ({
      importPath: `example/p${i}`,
      imports: [],
      testImports: [],
      xTestImports: [],
    }));
    expect(
      compareGoTestImportIsolation({
        base: valid,
        head: revision(tooManyPackages, []),
      }),
    ).toEqual(inconclusive);

    const tooManyImports = revision(
      [
        {
          importPath: 'example/a',
          imports: Array.from({ length: 4000 }, (_, i) => `ext/p${i}`),
          testImports: Array.from({ length: 4000 }, (_, i) => `ext/t${i}`),
          xTestImports: Array.from({ length: 2001 }, (_, i) => `ext/x${i}`),
        },
      ],
      ['example/a'],
      [],
    );
    expect(compareGoTestImportIsolation({ base: valid, head: tooManyImports })).toEqual(
      inconclusive,
    );
  });

  it('rejects malformed test import lists and invalid paths', () => {
    const valid = revision(
      [{ importPath: 'example/a', imports: [], testImports: [], xTestImports: [] }],
      ['example/a'],
    );
    const malformed = {
      inventory: {
        complete: true,
        packages: [
          {
            importPath: 'example/a',
            imports: [],
            testImports: 'example/b' as unknown as readonly string[],
            xTestImports: [],
          },
        ],
      },
      inScope: ['example/a'],
      externalDependencies: [],
    };
    const badPath = revision(
      [
        {
          importPath: 'example/a',
          imports: [],
          testImports: ['example/../escape'],
          xTestImports: [],
        },
      ],
      ['example/a'],
    );
    expect(compareGoTestImportIsolation({ base: valid, head: malformed })).toEqual(inconclusive);
    expect(compareGoTestImportIsolation({ base: valid, head: badPath })).toEqual(inconclusive);
  });

  it('is deterministic under shuffled package records, scope, externals, and import lists', () => {
    const base = revision(
      [
        {
          importPath: 'example/a',
          imports: ['example/b'],
          testImports: ['example/c'],
          xTestImports: ['example/a'],
        },
        { importPath: 'example/b', imports: [], testImports: [], xTestImports: [] },
        { importPath: 'example/c', imports: [], testImports: [], xTestImports: [] },
        { importPath: 'example/d', imports: [], testImports: [], xTestImports: [] },
      ],
      ['example/a', 'example/b', 'example/c', 'example/d'],
      ['ext/one', 'ext/two'],
    );
    const head = revision(
      [
        {
          importPath: 'example/a',
          imports: ['example/b'],
          testImports: ['example/c', 'example/d'],
          xTestImports: ['example/a', 'example/d'],
        },
        { importPath: 'example/b', imports: [], testImports: ['example/a'], xTestImports: [] },
        { importPath: 'example/c', imports: [], testImports: [], xTestImports: [] },
        { importPath: 'example/d', imports: [], testImports: [], xTestImports: [] },
      ],
      ['example/a', 'example/b', 'example/c', 'example/d'],
      ['ext/one', 'ext/two'],
    );

    const shuffle = (rev: GoTestImportRevision): GoTestImportRevision =>
      revision(
        [...rev.inventory.packages].reverse().map((pkg) => ({
          ...pkg,
          imports: [...pkg.imports].reverse(),
          testImports: [...pkg.testImports].reverse(),
          xTestImports: [...pkg.xTestImports].reverse(),
        })),
        [...rev.inScope].reverse(),
        [...rev.externalDependencies].reverse(),
      );

    expect(compareGoTestImportIsolation({ base, head })).toEqual(
      compareGoTestImportIsolation({ base: shuffle(base), head: shuffle(head) }),
    );
  });
});
