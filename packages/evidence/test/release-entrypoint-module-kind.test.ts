import { describe, expect, it } from 'vitest';
import { compareReleaseEntryPointModuleKind } from '../src/release-entrypoint-module-kind.js';

const pkg = (overrides: Record<string, unknown> = {}) => ({
  packageName: 'example',
  inventoryComplete: true,
  targets: [],
  packedFiles: [],
  effectiveTypes: [],
  ...overrides,
});
const target = (
  subpath: string,
  condition: string,
  targetPath: string | null,
  unresolvedPattern?: boolean,
) => ({
  subpath,
  condition,
  targetPath,
  ...(unresolvedPattern ? { unresolvedPattern } : {}),
});
const compare = (base: unknown, head: unknown) =>
  compareReleaseEntryPointModuleKind({ base, head } as never);

describe('release entry point module kind', () => {
  it('compares import and require branches by identity and detects same-path scope type changes', () => {
    const targets = [
      target('.', 'import', 'dist/index.js'),
      target('.', 'require', 'dist/index.cjs'),
    ];
    const result = compare(
      pkg({
        targets,
        packedFiles: ['dist/index.js', 'dist/index.cjs'],
        effectiveTypes: [{ filePath: 'dist/index.js', packageType: 'module' }],
      }),
      pkg({
        targets,
        packedFiles: ['dist/index.js', 'dist/index.cjs'],
        effectiveTypes: [{ filePath: 'dist/index.js', packageType: 'commonjs' }],
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'kind-change',
        packageName: 'example',
        subpath: '.',
        condition: 'import',
        basePath: 'dist/index.js',
        headPath: 'dist/index.js',
        baseKind: 'module',
        headKind: 'commonjs',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('derives explicit extensions and ignores renames that preserve kind', () => {
    const result = compare(
      pkg({
        targets: [target('.', 'import', 'old.mjs'), target('.', 'require', 'old.cjs')],
        packedFiles: ['old.mjs', 'old.cjs'],
      }),
      pkg({
        targets: [target('.', 'import', 'new.mjs'), target('.', 'require', 'new.cjs')],
        packedFiles: ['new.mjs', 'new.cjs'],
      }),
    );
    expect(result).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('uses caller supplied nested package scope types for each file', () => {
    const result = compare(
      pkg({
        targets: [target('./nested', 'import', 'dist/nested/index.js')],
        packedFiles: ['dist/nested/index.js'],
        effectiveTypes: [{ filePath: 'dist/nested/index.js', packageType: 'module' }],
      }),
      pkg({
        targets: [target('./nested', 'import', 'dist/nested/index.js')],
        packedFiles: ['dist/nested/index.js'],
        effectiveTypes: [{ filePath: 'dist/nested/index.js', packageType: 'commonjs' }],
      }),
    );
    expect(result.diagnostics).toMatchObject([
      { code: 'kind-change', baseKind: 'module', headKind: 'commonjs' },
    ]);
  });

  it('keeps absent, declaration, unknown scope and unresolved pattern evidence distinct', () => {
    const base = pkg({
      targets: [target('.', 'import', 'a.js'), target('./types', 'types', 'a.d.ts')],
      packedFiles: ['a.js', 'a.d.ts'],
      effectiveTypes: [{ filePath: 'a.js', packageType: 'module' }],
    });
    const head = pkg({
      targets: [
        target('.', 'import', 'a.js'),
        target('./types', 'types', 'a.d.ts'),
        target('./glob', 'import', null, true),
        target('./missing', 'require', 'missing.cjs'),
      ],
      packedFiles: ['a.js', 'a.d.ts'],
      effectiveTypes: [],
    });
    const result = compare(base, head);
    expect(result.status).toBe('inconclusive');
    expect([...new Set(result.diagnostics.map((d) => d.code))].sort()).toEqual([
      'absent-target',
      'declaration-target',
      'unknown-scope',
      'unresolved-pattern',
    ]);
  });

  it('does not compare targets when either packed inventory is incomplete', () => {
    const result = compare(
      pkg({
        inventoryComplete: false,
        targets: [target('.', 'import', 'a.js')],
        packedFiles: ['a.js'],
      }),
      pkg({ targets: [target('.', 'import', 'a.cjs')], packedFiles: ['a.cjs'] }),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map((d) => d.code)).toEqual(['incomplete-inventory']);
  });
});
