import { describe, expect, it } from 'vitest';
import { compareReleaseSubpathRemoval } from '../src/release-subpath-removal.js';

const pkg = (packageName: string, targets: unknown[] = [], packedFiles: string[] = []) => ({
  packageName,
  inventoryComplete: true,
  targets,
  packedFiles,
});
const entry = (
  subpath: string,
  targetPath: string | null = './dist/file.js',
  condition = 'default',
) => ({
  subpath,
  condition,
  targetPath,
});
const compare = (base: unknown, head: unknown) =>
  compareReleaseSubpathRemoval({ base, head } as never);

describe('release subpath removal', () => {
  it('reports removed root and nested public subpaths', () => {
    const result = compare(
      pkg(
        'pkg',
        [entry('.', './dist/index.js'), entry('./nested/item', './dist/item.js')],
        ['dist/index.js', 'dist/item.js'],
      ),
      pkg('pkg'),
    );
    expect(result.status).toBe('complete');
    expect(
      result.diagnostics.map((item) => [
        'code' in item && item.code,
        'subpath' in item && item.subpath,
      ]),
    ).toEqual([
      ['removed-subpath', '.'],
      ['removed-subpath', './nested/item'],
    ]);
  });

  it('normalizes root shorthand and ignores moved implementations', () => {
    const result = compare(
      pkg('pkg', [entry('./', './dist/old.js')], ['dist/old.js']),
      pkg('pkg', [entry('.', './dist/new.js')], ['dist/new.js']),
    );
    expect(result).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('keeps the same subpath independent for different trusted package identities', () => {
    expect(() =>
      compare(pkg('@scope/a', [entry('./same')]), pkg('@scope/b', [entry('./same')])),
    ).toThrow('invalid normalized input');
    const first = compare(pkg('@scope/a', [entry('./same')]), pkg('@scope/a'));
    const second = compare(pkg('@scope/b'), pkg('@scope/b', [entry('./same')], ['dist/file.js']));
    expect(first.diagnostics.map((item) => item.code)).toEqual(['removed-subpath']);
    expect(second.diagnostics).toEqual([]);
  });

  it('treats explicit null as blocked and excludes it from public subpaths', () => {
    const privateBase = compare(pkg('pkg', [entry('./private', null)]), pkg('pkg'));
    const blockedHead = compare(
      pkg('pkg', [entry('./public')]),
      pkg('pkg', [entry('./public', null)]),
    );
    expect(privateBase).toMatchObject({ status: 'complete', diagnostics: [] });
    expect(blockedHead.diagnostics.map((item) => item.code)).toEqual(['removed-subpath']);
  });

  it('validates blocked entries without adding artificial missing targets', () => {
    const result = compare(
      pkg(
        'pkg',
        [entry('.', './dist/a.js'), entry('./private', './dist/b.js')],
        ['dist/a.js', 'dist/b.js'],
      ),
      pkg(
        'pkg',
        [entry('.', './dist/a.js'), entry('./private', null), entry('./other', null)],
        ['dist/a.js'],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'removed-subpath',
        packageName: 'pkg',
        subpath: './private',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not mask a missing target that resembles a blocked placeholder', () => {
    const result = compare(
      pkg('pkg'),
      pkg('pkg', [entry('./private', null), entry('./public', '__release_subpath_blocked_0.js')]),
    );
    expect(result.diagnostics).toMatchObject([{ code: 'missing-target', subpath: './public' }]);
  });

  it('accepts blocked entries alongside a full packed-file inventory', () => {
    const files = Array.from({ length: 10000 }, (_, i) => `dist/file${i}.js`);
    expect(compare(pkg('pkg'), pkg('pkg', [entry('./private', null)], files)).diagnostics).toEqual(
      [],
    );
  });

  it('reports an actually removed path even when other entries remain', () => {
    const result = compare(
      pkg('pkg', [entry('./gone'), entry('./kept')], ['dist/file.js']),
      pkg('pkg', [entry('./kept')], ['dist/file.js']),
    );
    expect(result.diagnostics.map((item) => 'subpath' in item && item.subpath)).toEqual(['./gone']);
  });

  it('does not report private entries that were never explicitly public', () => {
    expect(compare(pkg('pkg'), pkg('pkg')).diagnostics).toEqual([]);
  });

  it('returns inconclusive for wildcard patterns and unresolved conditional data', () => {
    for (const targets of [
      [entry('./features/*')],
      [{ ...entry('./known'), unresolvedPattern: true }],
    ]) {
      const result = compare(pkg('pkg', targets), pkg('pkg'));
      expect(result.status).toBe('inconclusive');
      expect(result.diagnostics.some((item) => item.code === 'removed-subpath')).toBe(false);
    }
  });

  it('rejects malformed export keys and duplicate normalized roots', () => {
    for (const key of [
      './bad//key',
      './bad/..',
      '../escape',
      '/absolute',
      './bad\\key',
      './bad?query',
    ]) {
      expect(() => compare(pkg('pkg', [entry(key)]), pkg('pkg'))).toThrow(
        'invalid normalized input',
      );
    }
    expect(() => compare(pkg('pkg', [entry('.'), entry('./')]), pkg('pkg'))).toThrow(
      'invalid normalized input',
    );
  });

  it('is deterministic across reordered complete maps', () => {
    const a = pkg('pkg', [entry('./z'), entry('./a')]);
    const b = pkg('pkg', [entry('./a'), entry('./z')]);
    expect(compare(a, pkg('pkg'))).toEqual(compare(b, pkg('pkg')));
  });
});
