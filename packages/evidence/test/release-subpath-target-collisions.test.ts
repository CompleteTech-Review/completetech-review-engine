import { describe, expect, it } from 'vitest';
import {
  RELEASE_SUBPATH_TARGET_COLLISIONS_VERSION,
  compareReleaseSubpathTargetCollisions,
  type ReleaseSubpathInventory,
  type ReleaseSubpathResolution,
} from '../src/release-subpath-target-collisions.js';

const route = (
  subpath: string,
  target: string,
  line: number,
  packageName = '@sample/pkg',
  profile = 'node-import',
): ReleaseSubpathResolution => ({
  packageName,
  profile,
  subpath,
  status: 'resolved',
  target,
  source: { file: 'exports.json', line },
});
const missing = (subpath: string, status: 'missing' | 'unresolved'): ReleaseSubpathResolution => ({
  packageName: '@sample/pkg',
  profile: 'node-import',
  subpath,
  status,
  source: { file: 'exports.json', line: 1 },
});
const inventory = (
  resolutions: ReleaseSubpathResolution[],
  complete = true,
): ReleaseSubpathInventory => ({ complete, resolutions });
const compare = (before: ReleaseSubpathResolution[], after: ReleaseSubpathResolution[]) =>
  compareReleaseSubpathTargetCollisions({ before: inventory(before), after: inventory(after) });

describe('release subpath target collisions', () => {
  it('groups three converging subpaths by package, profile and after target with prior partitions', () => {
    const result = compare(
      [
        route('.', 'dist/index.js', 1),
        route('./feature', 'dist/feature.js', 2),
        route('./legacy', 'dist/legacy.js', 3),
      ],
      [
        route('.', 'dist/shared.js', 11),
        route('./feature', 'dist/shared.js', 12),
        route('./legacy', 'dist/shared.js', 13),
      ],
    );
    expect(result).toEqual({
      comparatorVersion: RELEASE_SUBPATH_TARGET_COLLISIONS_VERSION,
      conclusive: true,
      diagnostics: [
        {
          packageName: '@sample/pkg',
          profile: 'node-import',
          target: 'dist/shared.js',
          subpaths: [
            {
              subpath: '.',
              beforeTarget: 'dist/index.js',
              source: { file: 'exports.json', line: 11 },
            },
            {
              subpath: './feature',
              beforeTarget: 'dist/feature.js',
              source: { file: 'exports.json', line: 12 },
            },
            {
              subpath: './legacy',
              beforeTarget: 'dist/legacy.js',
              source: { file: 'exports.json', line: 13 },
            },
          ],
          previousTargets: ['dist/feature.js', 'dist/index.js', 'dist/legacy.js'],
        },
      ],
    });
  });

  it('keeps an established alias in a newly merged group but records its shared prior partition once', () => {
    const before = [
      route('.', 'dist/index.js', 1),
      route('./index', 'dist/index.js', 2),
      route('./other', 'dist/other.js', 3),
    ];
    const after = before.map((entry, index) => route(entry.subpath, 'dist/shared.js', index + 10));
    expect(compare(before, after).diagnostics[0]).toMatchObject({
      previousTargets: ['dist/index.js', 'dist/other.js'],
      subpaths: [
        { subpath: '.', beforeTarget: 'dist/index.js' },
        { subpath: './index', beforeTarget: 'dist/index.js' },
        { subpath: './other', beforeTarget: 'dist/other.js' },
      ],
    });
    expect(compare(before.slice(0, 2), after.slice(0, 2)).diagnostics).toEqual([]);
  });

  it('does not join equal paths across packages or conditions profiles', () => {
    const before = [
      route('./a', 'old-a.js', 1),
      route('./b', 'old-b.js', 2, '@sample/pkg', 'browser-import'),
      route('./c', 'old-c.js', 3, '@sample/other'),
      route('./d', 'old-d.js', 4, '@sample/pkg', 'node-require'),
    ];
    const after = [
      route('./a', 'same.js', 11, '@sample/pkg', 'node-import'),
      route('./b', 'same.js', 12, '@sample/pkg', 'browser-import'),
      route('./c', 'same.js', 13, '@sample/other', 'node-import'),
      route('./d', 'same.js', 14, '@sample/pkg', 'node-require'),
    ];
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('does not make definite findings from missing, unresolved or newly appearing subpaths', () => {
    expect(
      compare(
        [route('./a', 'a.js', 1), route('./b', 'b.js', 2)],
        [missing('./a', 'missing'), missing('./b', 'unresolved'), route('./new', 'same.js', 3)],
      ).diagnostics,
    ).toEqual([]);
  });

  it('returns no findings when either inventory is incomplete', () => {
    expect(
      compareReleaseSubpathTargetCollisions({
        before: inventory([route('./a', 'a.js', 1)], false),
        after: inventory([route('./a', 'x.js', 2), route('./b', 'x.js', 3)]),
      }),
    ).toEqual({
      comparatorVersion: RELEASE_SUBPATH_TARGET_COLLISIONS_VERSION,
      conclusive: false,
      diagnostics: [],
    });
  });

  it('is deterministic under input permutations and attributes records in subpath order', () => {
    const before = [route('./z', 'z.js', 1), route('./a', 'a.js', 2), route('./m', 'm.js', 3)];
    const after = [route('./z', 'all.js', 9), route('./a', 'all.js', 8), route('./m', 'all.js', 7)];
    expect(compare([...before].reverse(), [...after].reverse())).toEqual(compare(before, after));
  });

  it('rejects malformed records, duplicate identities and invalid boundaries', () => {
    expect(() =>
      compareReleaseSubpathTargetCollisions({ before: null, after: null } as never),
    ).toThrow('invalid normalized input');
    expect(() => compare([route('./a', 'a.js', 0)], [])).toThrow('invalid normalized input');
    expect(() => compare([route('./a', 'a.js', 1), route('./a', 'b.js', 2)], [])).toThrow(
      'invalid normalized input',
    );
    expect(() => compare([], [{ ...missing('./a', 'missing'), target: 'a.js' } as never])).toThrow(
      'invalid normalized input',
    );
    expect(() => compare([], [{ ...route('./a', 'a.js', 1), status: 'missing' } as never])).toThrow(
      'invalid normalized input',
    );
    expect(() => compare([], [route('x'.repeat(1025), 'a.js', 1)])).toThrow(
      'invalid normalized input',
    );
  });

  it('accepts the exact per-label length boundary', () => {
    expect(compare([], [route('x'.repeat(1024), 'target.js', 1)]).conclusive).toBe(true);
  });
});
