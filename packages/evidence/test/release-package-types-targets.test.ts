import { describe, expect, it } from 'vitest';
import { checkReleasePackageTypesTargets } from '../src/release-package-types-targets.js';

const entry = (
  profiles: {
    profile: 'import' | 'require';
    implementationTarget: string | null;
    declarationTarget: string | null;
  }[],
) => ({ packageName: 'pkg', subpath: '.', profiles });
const profile = (
  profileName: 'import' | 'require',
  declarationTarget: string | null,
  implementationTarget: string | null = 'dist/index.js',
) => ({ profile: profileName, implementationTarget, declarationTarget });
const run = (
  oldProfiles: ReturnType<typeof profile>[],
  newProfiles: ReturnType<typeof profile>[],
  files: string[],
  complete = true,
) =>
  checkReleasePackageTypesTargets({
    before: {
      entries: [entry(oldProfiles)],
      inventory: {
        revision: 'base-1',
        complete: true,
        files: ['dist/index.js', 'dist/index.d.ts'],
      },
    },
    after: { entries: [entry(newProfiles)], inventory: { revision: 'head-2', complete, files } },
  });

describe('release package declaration target inventory check', () => {
  it('accepts a valid declaration rename resolved for the retained entry', () => {
    expect(
      run(
        [profile('import', 'dist/old.d.ts')],
        [profile('import', 'dist/new.d.ts')],
        ['dist/index.js', 'dist/new.d.ts'],
      ).diagnostics,
    ).toEqual([]);
  });
  it('uses import and require resolution profiles independently', () => {
    const result = run(
      [profile('import', 'dist/i.d.ts'), profile('require', 'dist/r.d.ts')],
      [profile('import', 'dist/i.d.ts'), profile('require', 'dist/missing.d.cts')],
      ['dist/index.js', 'dist/i.d.ts'],
    );
    expect(result.diagnostics).toMatchObject([
      {
        code: 'declaration-file-omitted',
        profile: 'require',
        declarationTarget: 'dist/missing.d.cts',
      },
    ]);
  });
  it('checks types-only entries without requiring a JavaScript target', () => {
    expect(
      run(
        [profile('import', 'dist/types.d.ts', null)],
        [profile('import', 'dist/types.d.ts', null)],
        [],
      ).diagnostics,
    ).toEqual([]);
  });
  it('distinguishes no declaration mapping from a mapped file omitted from package contents', () => {
    expect(
      run([profile('import', 'dist/index.d.ts')], [profile('import', null)], ['dist/index.js'])
        .diagnostics[0]?.code,
    ).toBe('missing-declaration-mapping');
    expect(
      run(
        [profile('import', 'dist/index.d.ts')],
        [profile('import', 'dist/index.d.ts')],
        ['dist/index.js'],
      ).diagnostics[0]?.code,
    ).toBe('declaration-file-omitted');
  });
  it('compares package paths case sensitively', () => {
    expect(
      run(
        [profile('import', 'dist/index.d.ts')],
        [profile('import', 'dist/Index.d.ts')],
        ['dist/index.js', 'dist/index.d.ts'],
      ).diagnostics[0]?.code,
    ).toBe('declaration-file-omitted');
  });
  it('marks absence as unproven for incomplete package inventories', () => {
    expect(
      run(
        [profile('import', 'dist/index.d.ts')],
        [profile('import', 'dist/index.d.ts')],
        ['dist/index.js'],
        false,
      ).diagnostics[0]?.code,
    ).toBe('incomplete-inventory');
  });
  it('is deterministic and does not copy untrusted fields', () => {
    const entries = [entry([profile('require', 'dist/z.d.ts'), profile('import', 'dist/a.d.ts')])];
    const input = {
      before: { entries, inventory: { revision: 'base', complete: true, files: [] } },
      after: { entries, inventory: { revision: 'head', complete: true, files: ['dist/index.js'] } },
    };
    const result = checkReleasePackageTypesTargets(input);
    expect(
      checkReleasePackageTypesTargets({
        ...input,
        after: { ...input.after, entries: [...entries].reverse() },
      }),
    ).toEqual(result);
    expect(JSON.stringify(result)).not.toContain('revision');
  });
  it('rejects malformed, duplicate, unbounded, and incomplete structural inputs', () => {
    const valid = {
      before: {
        entries: [entry([profile('import', 'dist/a.d.ts')])],
        inventory: { revision: 'b', complete: true, files: [] },
      },
      after: {
        entries: [entry([profile('import', 'dist/a.d.ts')])],
        inventory: { revision: 'h', complete: true, files: [] },
      },
    };
    for (const bad of [
      {
        ...valid,
        after: { ...valid.after, inventory: { ...valid.after.inventory, revision: '' } },
      },
      {
        ...valid,
        after: { ...valid.after, inventory: { ...valid.after.inventory, files: ['../private'] } },
      },
      {
        ...valid,
        after: {
          ...valid.after,
          entries: [entry([profile('import', 'a.d.ts'), profile('import', 'b.d.ts')])],
        },
      },
      {
        ...valid,
        after: {
          ...valid.after,
          inventory: { ...valid.after.inventory, files: Array(20001).fill('a') },
        },
      },
      { ...valid, after: { ...valid.after, entries: new Array(1) } },
    ])
      expect(() => checkReleasePackageTypesTargets(bad as never)).toThrow(
        'invalid normalized input',
      );
  });
});
