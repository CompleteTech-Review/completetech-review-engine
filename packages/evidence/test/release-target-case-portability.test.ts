import { describe, expect, it } from 'vitest';
import {
  RELEASE_TARGET_CASE_PORTABILITY_VERSION,
  checkReleaseTargetCasePortability,
} from '../src/release-target-case-portability.js';

const pkg = (overrides: Record<string, unknown> = {}) => ({
  packageName: 'example',
  inventoryComplete: true,
  targets: [],
  packedFiles: [],
  ...overrides,
});

const target = (subpath: string, condition: string, targetPath: string | null, extra = {}) => ({
  subpath,
  condition,
  targetPath,
  ...extra,
});

const check = (base: unknown, head: unknown) =>
  checkReleaseTargetCasePortability({ base, head } as never);

describe('release target case portability', () => {
  it('retains exact matches with no diagnostics', () => {
    const result = check(
      pkg({
        targets: [
          target('.', 'import', './dist/index.js'),
          target('.', 'types', './dist/index.d.ts'),
        ],
        packedFiles: ['dist/index.js', 'dist/index.d.ts'],
      }),
      pkg({
        targets: [
          target('.', 'import', './dist/index.js'),
          target('.', 'types', './dist/index.d.ts'),
        ],
        packedFiles: ['./dist/index.js', 'dist/index.d.ts'],
      }),
    );

    expect(result.validatorVersion).toBe(RELEASE_TARGET_CASE_PORTABILITY_VERSION);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    expect(result.preexistingOmissions).toEqual([]);
  });

  it('reports a single ASCII case mismatch alongside missing-target for scoped packages and directory casing', () => {
    const result = check(
      pkg({
        packageName: '@scope/pkg-core',
        targets: [target('./sub', 'import', './dist/sub/index.js')],
        packedFiles: ['dist/sub/index.js'],
      }),
      pkg({
        packageName: '@scope/pkg-core',
        targets: [target('./sub', 'import', './dist/sub/index.js')],
        packedFiles: ['Dist/Sub/index.js'],
      }),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-target',
        packageName: '@scope/pkg-core',
        subpath: './sub',
        condition: 'import',
        targetPath: 'dist/sub/index.js',
        isDeclaration: false,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'target-case-mismatch',
        packageName: '@scope/pkg-core',
        subpath: './sub',
        condition: 'import',
        targetPath: 'dist/sub/index.js',
        isDeclaration: false,
        matchKind: 'single',
        candidatePaths: ['Dist/Sub/index.js'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('marks declaration file case mismatches with isDeclaration true', () => {
    const result = check(
      pkg({
        targets: [
          target('.', 'types', './dist/index.d.ts'),
          target('./esm', 'types', './dist/esm/index.d.mts'),
          target('./cjs', 'types', './dist/cjs/index.d.cts'),
        ],
        packedFiles: ['dist/index.d.ts', 'dist/esm/index.d.mts', 'dist/cjs/index.d.cts'],
      }),
      pkg({
        targets: [
          target('.', 'types', './dist/index.d.ts'),
          target('./esm', 'types', './dist/esm/index.d.mts'),
          target('./cjs', 'types', './dist/cjs/index.d.cts'),
        ],
        packedFiles: ['dist/Index.d.ts', 'dist/ESM/index.d.mts', 'dist/CJS/index.d.cts'],
      }),
    );

    expect(result.status).toBe('complete');
    const mismatches = result.diagnostics.filter((item) => item.code === 'target-case-mismatch');
    expect(mismatches).toEqual([
      {
        code: 'target-case-mismatch',
        packageName: 'example',
        subpath: '.',
        condition: 'types',
        targetPath: 'dist/index.d.ts',
        isDeclaration: true,
        matchKind: 'single',
        candidatePaths: ['dist/Index.d.ts'],
        evidenceLevel: 'static_tool',
      },
      {
        code: 'target-case-mismatch',
        packageName: 'example',
        subpath: './cjs',
        condition: 'types',
        targetPath: 'dist/cjs/index.d.cts',
        isDeclaration: true,
        matchKind: 'single',
        candidatePaths: ['dist/CJS/index.d.cts'],
        evidenceLevel: 'static_tool',
      },
      {
        code: 'target-case-mismatch',
        packageName: 'example',
        subpath: './esm',
        condition: 'types',
        targetPath: 'dist/esm/index.d.mts',
        isDeclaration: true,
        matchKind: 'single',
        candidatePaths: ['dist/ESM/index.d.mts'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports ambiguous candidates in deterministic order when multiple packed spellings collide by ASCII case', () => {
    const result = check(
      pkg({
        targets: [target('.', 'require', './dist/index.cjs')],
        packedFiles: ['dist/index.cjs'],
      }),
      pkg({
        targets: [target('.', 'require', './dist/index.cjs')],
        packedFiles: ['./dist/index.CJS', 'Dist/index.cjs', 'dist/Index.cjs'],
      }),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-target',
        packageName: 'example',
        subpath: '.',
        condition: 'require',
        targetPath: 'dist/index.cjs',
        isDeclaration: false,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'target-case-mismatch',
        packageName: 'example',
        subpath: '.',
        condition: 'require',
        targetPath: 'dist/index.cjs',
        isDeclaration: false,
        matchKind: 'ambiguous',
        candidatePaths: ['Dist/index.cjs', 'dist/Index.cjs', 'dist/index.CJS'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('handles exact, missing without case match, and missing with case match targets together', () => {
    const result = check(
      pkg({
        targets: [
          target('.', 'import', './dist/exact.js'),
          target('.', 'require', './dist/gone.cjs'),
          target('./case', 'import', './dist/case.js'),
        ],
        packedFiles: ['dist/exact.js', 'dist/gone.cjs', 'dist/case.js'],
      }),
      pkg({
        targets: [
          target('.', 'import', './dist/exact.js'),
          target('.', 'require', './dist/gone.cjs'),
          target('./case', 'import', './dist/case.js'),
        ],
        packedFiles: ['dist/exact.js', 'dist/CASE.js'],
      }),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-target',
        packageName: 'example',
        subpath: '.',
        condition: 'require',
        targetPath: 'dist/gone.cjs',
        isDeclaration: false,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'missing-target',
        packageName: 'example',
        subpath: './case',
        condition: 'import',
        targetPath: 'dist/case.js',
        isDeclaration: false,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'target-case-mismatch',
        packageName: 'example',
        subpath: './case',
        condition: 'import',
        targetPath: 'dist/case.js',
        isDeclaration: false,
        matchKind: 'single',
        candidatePaths: ['dist/CASE.js'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('stays inconclusive and suppresses case mismatch diagnostics for incomplete inventories', () => {
    const result = check(
      pkg({
        targets: [target('.', 'import', './dist/index.js')],
        packedFiles: ['dist/index.js'],
      }),
      pkg({
        inventoryComplete: false,
        targets: [target('.', 'import', './dist/index.js')],
        packedFiles: ['dist/Index.js'],
      }),
    );

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'incomplete-inventory',
        packageName: 'example',
        side: 'head',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not infer wildcard expansion for unresolved patterns and keeps status inconclusive', () => {
    const result = check(
      pkg({
        targets: [target('.', 'import', './dist/index.js')],
        packedFiles: ['dist/index.js'],
      }),
      pkg({
        targets: [
          target('.', 'import', null, { unresolvedPattern: true }),
          target('./concrete', 'import', './dist/concrete.js'),
        ],
        packedFiles: ['dist/Index.js', 'dist/CONCRETE.js'],
      }),
    );

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-target',
        packageName: 'example',
        subpath: './concrete',
        condition: 'import',
        targetPath: 'dist/concrete.js',
        isDeclaration: false,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'target-case-mismatch',
        packageName: 'example',
        subpath: './concrete',
        condition: 'import',
        targetPath: 'dist/concrete.js',
        isDeclaration: false,
        matchKind: 'single',
        candidatePaths: ['dist/CONCRETE.js'],
        evidenceLevel: 'static_tool',
      },
      {
        code: 'unresolved-pattern',
        packageName: 'example',
        side: 'head',
        subpath: '.',
        condition: 'import',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps preexisting omissions separate without silently resolving them', () => {
    const result = check(
      pkg({
        targets: [target('.', 'import', './dist/index.js')],
        packedFiles: ['dist/Index.js'],
      }),
      pkg({
        targets: [target('.', 'import', './dist/index.js')],
        packedFiles: ['dist/Index.js'],
      }),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    expect(result.preexistingOmissions).toEqual([
      {
        packageName: 'example',
        subpath: '.',
        condition: 'import',
        targetPath: 'dist/index.js',
        isDeclaration: false,
      },
    ]);
  });

  it('rejects invalid and out-of-bounds inventories via release-entrypoint-targets', () => {
    const tooManyPackedFiles = Array.from({ length: 10001 }, (_, i) => `dist/f${i}.js`);
    expect(() =>
      check(
        pkg(),
        pkg({
          packedFiles: tooManyPackedFiles,
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() => check(pkg({ packageName: '@scope/a' }), pkg({ packageName: '@scope/b' }))).toThrow(
      'invalid normalized input',
    );

    expect(() =>
      check(
        pkg(),
        pkg({
          targets: [target('.', 'import', './dist/index.js')],
          packedFiles: ['dist/index.js', './dist/index.js'],
        }),
      ),
    ).toThrow('invalid normalized input');
  });

  it('does not mutate caller inputs', () => {
    const base = pkg({
      targets: [target('.', 'import', './dist/index.js')],
      packedFiles: ['dist/index.js'],
    });
    const head = pkg({
      targets: [target('.', 'import', './dist/index.js')],
      packedFiles: ['dist/Index.js', 'Dist/index.js'],
    });
    const baseCopy = structuredClone(base);
    const headCopy = structuredClone(head);

    check(base, head);

    expect(base).toEqual(baseCopy);
    expect(head).toEqual(headCopy);
  });
});
