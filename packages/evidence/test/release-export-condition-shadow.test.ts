import { describe, expect, it } from 'vitest';
import { compareReleaseExportConditionShadow } from '../src/release-export-condition-shadow.js';

const snapshot = (tree: unknown, packedFiles: string[] = []) => ({
  inventoryComplete: true,
  tree,
  packedFiles,
});
const compare = (before: unknown, after: unknown, consumers: unknown) =>
  compareReleaseExportConditionShadow({
    packageName: '@ctr/example',
    subpath: './feature',
    before,
    after,
    consumers,
  } as never);

describe('release export condition shadow', () => {
  it('reports an inserted earlier matching condition while the retained branch remains', () => {
    const result = compare(
      snapshot({ default: './dist/fallback.js', node: './dist/node.js' }, [
        'dist/fallback.js',
        'dist/node.js',
      ]),
      snapshot(
        { browser: './dist/web.js', default: './dist/fallback.js', node: './dist/node.js' },
        ['dist/web.js', 'dist/fallback.js', 'dist/node.js'],
      ),
      [{ name: 'web', conditions: ['browser', 'node'] }],
    );
    expect(result.shadows).toEqual([
      {
        profile: 'web',
        before: { conditionPath: ['default'], targetPath: 'dist/fallback.js' },
        after: { conditionPath: ['browser'], targetPath: 'dist/web.js' },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores inactive additions and lets profiles select separate added branches', () => {
    const result = compare(
      snapshot({ default: './old.js' }, ['old.js']),
      snapshot({ browser: './web.js', node: './server.js', default: './old.js' }, [
        'web.js',
        'server.js',
        'old.js',
      ]),
      [
        { name: 'browser', conditions: ['browser'] },
        { name: 'node', conditions: ['node'] },
        { name: 'other', conditions: [] },
      ],
    );
    expect(result.shadows.map((item) => [item.profile, item.after.targetPath])).toEqual([
      ['browser', 'web.js'],
      ['node', 'server.js'],
    ]);
  });

  it('does not report identical targets or a pure reordering', () => {
    const sameTarget = compare(
      snapshot({ default: './shared.js' }, ['shared.js']),
      snapshot({ browser: './shared.js', default: './shared.js' }, ['shared.js']),
      [{ name: 'web', conditions: ['browser'] }],
    );
    const reorder = compare(
      snapshot({ default: './old.js', browser: './web.js' }, ['old.js', 'web.js']),
      snapshot({ browser: './web.js', default: './old.js' }, ['old.js', 'web.js']),
      [{ name: 'web', conditions: ['browser'] }],
    );
    expect(sameTarget.shadows).toEqual([]);
    expect(reorder.shadows).toEqual([]);
  });

  it('resolves nested defaults and reports selected condition paths', () => {
    const result = compare(
      snapshot({ node: { default: './old.js' }, default: './fallback.js' }, [
        'old.js',
        'fallback.js',
      ]),
      snapshot({ node: { browser: './web.js', default: './old.js' }, default: './fallback.js' }, [
        'web.js',
        'old.js',
        'fallback.js',
      ]),
      [{ name: 'web-node', conditions: ['node', 'browser'] }],
    );
    expect(result.shadows[0]).toMatchObject({
      before: { conditionPath: ['node', 'default'], targetPath: 'old.js' },
      after: { conditionPath: ['node', 'browser'], targetPath: 'web.js' },
    });
  });

  it('preserves null targets and reports a newly selected blocked branch', () => {
    const result = compare(
      snapshot({ default: './old.js' }, ['old.js']),
      snapshot({ browser: null, default: './old.js' }, ['old.js']),
      [{ name: 'web', conditions: ['browser'] }],
    );
    expect(result.shadows[0]).toMatchObject({
      before: { targetPath: 'old.js' },
      after: { conditionPath: ['browser'], targetPath: null },
    });
  });

  it('marks unsupported patterns and incomplete inventories inconclusive without evidence', () => {
    const result = compare(
      snapshot({ default: './old.js' }, ['old.js']),
      snapshot({ './feature/*': './dist/*.js', default: './old.js' }, ['old.js']),
      [{ name: 'web', conditions: ['browser'] }],
    );
    expect(result.status).toBe('inconclusive');
    expect(result.shadows).toEqual([]);
    expect(result.diagnostics).toContainEqual({ code: 'unsupported-pattern', side: 'after' });
  });
});
