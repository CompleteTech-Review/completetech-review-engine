import { describe, expect, it } from 'vitest';
import type { GoImportRevision } from '../src/go-import-graph.js';
import {
  GO_ENTRYPOINT_EXTERNAL_FANOUT_VERSION,
  detectGoEntrypointExternalFanout,
} from '../src/go-entrypoint-external-fanout.js';

const pkg = (importPath: string, imports: readonly string[] = [], error?: string) => ({
  importPath,
  imports,
  ...(error !== undefined ? { error } : {}),
});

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

describe('detectGoEntrypointExternalFanout', () => {
  it('detects newly reachable external dep when moved from one command to a shared library', () => {
    const base = revision(
      [
        pkg('example.com/app/cmd/a', ['example.com/app/internal/shared', 'example.com/ext/sdk']),
        pkg('example.com/app/cmd/b', ['example.com/app/internal/shared']),
        pkg('example.com/app/internal/shared', []),
      ],
      ['example.com/app/cmd/a', 'example.com/app/cmd/b', 'example.com/app/internal/shared'],
      ['example.com/ext/sdk'],
    );
    const head = revision(
      [
        pkg('example.com/app/cmd/a', ['example.com/app/internal/shared']),
        pkg('example.com/app/cmd/b', ['example.com/app/internal/shared']),
        pkg('example.com/app/internal/shared', ['example.com/ext/sdk']),
      ],
      ['example.com/app/cmd/a', 'example.com/app/cmd/b', 'example.com/app/internal/shared'],
      ['example.com/ext/sdk'],
    );

    const result = detectGoEntrypointExternalFanout({
      base,
      head,
      entrypoints: ['example.com/app/cmd/b', 'example.com/app/cmd/a'],
    });

    expect(result).toEqual({
      status: 'complete',
      validatorVersion: GO_ENTRYPOINT_EXTERNAL_FANOUT_VERSION,
      evidenceCeiling: 'static_tool',
      retainedEntrypoints: ['example.com/app/cmd/a', 'example.com/app/cmd/b'],
      additions: [
        {
          entrypoint: 'example.com/app/cmd/b',
          dependency: 'example.com/ext/sdk',
          witness: [
            'example.com/app/cmd/b',
            'example.com/app/internal/shared',
            'example.com/ext/sdk',
          ],
          hopCount: 2,
          intermediates: ['example.com/app/internal/shared'],
        },
      ],
      truncated: false,
    });
  });

  it('reports additions for two retained entrypoints sharing a library that adds an external dep', () => {
    const base = revision(
      [
        pkg('example.com/app/cmd/api', ['example.com/app/internal/lib']),
        pkg('example.com/app/cmd/worker', ['example.com/app/internal/lib']),
        pkg('example.com/app/internal/lib', []),
      ],
      ['example.com/app/cmd/api', 'example.com/app/cmd/worker', 'example.com/app/internal/lib'],
      [],
    );
    const head = revision(
      [
        pkg('example.com/app/cmd/api', ['example.com/app/internal/lib']),
        pkg('example.com/app/cmd/worker', ['example.com/app/internal/lib']),
        pkg('example.com/app/internal/lib', ['example.com/ext/crypto']),
      ],
      ['example.com/app/cmd/api', 'example.com/app/cmd/worker', 'example.com/app/internal/lib'],
      ['example.com/ext/crypto'],
    );

    const result = detectGoEntrypointExternalFanout({
      base,
      head,
      entrypoints: ['example.com/app/cmd/worker', 'example.com/app/cmd/api'],
    });

    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.retainedEntrypoints).toEqual([
      'example.com/app/cmd/api',
      'example.com/app/cmd/worker',
    ]);
    expect(result.additions).toEqual([
      {
        entrypoint: 'example.com/app/cmd/api',
        dependency: 'example.com/ext/crypto',
        witness: [
          'example.com/app/cmd/api',
          'example.com/app/internal/lib',
          'example.com/ext/crypto',
        ],
        hopCount: 2,
        intermediates: ['example.com/app/internal/lib'],
      },
      {
        entrypoint: 'example.com/app/cmd/worker',
        dependency: 'example.com/ext/crypto',
        witness: [
          'example.com/app/cmd/worker',
          'example.com/app/internal/lib',
          'example.com/ext/crypto',
        ],
        hopCount: 2,
        intermediates: ['example.com/app/internal/lib'],
      },
    ]);
  });

  it('handles internal cycles in both base and head without looping', () => {
    const base = revision(
      [
        pkg('example.com/app/cmd/api', ['example.com/app/internal/a']),
        pkg('example.com/app/internal/a', ['example.com/app/internal/b']),
        pkg('example.com/app/internal/b', ['example.com/app/internal/a', 'example.com/ext/old']),
      ],
      ['example.com/app/cmd/api', 'example.com/app/internal/a', 'example.com/app/internal/b'],
      ['example.com/ext/old'],
    );
    const head = revision(
      [
        pkg('example.com/app/cmd/api', ['example.com/app/internal/a']),
        pkg('example.com/app/internal/a', ['example.com/app/internal/b']),
        pkg('example.com/app/internal/b', [
          'example.com/app/internal/a',
          'example.com/ext/old',
          'example.com/ext/new',
        ]),
      ],
      ['example.com/app/cmd/api', 'example.com/app/internal/a', 'example.com/app/internal/b'],
      ['example.com/ext/old', 'example.com/ext/new'],
    );

    const result = detectGoEntrypointExternalFanout({
      base,
      head,
      entrypoints: ['example.com/app/cmd/api'],
    });

    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.additions).toEqual([
      {
        entrypoint: 'example.com/app/cmd/api',
        dependency: 'example.com/ext/new',
        witness: [
          'example.com/app/cmd/api',
          'example.com/app/internal/a',
          'example.com/app/internal/b',
          'example.com/ext/new',
        ],
        hopCount: 3,
        intermediates: ['example.com/app/internal/a', 'example.com/app/internal/b'],
      },
    ]);
  });

  it('picks the shortest and lexicographically smallest witness on equal-length alternatives', () => {
    const base = revision(
      [
        pkg('example.com/app/cmd/api', []),
        pkg('example.com/app/internal/a', []),
        pkg('example.com/app/internal/b', []),
        pkg('example.com/app/internal/x', []),
        pkg('example.com/app/internal/z', []),
      ],
      [
        'example.com/app/cmd/api',
        'example.com/app/internal/a',
        'example.com/app/internal/b',
        'example.com/app/internal/x',
        'example.com/app/internal/z',
      ],
      [],
    );
    const head = revision(
      [
        pkg('example.com/app/internal/z', ['example.com/ext/dep']),
        pkg('example.com/app/internal/x', ['example.com/ext/dep']),
        pkg('example.com/app/internal/b', ['example.com/app/internal/x']),
        pkg('example.com/app/internal/a', ['example.com/app/internal/z']),
        pkg('example.com/app/cmd/api', [
          'example.com/app/internal/b',
          'example.com/app/internal/a',
        ]),
      ],
      [
        'example.com/app/internal/z',
        'example.com/app/internal/x',
        'example.com/app/internal/b',
        'example.com/app/internal/a',
        'example.com/app/cmd/api',
      ],
      ['example.com/ext/dep'],
    );

    const result = detectGoEntrypointExternalFanout({
      base,
      head,
      entrypoints: ['example.com/app/cmd/api'],
    });

    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.additions).toEqual([
      {
        entrypoint: 'example.com/app/cmd/api',
        dependency: 'example.com/ext/dep',
        witness: [
          'example.com/app/cmd/api',
          'example.com/app/internal/a',
          'example.com/app/internal/z',
          'example.com/ext/dep',
        ],
        hopCount: 3,
        intermediates: ['example.com/app/internal/a', 'example.com/app/internal/z'],
      },
    ]);
  });

  it('prefers a shorter path over a lexicographically smaller longer path', () => {
    const base = revision(
      [
        pkg('example.com/app/cmd/api', []),
        pkg('example.com/app/internal/a', []),
        pkg('example.com/app/internal/b', []),
        pkg('example.com/app/internal/z', []),
      ],
      [
        'example.com/app/cmd/api',
        'example.com/app/internal/a',
        'example.com/app/internal/b',
        'example.com/app/internal/z',
      ],
      [],
    );
    const head = revision(
      [
        pkg('example.com/app/cmd/api', [
          'example.com/app/internal/a',
          'example.com/app/internal/z',
        ]),
        pkg('example.com/app/internal/a', ['example.com/app/internal/b']),
        pkg('example.com/app/internal/b', ['example.com/ext/dep']),
        pkg('example.com/app/internal/z', ['example.com/ext/dep']),
      ],
      [
        'example.com/app/cmd/api',
        'example.com/app/internal/a',
        'example.com/app/internal/b',
        'example.com/app/internal/z',
      ],
      ['example.com/ext/dep'],
    );

    const result = detectGoEntrypointExternalFanout({
      base,
      head,
      entrypoints: ['example.com/app/cmd/api'],
    });

    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.additions).toEqual([
      {
        entrypoint: 'example.com/app/cmd/api',
        dependency: 'example.com/ext/dep',
        witness: ['example.com/app/cmd/api', 'example.com/app/internal/z', 'example.com/ext/dep'],
        hopCount: 2,
        intermediates: ['example.com/app/internal/z'],
      },
    ]);
  });

  it('does not report an external dep when one path is removed but another route remains', () => {
    const base = revision(
      [
        pkg('example.com/app/cmd/api', [
          'example.com/app/internal/a',
          'example.com/app/internal/b',
        ]),
        pkg('example.com/app/internal/a', ['example.com/ext/shared']),
        pkg('example.com/app/internal/b', ['example.com/ext/shared']),
      ],
      ['example.com/app/cmd/api', 'example.com/app/internal/a', 'example.com/app/internal/b'],
      ['example.com/ext/shared'],
    );
    const head = revision(
      [
        pkg('example.com/app/cmd/api', ['example.com/app/internal/b']),
        pkg('example.com/app/internal/a', []),
        pkg('example.com/app/internal/b', ['example.com/ext/shared']),
      ],
      ['example.com/app/cmd/api', 'example.com/app/internal/a', 'example.com/app/internal/b'],
      ['example.com/ext/shared'],
    );

    const result = detectGoEntrypointExternalFanout({
      base,
      head,
      entrypoints: ['example.com/app/cmd/api'],
    });

    expect(result).toEqual({
      status: 'complete',
      validatorVersion: GO_ENTRYPOINT_EXTERNAL_FANOUT_VERSION,
      evidenceCeiling: 'static_tool',
      retainedEntrypoints: ['example.com/app/cmd/api'],
      additions: [],
      truncated: false,
    });
  });

  it('stops traversal at explicitly external imports even if listed in inventory packages', () => {
    const base = revision(
      [
        pkg('example.com/app/cmd/api', []),
        pkg('example.com/ext/outer', ['example.com/ext/inner', 'example.com/app/internal/secret']),
        pkg('example.com/app/internal/secret', ['example.com/ext/leaked']),
      ],
      ['example.com/app/cmd/api', 'example.com/app/internal/secret'],
      ['example.com/ext/outer', 'example.com/ext/inner', 'example.com/ext/leaked'],
    );
    const head = revision(
      [
        pkg('example.com/app/cmd/api', ['example.com/ext/outer']),
        pkg('example.com/ext/outer', ['example.com/ext/inner', 'example.com/app/internal/secret']),
        pkg('example.com/app/internal/secret', ['example.com/ext/leaked']),
      ],
      ['example.com/app/cmd/api', 'example.com/app/internal/secret'],
      ['example.com/ext/outer', 'example.com/ext/inner', 'example.com/ext/leaked'],
    );

    const result = detectGoEntrypointExternalFanout({
      base,
      head,
      entrypoints: ['example.com/app/cmd/api'],
    });

    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.additions).toEqual([
      {
        entrypoint: 'example.com/app/cmd/api',
        dependency: 'example.com/ext/outer',
        witness: ['example.com/app/cmd/api', 'example.com/ext/outer'],
        hopCount: 1,
        intermediates: [],
      },
    ]);
  });

  it('ignores entrypoints not retained in both base and head inScope', () => {
    const base = revision(
      [pkg('example.com/app/cmd/retained', []), pkg('example.com/app/cmd/removed', [])],
      ['example.com/app/cmd/retained', 'example.com/app/cmd/removed'],
      [],
    );
    const head = revision(
      [
        pkg('example.com/app/cmd/retained', ['example.com/ext/dep']),
        pkg('example.com/app/cmd/added', ['example.com/ext/dep']),
      ],
      ['example.com/app/cmd/retained', 'example.com/app/cmd/added'],
      ['example.com/ext/dep'],
    );

    const result = detectGoEntrypointExternalFanout({
      base,
      head,
      entrypoints: [
        'example.com/app/cmd/added',
        'example.com/app/cmd/removed',
        'example.com/app/cmd/retained',
        'example.com/app/cmd/missing',
      ],
    });

    expect(result.status).toBe('complete');
    if (result.status !== 'complete') return;
    expect(result.retainedEntrypoints).toEqual(['example.com/app/cmd/retained']);
    expect(result.additions).toEqual([
      {
        entrypoint: 'example.com/app/cmd/retained',
        dependency: 'example.com/ext/dep',
        witness: ['example.com/app/cmd/retained', 'example.com/ext/dep'],
        hopCount: 1,
        intermediates: [],
      },
    ]);
  });

  it('rejects partial listings, package errors, unclassified dependencies, and invalid inputs', () => {
    const valid = revision([pkg('example.com/app/cmd/api', [])], ['example.com/app/cmd/api'], []);

    const partial = revision(
      [pkg('example.com/app/cmd/api', [])],
      ['example.com/app/cmd/api'],
      [],
      false,
    );
    const withError = revision(
      [pkg('example.com/app/cmd/api', [], 'import error')],
      ['example.com/app/cmd/api'],
      [],
    );
    const unclassified = revision(
      [pkg('example.com/app/cmd/api', ['example.com/unknown/dep'])],
      ['example.com/app/cmd/api'],
      [],
    );
    const overlap = revision(
      [pkg('example.com/app/cmd/api', [])],
      ['example.com/app/cmd/api'],
      ['example.com/app/cmd/api'],
    );
    const missingInScope = revision([], ['example.com/app/cmd/api'], []);
    const duplicatePackage = revision(
      [pkg('example.com/app/cmd/api', []), pkg('example.com/app/cmd/api', [])],
      ['example.com/app/cmd/api'],
      [],
    );

    for (const bad of [
      partial,
      withError,
      unclassified,
      overlap,
      missingInScope,
      duplicatePackage,
    ]) {
      expect(
        detectGoEntrypointExternalFanout({
          base: valid,
          head: bad,
          entrypoints: ['example.com/app/cmd/api'],
        }),
      ).toEqual({
        status: 'inconclusive',
        validatorVersion: GO_ENTRYPOINT_EXTERNAL_FANOUT_VERSION,
        evidenceCeiling: 'static_tool',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }

    expect(
      detectGoEntrypointExternalFanout({
        base: valid,
        head: valid,
        entrypoints: ['example.com/app/cmd/api', 'example.com/app/cmd/api'],
      }).status,
    ).toBe('inconclusive');

    expect(
      detectGoEntrypointExternalFanout({
        base: valid,
        head: valid,
        entrypoints: ['../bad/path'],
      }).status,
    ).toBe('inconclusive');
  });

  it('rejects inputs exceeding package or import bounds', () => {
    const tooManyPackages = Array.from({ length: 1001 }, (_, i) =>
      pkg(`example.com/app/pkg${i}`, []),
    );
    const overPackages = revision(
      tooManyPackages,
      tooManyPackages.map((p) => p.importPath),
      [],
    );
    const valid = revision([pkg('example.com/app/pkg0', [])], ['example.com/app/pkg0'], []);

    expect(
      detectGoEntrypointExternalFanout({
        base: overPackages,
        head: valid,
        entrypoints: ['example.com/app/pkg0'],
      }),
    ).toEqual({
      status: 'inconclusive',
      validatorVersion: GO_ENTRYPOINT_EXTERNAL_FANOUT_VERSION,
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('produces identical results when inventory and import orders are shuffled', () => {
    const base = revision(
      [
        pkg('example.com/app/cmd/a', [
          'example.com/app/internal/m2',
          'example.com/app/internal/m1',
        ]),
        pkg('example.com/app/internal/m1', []),
        pkg('example.com/app/internal/m2', []),
      ],
      ['example.com/app/internal/m2', 'example.com/app/cmd/a', 'example.com/app/internal/m1'],
      [],
    );
    const head1 = revision(
      [
        pkg('example.com/app/cmd/a', [
          'example.com/app/internal/m2',
          'example.com/app/internal/m1',
        ]),
        pkg('example.com/app/internal/m1', ['example.com/ext/b', 'example.com/ext/a']),
        pkg('example.com/app/internal/m2', ['example.com/ext/a', 'example.com/ext/b']),
      ],
      ['example.com/app/cmd/a', 'example.com/app/internal/m1', 'example.com/app/internal/m2'],
      ['example.com/ext/b', 'example.com/ext/a'],
    );
    const head2 = revision(
      [
        pkg('example.com/app/internal/m2', ['example.com/ext/b', 'example.com/ext/a']),
        pkg('example.com/app/internal/m1', ['example.com/ext/a', 'example.com/ext/b']),
        pkg('example.com/app/cmd/a', [
          'example.com/app/internal/m1',
          'example.com/app/internal/m2',
        ]),
      ],
      ['example.com/app/internal/m2', 'example.com/app/internal/m1', 'example.com/app/cmd/a'],
      ['example.com/ext/a', 'example.com/ext/b'],
    );

    expect(
      detectGoEntrypointExternalFanout({
        base,
        head: head1,
        entrypoints: ['example.com/app/cmd/a'],
      }),
    ).toEqual(
      detectGoEntrypointExternalFanout({
        base,
        head: head2,
        entrypoints: ['example.com/app/cmd/a'],
      }),
    );
  });
});
