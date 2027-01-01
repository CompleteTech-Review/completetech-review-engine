import { describe, expect, it } from 'vitest';
import { compareReleaseConditionTargetExchange } from '../src/release-condition-target-exchange.js';

const snapshot = (exports: unknown[], packedFiles: string[], overrides = {}) => ({
  inventoryComplete: true,
  exports,
  packedFiles,
  ...overrides,
});
const profiles = [
  { name: 'esm', mode: 'import', conditions: ['node'], complete: true },
  { name: 'cjs', mode: 'require', conditions: ['node'], complete: true },
] as const;
const compare = (before: unknown, after: unknown, selectedProfiles: unknown = profiles) =>
  compareReleaseConditionTargetExchange({
    packageName: '@ctr/sample',
    before,
    after,
    profiles: selectedProfiles,
  } as never);

describe('release condition target exchange', () => {
  it('reports a reciprocal swap through nested default branches with static evidence', () => {
    const result = compare(
      snapshot(
        [
          {
            subpath: '.',
            target: {
              node: { import: './dist/esm.js', default: './dist/cjs.js' },
              default: './dist/fallback.js',
            },
          },
        ],
        ['dist/esm.js', 'dist/cjs.js', 'dist/fallback.js'],
      ),
      snapshot(
        [
          {
            subpath: '.',
            target: {
              node: { require: './dist/esm.js', default: './dist/cjs.js' },
              default: './dist/fallback.js',
            },
          },
        ],
        ['dist/esm.js', 'dist/cjs.js', 'dist/fallback.js'],
      ),
    );
    expect(result).toMatchObject({
      status: 'complete',
      exchanges: [
        {
          packageName: '@ctr/sample',
          subpath: '.',
          profiles: ['esm', 'cjs'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(result.exchanges[0].before.map((entry) => entry.targetPath)).toEqual([
      'dist/esm.js',
      'dist/cjs.js',
    ]);
    expect(result.exchanges[0].after.map((entry) => entry.targetPath)).toEqual([
      'dist/cjs.js',
      'dist/esm.js',
    ]);
  });

  it('does not report condition reorder when each profile resolves to the same file', () => {
    const old = snapshot(
      [
        {
          subpath: '.',
          target: {
            import: './dist/esm.js',
            require: './dist/cjs.js',
            default: './dist/fallback.js',
          },
        },
      ],
      ['dist/esm.js', 'dist/cjs.js', 'dist/fallback.js'],
    );
    const reordered = snapshot(
      [
        {
          subpath: '.',
          target: {
            require: './dist/cjs.js',
            import: './dist/esm.js',
            default: './dist/fallback.js',
          },
        },
      ],
      ['dist/esm.js', 'dist/cjs.js', 'dist/fallback.js'],
    );
    expect(compare(old, reordered).exchanges).toEqual([]);
  });

  it('compares subpaths independently even when their targets share a file', () => {
    const before = snapshot(
      [
        { subpath: '.', target: { import: './dist/shared.js', require: './dist/cjs.js' } },
        { subpath: './alias', target: { import: './dist/shared.js', require: './dist/cjs.js' } },
      ],
      ['dist/shared.js', 'dist/cjs.js'],
    );
    const after = snapshot(
      [
        { subpath: '.', target: { import: './dist/cjs.js', require: './dist/shared.js' } },
        { subpath: './alias', target: { import: './dist/shared.js', require: './dist/cjs.js' } },
      ],
      ['dist/shared.js', 'dist/cjs.js'],
    );
    expect(compare(before, after).exchanges.map((item) => item.subpath)).toEqual(['.']);
  });

  it('keeps an incomplete caller profile inconclusive', () => {
    const one = snapshot(
      [{ subpath: '.', target: { import: './a.js', require: './b.js' } }],
      ['a.js', 'b.js'],
    );
    const result = compare(one, one, [{ ...profiles[0], complete: false }, profiles[1]]);
    expect(result.status).toBe('inconclusive');
    expect(result.exchanges).toEqual([]);
    expect(result.diagnostics).toContainEqual({
      code: 'incomplete-profile',
      profile: 'esm',
      packageName: '@ctr/sample',
      evidenceLevel: 'static_tool',
    });
  });

  it('uses string array fallbacks only when earlier files are absent', () => {
    const before = snapshot(
      [
        {
          subpath: '.',
          target: { import: ['./dist/not-packed.js', './dist/esm.js'], require: './dist/cjs.js' },
        },
      ],
      ['dist/esm.js', 'dist/cjs.js'],
    );
    const after = snapshot(
      [{ subpath: '.', target: { import: './dist/cjs.js', require: './dist/esm.js' } }],
      ['dist/esm.js', 'dist/cjs.js'],
    );
    expect(compare(before, after).exchanges).toHaveLength(1);
    expect(() =>
      compare(
        snapshot(
          [{ subpath: '.', target: { import: [{ default: './a.js' }], require: './b.js' } }],
          ['a.js', 'b.js'],
        ),
        after,
      ),
    ).toThrow('invalid normalized input');
  });

  it('keeps removed branches and missing selected files separate', () => {
    const before = snapshot(
      [{ subpath: '.', target: { import: './dist/esm.js', require: './dist/cjs.js' } }],
      ['dist/esm.js', 'dist/cjs.js'],
    );
    const after = snapshot(
      [{ subpath: '.', target: { import: './dist/esm.js' } }],
      ['dist/esm.js'],
    );
    const missing = compare(
      before,
      snapshot(
        [{ subpath: '.', target: { import: './dist/esm.js', require: './dist/gone.js' } }],
        ['dist/esm.js'],
      ),
    );
    const removed = compare(before, after);
    expect(removed.exchanges).toEqual([]);
    expect(removed.diagnostics).toContainEqual({
      code: 'unresolved-export',
      side: 'after',
      packageName: '@ctr/sample',
      subpath: '.',
      profile: 'cjs',
      evidenceLevel: 'static_tool',
    });
    expect(missing.diagnostics).toContainEqual({
      code: 'missing-target',
      side: 'after',
      packageName: '@ctr/sample',
      subpath: '.',
      profile: 'cjs',
      targetPath: 'dist/gone.js',
      evidenceLevel: 'static_tool',
    });
  });
});
