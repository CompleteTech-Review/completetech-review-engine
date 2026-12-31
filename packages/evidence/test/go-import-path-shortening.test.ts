import { describe, expect, it } from 'vitest';
import type { GoImportRevision } from '../src/go-import-graph.js';
import {
  GO_IMPORT_PATH_SHORTENING_VERSION,
  detectGoImportPathShortening,
  type GoImportBuildProfile,
} from '../src/go-import-path-shortening.js';

const revision = (
  packages: GoImportRevision['inventory']['packages'],
  inScope: string[],
  externalDependencies: string[] = [],
): GoImportRevision => ({
  inventory: { complete: true, packages },
  inScope,
  externalDependencies,
});

const productionProfile: GoImportBuildProfile = {
  targetOS: 'linux',
  architecture: 'amd64',
  buildTags: [],
  importScope: 'production',
};

const testScopeProfile: GoImportBuildProfile = {
  targetOS: 'linux',
  architecture: 'amd64',
  buildTags: [],
  importScope: 'includes-tests',
};

describe('detectGoImportPathShortening', () => {
  it('identifies a new direct dependency that bypasses an intermediate package', () => {
    const result = detectGoImportPathShortening({
      base: revision(
        [
          { importPath: 'example/a', imports: ['example/b'] },
          { importPath: 'example/b', imports: ['example/c'] },
          { importPath: 'example/c', imports: [] },
        ],
        ['example/a', 'example/b', 'example/c'],
      ),
      head: revision(
        [
          { importPath: 'example/a', imports: ['example/b', 'example/c'] },
          { importPath: 'example/b', imports: ['example/c'] },
          { importPath: 'example/c', imports: [] },
        ],
        ['example/a', 'example/b', 'example/c'],
      ),
      baseProfile: productionProfile,
      headProfile: productionProfile,
      scopeConfirmed: true,
    });

    expect(result).toEqual({
      status: 'complete',
      validatorVersion: GO_IMPORT_PATH_SHORTENING_VERSION,
      evidenceCeiling: 'static_tool',
      profile: productionProfile,
      shortenings: [
        {
          edge: { from: 'example/a', to: 'example/c' },
          priorWitness: ['example/a', 'example/b', 'example/c'],
          hopCount: 2,
          intermediates: ['example/b'],
        },
      ],
      truncated: false,
    });
  });

  it('breaks ties deterministically on a diamond graph regardless of input order', () => {
    const basePackages = [
      { importPath: 'example/a', imports: ['example/c', 'example/b'] },
      { importPath: 'example/c', imports: ['example/d'] },
      { importPath: 'example/b', imports: ['example/d'] },
      { importPath: 'example/d', imports: [] },
    ];
    const headPackages = [
      { importPath: 'example/a', imports: ['example/d', 'example/c', 'example/b'] },
      { importPath: 'example/c', imports: ['example/d'] },
      { importPath: 'example/b', imports: ['example/d'] },
      { importPath: 'example/d', imports: [] },
    ];

    const result = detectGoImportPathShortening({
      base: revision(basePackages, ['example/d', 'example/c', 'example/b', 'example/a']),
      head: revision(headPackages, ['example/a', 'example/b', 'example/c', 'example/d']),
      baseProfile: { ...productionProfile, buildTags: ['z_tag', 'a_tag', 'a_tag'] },
      headProfile: { ...productionProfile, buildTags: ['a_tag', 'z_tag'] },
      scopeConfirmed: true,
    });

    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.profile.buildTags).toEqual(['a_tag', 'z_tag']);
    expect(result.shortenings).toEqual([
      {
        edge: { from: 'example/a', to: 'example/d' },
        priorWitness: ['example/a', 'example/b', 'example/d'],
        hopCount: 2,
        intermediates: ['example/b'],
      },
    ]);
  });

  it('selects the lexicographically smallest shortest witness across multi-hop paths', () => {
    const result = detectGoImportPathShortening({
      base: revision(
        [
          { importPath: 'example/a', imports: ['example/c', 'example/b'] },
          { importPath: 'example/b', imports: ['example/z'] },
          { importPath: 'example/c', imports: ['example/d'] },
          { importPath: 'example/z', imports: ['example/e'] },
          { importPath: 'example/d', imports: ['example/e'] },
          { importPath: 'example/e', imports: [] },
        ],
        ['example/a', 'example/b', 'example/c', 'example/d', 'example/e', 'example/z'],
      ),
      head: revision(
        [
          { importPath: 'example/a', imports: ['example/b', 'example/c', 'example/e'] },
          { importPath: 'example/b', imports: ['example/z'] },
          { importPath: 'example/c', imports: ['example/d'] },
          { importPath: 'example/z', imports: ['example/e'] },
          { importPath: 'example/d', imports: ['example/e'] },
          { importPath: 'example/e', imports: [] },
        ],
        ['example/a', 'example/b', 'example/c', 'example/d', 'example/e', 'example/z'],
      ),
      baseProfile: productionProfile,
      headProfile: productionProfile,
      scopeConfirmed: true,
    });

    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.shortenings).toEqual([
      {
        edge: { from: 'example/a', to: 'example/e' },
        priorWitness: ['example/a', 'example/b', 'example/z', 'example/e'],
        hopCount: 3,
        intermediates: ['example/b', 'example/z'],
      },
    ]);
  });

  it('ignores disconnected packages that gain a new edge', () => {
    const result = detectGoImportPathShortening({
      base: revision(
        [
          { importPath: 'example/a', imports: [] },
          { importPath: 'example/b', imports: [] },
        ],
        ['example/a', 'example/b'],
      ),
      head: revision(
        [
          { importPath: 'example/a', imports: ['example/b'] },
          { importPath: 'example/b', imports: [] },
        ],
        ['example/a', 'example/b'],
      ),
      baseProfile: productionProfile,
      headProfile: productionProfile,
      scopeConfirmed: true,
    });

    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.shortenings).toEqual([]);
  });

  it('ignores a preexisting direct edge even when an indirect path also exists', () => {
    const graph = revision(
      [
        { importPath: 'example/a', imports: ['example/b', 'example/c'] },
        { importPath: 'example/b', imports: ['example/c'] },
        { importPath: 'example/c', imports: [] },
      ],
      ['example/a', 'example/b', 'example/c'],
    );
    const result = detectGoImportPathShortening({
      base: graph,
      head: graph,
      baseProfile: productionProfile,
      headProfile: productionProfile,
      scopeConfirmed: true,
    });

    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.shortenings).toEqual([]);
  });

  it('returns inconclusive when scope is unconfirmed', () => {
    const graph = revision([{ importPath: 'example/a', imports: [] }], ['example/a']);
    expect(
      detectGoImportPathShortening({
        base: graph,
        head: graph,
        baseProfile: productionProfile,
        headProfile: productionProfile,
        scopeConfirmed: false,
      }),
    ).toEqual({
      status: 'inconclusive',
      validatorVersion: GO_IMPORT_PATH_SHORTENING_VERSION,
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'unconfirmed-scope' }],
    });
  });

  it('returns inconclusive on build or import profile mismatch', () => {
    const graph = revision([{ importPath: 'example/a', imports: [] }], ['example/a']);
    const mismatches: GoImportBuildProfile[] = [
      { ...productionProfile, targetOS: 'darwin' },
      { ...productionProfile, architecture: 'arm64' },
      { ...productionProfile, buildTags: ['integration'] },
      testScopeProfile,
    ];

    for (const headProfile of mismatches) {
      expect(
        detectGoImportPathShortening({
          base: graph,
          head: graph,
          baseProfile: productionProfile,
          headProfile,
          scopeConfirmed: true,
        }),
      ).toEqual({
        status: 'inconclusive',
        validatorVersion: GO_IMPORT_PATH_SHORTENING_VERSION,
        evidenceCeiling: 'static_tool',
        diagnostics: [{ code: 'profile-mismatch' }],
      });
    }
  });

  it('keeps test-only links separated from production scope', () => {
    const productionBase = revision(
      [
        { importPath: 'example/a', imports: ['example/b'] },
        { importPath: 'example/b', imports: [] },
        { importPath: 'example/c', imports: [] },
      ],
      ['example/a', 'example/b', 'example/c'],
    );
    const productionHead = revision(
      [
        { importPath: 'example/a', imports: ['example/b', 'example/c'] },
        { importPath: 'example/b', imports: [] },
        { importPath: 'example/c', imports: [] },
      ],
      ['example/a', 'example/b', 'example/c'],
    );

    const mixedResult = detectGoImportPathShortening({
      base: productionBase,
      head: productionHead,
      baseProfile: productionProfile,
      headProfile: testScopeProfile,
      scopeConfirmed: true,
    });
    expect(mixedResult).toEqual({
      status: 'inconclusive',
      validatorVersion: GO_IMPORT_PATH_SHORTENING_VERSION,
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'profile-mismatch' }],
    });

    const prodOnlyResult = detectGoImportPathShortening({
      base: productionBase,
      head: productionHead,
      baseProfile: productionProfile,
      headProfile: productionProfile,
      scopeConfirmed: true,
    });
    expect(prodOnlyResult.status).toBe('complete');
    if (prodOnlyResult.status === 'complete') {
      expect(prodOnlyResult.shortenings).toEqual([]);
    }

    const confirmedTestScopeResult = detectGoImportPathShortening({
      base: revision(
        [
          { importPath: 'example/a', imports: ['example/b'] },
          { importPath: 'example/b', imports: ['example/c'] },
          { importPath: 'example/c', imports: [] },
        ],
        ['example/a', 'example/b', 'example/c'],
      ),
      head: revision(
        [
          { importPath: 'example/a', imports: ['example/b', 'example/c'] },
          { importPath: 'example/b', imports: ['example/c'] },
          { importPath: 'example/c', imports: [] },
        ],
        ['example/a', 'example/b', 'example/c'],
      ),
      baseProfile: testScopeProfile,
      headProfile: testScopeProfile,
      scopeConfirmed: true,
    });
    expect(confirmedTestScopeResult.status).toBe('complete');
    if (confirmedTestScopeResult.status === 'complete') {
      expect(confirmedTestScopeResult.profile.importScope).toBe('includes-tests');
      expect(confirmedTestScopeResult.shortenings).toHaveLength(1);
    }
  });

  it('produces identical output under reordered packages, imports, scopes, and externals', () => {
    const base = revision(
      [
        { importPath: 'example/a', imports: ['example/b', 'github.com/ext/lib'] },
        { importPath: 'example/b', imports: ['example/c', 'example/d'] },
        { importPath: 'example/c', imports: ['example/e'] },
        { importPath: 'example/d', imports: ['example/e'] },
        { importPath: 'example/e', imports: [] },
      ],
      ['example/a', 'example/b', 'example/c', 'example/d', 'example/e'],
      ['github.com/ext/lib', 'github.com/ext/other'],
    );
    const head = revision(
      [
        { importPath: 'example/a', imports: ['example/b', 'example/e', 'github.com/ext/lib'] },
        { importPath: 'example/b', imports: ['example/c', 'example/d', 'example/e'] },
        { importPath: 'example/c', imports: ['example/e'] },
        { importPath: 'example/d', imports: ['example/e'] },
        { importPath: 'example/e', imports: [] },
      ],
      ['example/a', 'example/b', 'example/c', 'example/d', 'example/e'],
      ['github.com/ext/lib', 'github.com/ext/other'],
    );

    const shuffle = (rev: GoImportRevision): GoImportRevision => ({
      inventory: {
        complete: true,
        packages: [...rev.inventory.packages]
          .reverse()
          .map((pkg) => ({ ...pkg, imports: [...pkg.imports].reverse() })),
      },
      inScope: [...rev.inScope].reverse(),
      externalDependencies: [...rev.externalDependencies].reverse(),
    });

    const first = detectGoImportPathShortening({
      base,
      head,
      baseProfile: { ...productionProfile, buildTags: ['alpha', 'beta'] },
      headProfile: { ...productionProfile, buildTags: ['alpha', 'beta'] },
      scopeConfirmed: true,
    });
    const second = detectGoImportPathShortening({
      base: shuffle(base),
      head: shuffle(head),
      baseProfile: { ...productionProfile, buildTags: ['beta', 'alpha'] },
      headProfile: { ...productionProfile, buildTags: ['beta', 'alpha'] },
      scopeConfirmed: true,
    });

    expect(first).toEqual(second);
    expect(first.status).toBe('complete');
    if (first.status !== 'complete') return;
    expect(first.shortenings).toEqual([
      {
        edge: { from: 'example/a', to: 'example/e' },
        priorWitness: ['example/a', 'example/b', 'example/c', 'example/e'],
        hopCount: 3,
        intermediates: ['example/b', 'example/c'],
      },
      {
        edge: { from: 'example/b', to: 'example/e' },
        priorWitness: ['example/b', 'example/c', 'example/e'],
        hopCount: 2,
        intermediates: ['example/c'],
      },
    ]);
  });

  it('terminates on cyclic graphs and ignores self-edges', () => {
    const result = detectGoImportPathShortening({
      base: revision(
        [
          { importPath: 'example/a', imports: ['example/b'] },
          { importPath: 'example/b', imports: ['example/c'] },
          { importPath: 'example/c', imports: ['example/a'] },
        ],
        ['example/a', 'example/b', 'example/c'],
      ),
      head: revision(
        [
          { importPath: 'example/a', imports: ['example/a', 'example/b', 'example/c'] },
          { importPath: 'example/b', imports: ['example/c'] },
          { importPath: 'example/c', imports: ['example/a'] },
        ],
        ['example/a', 'example/b', 'example/c'],
      ),
      baseProfile: productionProfile,
      headProfile: productionProfile,
      scopeConfirmed: true,
    });

    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.shortenings).toEqual([
      {
        edge: { from: 'example/a', to: 'example/c' },
        priorWitness: ['example/a', 'example/b', 'example/c'],
        hopCount: 2,
        intermediates: ['example/b'],
      },
    ]);
  });

  it('returns inconclusive for incomplete inventories, errors, duplicates, or unresolved imports', () => {
    const valid = revision([{ importPath: 'example/a', imports: [] }], ['example/a']);
    const invalidCases: GoImportRevision[] = [
      {
        inventory: { complete: false, packages: valid.inventory.packages },
        inScope: ['example/a'],
        externalDependencies: [],
      },
      revision([{ importPath: 'example/a', imports: [], error: 'parse error' }], ['example/a']),
      revision(
        [
          { importPath: 'example/a', imports: [] },
          { importPath: 'example/a', imports: [] },
        ],
        ['example/a'],
      ),
      revision([{ importPath: 'example/a', imports: ['example/missing'] }], ['example/a']),
      revision([{ importPath: 'example/a', imports: [] }], ['example/a'], ['example/a']),
    ];

    for (const candidate of invalidCases) {
      expect(
        detectGoImportPathShortening({
          base: valid,
          head: candidate,
          baseProfile: productionProfile,
          headProfile: productionProfile,
          scopeConfirmed: true,
        }),
      ).toEqual({
        status: 'inconclusive',
        validatorVersion: GO_IMPORT_PATH_SHORTENING_VERSION,
        evidenceCeiling: 'static_tool',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('bounds reported shortenings on dense cyclic graphs', () => {
    const size = 50;
    const names = Array.from({ length: size }, (_, i) => `example/p${String(i).padStart(2, '0')}`);
    const basePackages = names.map((name, i) => ({
      importPath: name,
      imports: [names[(i + 1) % size]!],
    }));
    const headPackages = names.map((name, i) => {
      const imports = [names[(i + 1) % size]!];
      for (let offset = 2; offset <= 22; offset += 1) {
        imports.push(names[(i + offset) % size]!);
      }
      return { importPath: name, imports };
    });

    const result = detectGoImportPathShortening({
      base: revision(basePackages, names),
      head: revision(headPackages, names),
      baseProfile: productionProfile,
      headProfile: productionProfile,
      scopeConfirmed: true,
    });

    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.shortenings).toHaveLength(1000);
    expect(result.truncated).toBe(true);
  });
});
