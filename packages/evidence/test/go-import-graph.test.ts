import { describe, expect, it } from 'vitest';
import { compareGoImportCycles, type GoImportRevision } from '../src/go-import-graph.js';

const revision = (
  packages: GoImportRevision['inventory']['packages'],
  inScope: string[],
  externalDependencies: string[] = [],
): GoImportRevision => ({
  inventory: { complete: true, packages },
  inScope,
  externalDependencies,
});

describe('decoded Go import graph adapter', () => {
  it('finds a newly introduced cycle with a deterministic real witness', () => {
    const result = compareGoImportCycles({
      base: revision(
        [
          { importPath: 'example/a', imports: ['example/b'] },
          { importPath: 'example/b', imports: [] },
        ],
        ['example/a', 'example/b'],
      ),
      head: revision(
        [
          { importPath: 'example/a', imports: ['example/b'] },
          { importPath: 'example/b', imports: ['example/a'] },
        ],
        ['example/a', 'example/b'],
      ),
    });
    expect(result).toMatchObject({ status: 'complete', evidenceCeiling: 'static_tool' });
    expect(result.status === 'complete' && result.cycles).toEqual([
      {
        status: 'new',
        modules: ['example/a', 'example/b'],
        witness: ['example/a', 'example/b', 'example/a'],
      },
    ]);
  });

  it('marks a cycle unchanged across revisions', () => {
    const records = [
      { importPath: 'example/a', imports: ['example/b'] },
      { importPath: 'example/b', imports: ['example/a'] },
    ];
    const result = compareGoImportCycles({
      base: revision(records, ['example/a', 'example/b']),
      head: revision([...records].reverse(), ['example/a', 'example/b']),
    });
    expect(result.status === 'complete' && result.cycles[0]?.status).toBe('existing');
  });

  it('excludes known external imports and rows outside declared scope', () => {
    const result = compareGoImportCycles({
      base: revision(
        [
          { importPath: 'example/a', imports: ['example/b', 'github.com/ext/lib'] },
          { importPath: 'example/b', imports: [] },
          { importPath: 'example/outside', imports: ['example/a'] },
        ],
        ['example/a', 'example/b'],
        ['github.com/ext/lib'],
      ),
      head: revision(
        [
          { importPath: 'example/a', imports: ['example/b', 'github.com/ext/lib'] },
          { importPath: 'example/b', imports: [] },
          { importPath: 'example/outside', imports: ['example/a'] },
        ],
        ['example/a', 'example/b'],
        ['github.com/ext/lib'],
      ),
    });
    expect(result.status === 'complete' && result.cycles).toEqual([]);
  });

  it('is inconclusive when an identity is both in scope and external', () => {
    const cyclic = revision(
      [
        { importPath: 'example/a', imports: ['example/b'] },
        { importPath: 'example/b', imports: ['example/a'] },
      ],
      ['example/a', 'example/b'],
      ['example/b'],
    );
    expect(compareGoImportCycles({ base: cyclic, head: cyclic }).status).toBe('inconclusive');
  });

  it('is inconclusive for missing scoped packages, unresolved imports, and package errors', () => {
    const valid = revision([{ importPath: 'example/a', imports: [] }], ['example/a']);
    for (const candidate of [
      revision([], ['example/a']),
      revision([{ importPath: 'example/a', imports: ['example/missing'] }], ['example/a']),
      revision([{ importPath: 'example/a', imports: [], error: 'load failed' }], ['example/a']),
    ]) {
      expect(compareGoImportCycles({ base: valid, head: candidate })).toEqual({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
        evidenceCeiling: 'static_tool',
      });
    }
  });

  it('rejects duplicate identities and is stable under shuffled records and imports', () => {
    const duplicate = revision(
      [
        { importPath: 'example/a', imports: [] },
        { importPath: 'example/a', imports: [] },
      ],
      ['example/a'],
    );
    const valid = revision(
      [
        { importPath: 'example/a', imports: ['example/b', 'example/c'] },
        { importPath: 'example/b', imports: ['example/a'] },
        { importPath: 'example/c', imports: ['example/a'] },
      ],
      ['example/a', 'example/b', 'example/c'],
    );
    expect(compareGoImportCycles({ base: valid, head: duplicate }).status).toBe('inconclusive');
    const shuffled = revision(
      [...valid.inventory.packages].reverse().map((pkg) => ({
        ...pkg,
        imports: [...pkg.imports].reverse(),
      })),
      [...valid.inScope].reverse(),
    );
    expect(compareGoImportCycles({ base: valid, head: valid })).toEqual(
      compareGoImportCycles({ base: shuffled, head: shuffled }),
    );
  });
});
