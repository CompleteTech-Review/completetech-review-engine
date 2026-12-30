import { describe, expect, it } from 'vitest';
import { compareReuseFileCoverage } from '../src/reuse-coverage-regressions.js';
import type { ReuseFileCoverageInput } from '../src/reuse-file-coverage.js';

const provenance = { origin: 'executed' as const, tool: 'reuse', version: '4.0.3' };
function snapshot(
  inventory: string[],
  observations: ReuseFileCoverageInput['observations'],
  complete = true,
): ReuseFileCoverageInput {
  return { inventory, observations, complete, provenance };
}
const covered = (path: string) => ({ path, hasLicense: true, hasCopyright: true });
const noLicense = (path: string) => ({ path, hasLicense: false, hasCopyright: true });

describe('compareReuseFileCoverage', () => {
  it('follows a caller-verified one-to-one rename and preserves covered status', () => {
    const result = compareReuseFileCoverage({
      before: snapshot(['old.ts'], [covered('old.ts')]),
      after: snapshot(['new.ts'], [covered('new.ts')]),
      renames: [{ from: 'old.ts', to: 'new.ts' }],
    });
    expect(result.regressions).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('reports removed metadata as a coverage loss only with complete static evidence', () => {
    const result = compareReuseFileCoverage({
      before: snapshot(['a.ts'], [covered('a.ts')]),
      after: snapshot(['a.ts'], [noLicense('a.ts')]),
    });
    expect(result.regressions).toEqual([
      {
        kind: 'coverage-lost',
        beforePath: 'a.ts',
        afterPath: 'a.ts',
        beforeStatus: 'covered',
        afterStatus: 'missing_license',
      },
    ]);
  });

  it('separates newly uncovered files, deleted files, and persistent gaps', () => {
    const result = compareReuseFileCoverage({
      before: snapshot(
        ['keep.ts', 'gap.ts', 'deleted.ts'],
        [covered('keep.ts'), noLicense('gap.ts'), covered('deleted.ts')],
      ),
      after: snapshot(
        ['keep.ts', 'gap.ts', 'added.ts'],
        [covered('keep.ts'), noLicense('gap.ts'), noLicense('added.ts')],
      ),
    });
    expect(result.regressions.map((row) => [row.kind, row.afterPath])).toEqual([
      ['newly-uncovered', 'added.ts'],
      ['persistent-gap', 'gap.ts'],
    ]);
  });

  it('rejects ambiguous mappings at both endpoints and leaves paths unmatched', () => {
    const result = compareReuseFileCoverage({
      before: snapshot(['a.ts', 'b.ts'], [covered('a.ts'), covered('b.ts')]),
      after: snapshot(['x.ts', 'y.ts'], [noLicense('x.ts'), covered('y.ts')]),
      renames: [
        { from: 'a.ts', to: 'x.ts' },
        { from: 'b.ts', to: 'x.ts' },
      ],
    });
    expect(result.diagnostics).toEqual([
      { code: 'ambiguous-rename-mapping', from: 'a.ts', to: 'x.ts' },
      { code: 'ambiguous-rename-mapping', from: 'b.ts', to: 'x.ts' },
    ]);
    expect(result.regressions.map((row) => row.kind)).toEqual(['newly-uncovered']);
  });

  it('keeps incomplete inventories and uncertain license evidence visible without declaring loss', () => {
    const incomplete = compareReuseFileCoverage({
      before: snapshot(['a.ts'], [covered('a.ts')], false),
      after: snapshot(['a.ts'], [noLicense('a.ts')]),
    });
    expect(incomplete.regressions[0]?.kind).toBe('uncertain');
    const uncertain = compareReuseFileCoverage({
      before: snapshot(['a.ts'], [covered('a.ts')]),
      after: {
        ...snapshot(['a.ts'], [noLicense('a.ts')]),
        provenance: { ...provenance, origin: 'caller_claimed' },
      },
    });
    expect(uncertain.regressions[0]?.kind).toBe('uncertain');
    expect(uncertain.evidenceLevel).toBe('model_inferred');
  });

  it('does not call an added gap new when the before inventory is incomplete', () => {
    const result = compareReuseFileCoverage({
      before: snapshot([], [], false),
      after: snapshot(['added.ts'], [noLicense('added.ts')]),
    });
    expect(result.regressions[0]?.kind).toBe('uncertain');
  });

  it('is deterministic when inventories, observations, and mappings are shuffled', () => {
    const mappings = [
      { from: 'old-a.ts', to: 'new-a.ts' },
      { from: 'old-b.ts', to: 'new-b.ts' },
    ];
    const first = compareReuseFileCoverage({
      before: snapshot(['old-a.ts', 'old-b.ts'], [covered('old-a.ts'), covered('old-b.ts')]),
      after: snapshot(['new-a.ts', 'new-b.ts'], [noLicense('new-a.ts'), covered('new-b.ts')]),
      renames: mappings,
    });
    const second = compareReuseFileCoverage({
      before: snapshot(['old-b.ts', 'old-a.ts'], [covered('old-b.ts'), covered('old-a.ts')]),
      after: snapshot(['new-b.ts', 'new-a.ts'], [covered('new-b.ts'), noLicense('new-a.ts')]),
      renames: [...mappings].reverse(),
    });
    expect(second).toEqual(first);
  });
});
