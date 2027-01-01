import { describe, expect, it } from 'vitest';
import {
  RELEASE_EXPORT_ARRAY_FALLBACK_LOSS_VERSION,
  compareReleaseExportArrayFallbackLoss,
} from '../src/release-export-array-fallback-loss.js';

const pkg = (overrides: Record<string, unknown> = {}) => ({
  packageName: '@ctr/example',
  inventoryComplete: true,
  entries: [],
  packedFiles: [],
  ...overrides,
});

const entry = (
  subpath: string,
  condition: string,
  alternatives: Array<{
    targetPath: string | null;
    outcome: 'acceptable' | 'invalid-target' | 'unsupported';
    resolutionEvidence?: 'resolved-acceptable' | 'resolved-skipped' | 'unresolved';
  }>,
) => ({
  subpath,
  condition,
  alternatives,
});

const compare = (base: unknown, head: unknown) =>
  compareReleaseExportArrayFallbackLoss({ base, head } as never);

describe('release export array fallback loss', () => {
  it('detects a selected target change when ordered alternatives are reordered', () => {
    const result = compare(
      pkg({
        entries: [
          entry('.', 'import', [
            { targetPath: './dist/primary.js', outcome: 'acceptable' },
            { targetPath: './dist/fallback.js', outcome: 'acceptable' },
          ]),
        ],
        packedFiles: ['dist/primary.js', 'dist/fallback.js'],
      }),
      pkg({
        entries: [
          entry('.', 'import', [
            { targetPath: './dist/fallback.js', outcome: 'acceptable' },
            { targetPath: './dist/primary.js', outcome: 'acceptable' },
          ]),
        ],
        packedFiles: ['dist/primary.js', 'dist/fallback.js'],
      }),
    );

    expect(result.validatorVersion).toBe(RELEASE_EXPORT_ARRAY_FALLBACK_LOSS_VERSION);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'selected-target-changed',
        packageName: '@ctr/example',
        subpath: '.',
        condition: 'import',
        beforeTargetPath: 'dist/primary.js',
        beforeIndex: 0,
        afterTargetPath: 'dist/fallback.js',
        afterIndex: 0,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports no change when reordered alternatives keep the same first acceptable target', () => {
    const result = compare(
      pkg({
        entries: [
          entry('.', 'import', [
            { targetPath: './dist/primary.js', outcome: 'acceptable' },
            { targetPath: './dist/second.js', outcome: 'acceptable' },
            { targetPath: './dist/third.js', outcome: 'acceptable' },
          ]),
        ],
        packedFiles: ['dist/primary.js', 'dist/second.js', 'dist/third.js'],
      }),
      pkg({
        entries: [
          entry('.', 'import', [
            { targetPath: './dist/primary.js', outcome: 'acceptable' },
            { targetPath: './dist/third.js', outcome: 'acceptable' },
            { targetPath: './dist/second.js', outcome: 'acceptable' },
          ]),
        ],
        packedFiles: ['dist/primary.js', 'dist/second.js', 'dist/third.js'],
      }),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('falls back past an invalid first entry and reports invalid-target-fallback separately', () => {
    const result = compare(
      pkg({
        entries: [
          entry('./api', 'import', [
            { targetPath: './dist/primary.js', outcome: 'acceptable' },
            { targetPath: './dist/fallback.js', outcome: 'acceptable' },
          ]),
        ],
        packedFiles: ['dist/primary.js', 'dist/fallback.js'],
      }),
      pkg({
        entries: [
          entry('./api', 'import', [
            { targetPath: 'invalid-target', outcome: 'invalid-target' },
            { targetPath: './dist/fallback.js', outcome: 'acceptable' },
          ]),
        ],
        packedFiles: ['dist/fallback.js'],
      }),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'invalid-target-fallback',
        packageName: '@ctr/example',
        side: 'head',
        subpath: './api',
        condition: 'import',
        skippedIndex: 0,
        selectedIndex: 1,
        selectedTargetPath: 'dist/fallback.js',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'selected-target-changed',
        packageName: '@ctr/example',
        subpath: './api',
        condition: 'import',
        beforeTargetPath: 'dist/primary.js',
        beforeIndex: 0,
        afterTargetPath: 'dist/fallback.js',
        afterIndex: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports fallback-lost when a retained subpath loses all acceptable alternatives', () => {
    const result = compare(
      pkg({
        entries: [
          entry('./api', 'import', [
            { targetPath: './dist/primary.js', outcome: 'acceptable' },
            { targetPath: './dist/fallback.js', outcome: 'acceptable' },
          ]),
        ],
        packedFiles: ['dist/primary.js', 'dist/fallback.js'],
      }),
      pkg({
        entries: [entry('./api', 'import', [{ targetPath: null, outcome: 'invalid-target' }])],
        packedFiles: [],
      }),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'fallback-lost',
        packageName: '@ctr/example',
        subpath: './api',
        condition: 'import',
        beforeTargetPath: 'dist/primary.js',
        beforeIndex: 0,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not treat a missing packed file for a selected target as invalid-target fallback', () => {
    const result = compare(
      pkg({
        entries: [
          entry('.', 'import', [
            { targetPath: './dist/primary.js', outcome: 'acceptable' },
            { targetPath: './dist/fallback.js', outcome: 'acceptable' },
          ]),
        ],
        packedFiles: ['dist/primary.js', 'dist/fallback.js'],
      }),
      pkg({
        entries: [
          entry('.', 'import', [
            { targetPath: './dist/primary.js', outcome: 'acceptable' },
            { targetPath: './dist/fallback.js', outcome: 'acceptable' },
          ]),
        ],
        packedFiles: ['dist/fallback.js'],
      }),
    );

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-target',
        packageName: '@ctr/example',
        side: 'head',
        subpath: '.',
        condition: 'import',
        targetPath: 'dist/primary.js',
        index: 0,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps import and require profiles independent', () => {
    const result = compare(
      pkg({
        entries: [
          entry('.', 'import', [
            { targetPath: './dist/esm-a.js', outcome: 'acceptable' },
            { targetPath: './dist/esm-b.js', outcome: 'acceptable' },
          ]),
          entry('.', 'require', [
            { targetPath: './dist/cjs-a.cjs', outcome: 'acceptable' },
            { targetPath: './dist/cjs-b.cjs', outcome: 'acceptable' },
          ]),
        ],
        packedFiles: ['dist/esm-a.js', 'dist/esm-b.js', 'dist/cjs-a.cjs', 'dist/cjs-b.cjs'],
      }),
      pkg({
        entries: [
          entry('.', 'import', [
            { targetPath: './dist/esm-b.js', outcome: 'acceptable' },
            { targetPath: './dist/esm-a.js', outcome: 'acceptable' },
          ]),
          entry('.', 'require', [
            { targetPath: './dist/cjs-a.cjs', outcome: 'acceptable' },
            { targetPath: './dist/cjs-b.cjs', outcome: 'acceptable' },
          ]),
        ],
        packedFiles: ['dist/esm-a.js', 'dist/esm-b.js', 'dist/cjs-a.cjs', 'dist/cjs-b.cjs'],
      }),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'selected-target-changed',
        packageName: '@ctr/example',
        subpath: '.',
        condition: 'import',
        beforeTargetPath: 'dist/esm-a.js',
        beforeIndex: 0,
        afterTargetPath: 'dist/esm-b.js',
        afterIndex: 0,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('requires explicit resolution evidence for unsupported alternatives', () => {
    const unresolved = compare(
      pkg({
        entries: [entry('.', 'import', [{ targetPath: './dist/a.js', outcome: 'acceptable' }])],
        packedFiles: ['dist/a.js'],
      }),
      pkg({
        entries: [
          entry('.', 'import', [
            { targetPath: null, outcome: 'unsupported' },
            { targetPath: './dist/b.js', outcome: 'acceptable' },
          ]),
        ],
        packedFiles: ['dist/b.js'],
      }),
    );

    expect(unresolved.status).toBe('inconclusive');
    expect(unresolved.diagnostics).toEqual([
      {
        code: 'missing-resolution-evidence',
        packageName: '@ctr/example',
        side: 'head',
        subpath: '.',
        condition: 'import',
        index: 0,
        evidenceLevel: 'static_tool',
      },
    ]);

    const resolved = compare(
      pkg({
        entries: [entry('.', 'import', [{ targetPath: './dist/a.js', outcome: 'acceptable' }])],
        packedFiles: ['dist/a.js'],
      }),
      pkg({
        entries: [
          entry('.', 'import', [
            {
              targetPath: null,
              outcome: 'unsupported',
              resolutionEvidence: 'resolved-skipped',
            },
            { targetPath: './dist/b.js', outcome: 'acceptable' },
          ]),
        ],
        packedFiles: ['dist/b.js'],
      }),
    );

    expect(resolved.status).toBe('complete');
    expect(resolved.diagnostics).toEqual([
      {
        code: 'selected-target-changed',
        packageName: '@ctr/example',
        subpath: '.',
        condition: 'import',
        beforeTargetPath: 'dist/a.js',
        beforeIndex: 0,
        afterTargetPath: 'dist/b.js',
        afterIndex: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('marks incomplete inventories inconclusive and suppresses selection comparisons', () => {
    const result = compare(
      pkg({
        inventoryComplete: false,
        entries: [entry('.', 'import', [{ targetPath: './dist/a.js', outcome: 'acceptable' }])],
        packedFiles: ['dist/a.js'],
      }),
      pkg({
        entries: [entry('.', 'import', [{ targetPath: './dist/b.js', outcome: 'acceptable' }])],
        packedFiles: ['dist/b.js'],
      }),
    );

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'incomplete-inventory',
        packageName: '@ctr/example',
        side: 'base',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores removed subpaths and reports fallback-lost for removed conditions on retained subpaths', () => {
    const result = compare(
      pkg({
        entries: [
          entry('.', 'import', [{ targetPath: './dist/index.js', outcome: 'acceptable' }]),
          entry('.', 'require', [{ targetPath: './dist/index.cjs', outcome: 'acceptable' }]),
          entry('./removed', 'import', [
            { targetPath: './dist/removed.js', outcome: 'acceptable' },
          ]),
        ],
        packedFiles: ['dist/index.js', 'dist/index.cjs', 'dist/removed.js'],
      }),
      pkg({
        entries: [entry('.', 'import', [{ targetPath: './dist/index.js', outcome: 'acceptable' }])],
        packedFiles: ['dist/index.js'],
      }),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'fallback-lost',
        packageName: '@ctr/example',
        subpath: '.',
        condition: 'require',
        beforeTargetPath: 'dist/index.cjs',
        beforeIndex: 0,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects malformed inputs, duplicate identities, traversal paths, and mismatched packages', () => {
    expect(() => compare(pkg(), pkg({ packageName: '@ctr/other' }))).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      compare(
        pkg({
          entries: [
            entry('.', 'import', [{ targetPath: './a.js', outcome: 'acceptable' }]),
            entry('.', 'import', [{ targetPath: './b.js', outcome: 'acceptable' }]),
          ],
          packedFiles: ['a.js', 'b.js'],
        }),
        pkg(),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        pkg({
          entries: [entry('.', 'import', [{ targetPath: '../escape.js', outcome: 'acceptable' }])],
        }),
        pkg(),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        pkg({
          entries: [entry('.', 'import', [{ targetPath: null, outcome: 'acceptable' }])],
        }),
        pkg(),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        pkg({
          entries: [
            entry('.', 'import', [
              {
                targetPath: './a.js',
                outcome: 'acceptable',
                resolutionEvidence: 'resolved-acceptable',
              },
            ]),
          ],
        }),
        pkg(),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        pkg({
          entries: [
            entry('.', 'import', [
              {
                targetPath: null,
                outcome: 'unsupported',
                resolutionEvidence: 'resolved-acceptable',
              },
            ]),
          ],
        }),
        pkg(),
      ),
    ).toThrow('invalid normalized input');
    expect(() => compare(pkg({ packedFiles: ['./dist/a.js', 'dist/a.js'] }), pkg())).toThrow(
      'invalid normalized input',
    );
  });

  it('marks unresolvedEntries snapshots inconclusive', () => {
    const result = compare(
      pkg({
        unresolvedEntries: true,
        entries: [entry('.', 'import', [{ targetPath: './dist/a.js', outcome: 'acceptable' }])],
        packedFiles: ['dist/a.js'],
      }),
      pkg({
        entries: [entry('.', 'import', [{ targetPath: './dist/b.js', outcome: 'acceptable' }])],
        packedFiles: ['dist/b.js'],
      }),
    );

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'unresolved-entries',
        packageName: '@ctr/example',
        side: 'base',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns deterministically ordered diagnostics and does not mutate input', () => {
    const base = pkg({
      entries: [
        entry('./z', 'require', [{ targetPath: './dist/z.cjs', outcome: 'acceptable' }]),
        entry('./a', 'import', [{ targetPath: './dist/a.js', outcome: 'acceptable' }]),
      ],
      packedFiles: ['dist/z.cjs', 'dist/a.js'],
    });
    const head = pkg({
      entries: [
        entry('./z', 'require', [{ targetPath: './dist/z2.cjs', outcome: 'acceptable' }]),
        entry('./a', 'import', [{ targetPath: './dist/a2.js', outcome: 'acceptable' }]),
      ],
      packedFiles: ['dist/z2.cjs', 'dist/a2.js'],
    });
    const snapshot = JSON.stringify({ base, head });
    const result = compare(base, head);
    expect(JSON.stringify({ base, head })).toBe(snapshot);
    expect(result.diagnostics.map((d) => [d.code, 'subpath' in d ? d.subpath : ''])).toEqual([
      ['selected-target-changed', './a'],
      ['selected-target-changed', './z'],
    ]);
  });
});
