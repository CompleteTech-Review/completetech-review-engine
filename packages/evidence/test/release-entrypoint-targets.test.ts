import { describe, expect, it } from 'vitest';
import {
  RELEASE_ENTRYPOINT_TARGETS_VERSION,
  checkReleaseEntryPointTargets,
} from '../src/release-entrypoint-targets.js';

const pkg = (overrides: Record<string, unknown> = {}) => ({
  packageName: 'example',
  inventoryComplete: true,
  targets: [],
  packedFiles: [],
  ...overrides,
});

const target = (
  subpath: string,
  condition: string,
  targetPath: string | null,
  extra: Record<string, unknown> = {},
) => ({
  subpath,
  condition,
  targetPath,
  ...extra,
});

const check = (base: unknown, head: unknown) =>
  checkReleaseEntryPointTargets({ base, head } as never);

describe('release entry point targets', () => {
  it('passes when all base and head targets ship in their own packed-file lists', () => {
    const base = pkg({
      targets: [
        target('.', 'import', './dist/esm/index.js'),
        target('.', 'require', './dist/cjs/index.cjs'),
        target('.', 'types', './dist/index.d.ts'),
      ],
      packedFiles: ['dist/esm/index.js', 'dist/cjs/index.cjs', 'dist/index.d.ts'],
    });
    const head = pkg({
      targets: [
        target('.', 'import', './dist/esm/index.js'),
        target('.', 'require', './dist/cjs/index.cjs'),
        target('.', 'types', './dist/index.d.ts'),
      ],
      packedFiles: ['dist/esm/index.js', 'dist/cjs/index.cjs', 'dist/index.d.ts'],
    });
    const copy = structuredClone({ base, head });
    const result = check(base, head);
    expect(result).toEqual({
      validatorVersion: RELEASE_ENTRYPOINT_TARGETS_VERSION,
      status: 'complete',
      diagnostics: [],
      preexistingOmissions: [],
    });
    expect({ base, head }).toEqual(copy);
  });

  it('distinguishes import and require pointing to different files', () => {
    const base = pkg({
      targets: [
        target('.', 'import', './dist/esm/index.js'),
        target('.', 'require', './dist/cjs/index.cjs'),
      ],
      packedFiles: ['dist/esm/index.js', 'dist/cjs/index.cjs'],
    });
    const head = pkg({
      targets: [
        target('.', 'import', './dist/esm/index.js'),
        target('.', 'require', './dist/cjs/index.cjs'),
      ],
      packedFiles: ['dist/esm/index.js'],
    });
    const result = check(base, head);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-target',
        packageName: 'example',
        subpath: '.',
        condition: 'require',
        targetPath: 'dist/cjs/index.cjs',
        isDeclaration: false,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports a types-only omission including .d.ts, .d.mts and .d.cts declarations', () => {
    const base = pkg({
      targets: [
        target('.', 'import', './dist/index.js'),
        target('.', 'types', './dist/index.d.ts'),
        target('./esm', 'types', './dist/esm.d.mts'),
        target('./cjs', 'types', './dist/cjs.d.cts'),
      ],
      packedFiles: ['dist/index.js', 'dist/index.d.ts', 'dist/esm.d.mts', 'dist/cjs.d.cts'],
    });
    const head = pkg({
      targets: [
        target('.', 'import', './dist/index.js'),
        target('.', 'types', './dist/index.d.ts'),
        target('./esm', 'types', './dist/esm.d.mts'),
        target('./cjs', 'types', './dist/cjs.d.cts'),
      ],
      packedFiles: ['dist/index.js'],
    });
    const result = check(base, head);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-target',
        packageName: 'example',
        subpath: '.',
        condition: 'types',
        targetPath: 'dist/index.d.ts',
        isDeclaration: true,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'missing-target',
        packageName: 'example',
        subpath: './cjs',
        condition: 'types',
        targetPath: 'dist/cjs.d.cts',
        isDeclaration: true,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'missing-target',
        packageName: 'example',
        subpath: './esm',
        condition: 'types',
        targetPath: 'dist/esm.d.mts',
        isDeclaration: true,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not report renamed targets that still ship in head', () => {
    const base = pkg({
      targets: [
        target('.', 'import', './dist/old.js'),
        target('./sub', 'types', './dist/old-sub.d.ts'),
      ],
      packedFiles: ['dist/old.js', 'dist/old-sub.d.ts'],
    });
    const head = pkg({
      targets: [
        target('.', 'import', './dist/new.js'),
        target('./sub', 'types', './dist/new-sub.d.ts'),
      ],
      packedFiles: ['dist/new.js', 'dist/new-sub.d.ts'],
    });
    const result = check(base, head);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    expect(result.preexistingOmissions).toEqual([]);
  });

  it('separates preexisting omissions from newly missing targets', () => {
    const base = pkg({
      targets: [
        target('.', 'import', './dist/already-missing.js'),
        target('./new', 'import', './dist/present.js'),
      ],
      packedFiles: ['dist/present.js'],
    });
    const head = pkg({
      targets: [
        target('.', 'import', './dist/already-missing.js'),
        target('./new', 'import', './dist/present.js'),
      ],
      packedFiles: [],
    });
    const result = check(base, head);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-target',
        packageName: 'example',
        subpath: './new',
        condition: 'import',
        targetPath: 'dist/present.js',
        isDeclaration: false,
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.preexistingOmissions).toEqual([
      {
        packageName: 'example',
        subpath: '.',
        condition: 'import',
        targetPath: 'dist/already-missing.js',
        isDeclaration: false,
      },
    ]);
  });

  it('treats incomplete inventories as inconclusive and suppresses missing-target claims', () => {
    const incompleteHead = pkg({
      inventoryComplete: false,
      targets: [target('.', 'import', './dist/index.js')],
      packedFiles: [],
    });
    const completeBase = pkg({
      targets: [target('.', 'import', './dist/index.js')],
      packedFiles: ['dist/index.js'],
    });
    const headResult = check(completeBase, incompleteHead);
    expect(headResult.status).toBe('inconclusive');
    expect(headResult.diagnostics).toEqual([
      {
        code: 'incomplete-inventory',
        packageName: 'example',
        side: 'head',
        evidenceLevel: 'static_tool',
      },
    ]);

    const incompleteBase = pkg({
      inventoryComplete: false,
      targets: [target('.', 'import', './dist/index.js')],
      packedFiles: [],
    });
    const missingHead = pkg({
      targets: [target('.', 'import', './dist/index.js')],
      packedFiles: [],
    });
    const baseResult = check(incompleteBase, missingHead);
    expect(baseResult.status).toBe('inconclusive');
    expect(baseResult.diagnostics).toEqual([
      {
        code: 'incomplete-inventory',
        packageName: 'example',
        side: 'base',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('treats snapshot-level and target-level unresolved patterns as inconclusive', () => {
    const baseUnresolved = pkg({
      unresolvedPatterns: true,
      targets: [target('.', 'import', './dist/index.js')],
      packedFiles: ['dist/index.js'],
    });
    const headTargetUnresolved = pkg({
      targets: [
        target('.', 'import', './dist/index.js'),
        target('./glob', 'import', null, { unresolvedPattern: true }),
      ],
      packedFiles: [],
    });
    const result = check(baseUnresolved, headTargetUnresolved);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'unresolved-pattern',
        packageName: 'example',
        side: 'base',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'unresolved-pattern',
        packageName: 'example',
        side: 'head',
        subpath: './glob',
        condition: 'import',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('still reports newly missing resolved targets when base is complete and head has another unresolved target', () => {
    const base = pkg({
      targets: [
        target('.', 'import', './dist/index.js'),
        target('./other', 'import', './dist/other.js'),
      ],
      packedFiles: ['dist/index.js', 'dist/other.js'],
    });
    const head = pkg({
      targets: [
        target('.', 'import', './dist/index.js'),
        target('./other', 'import', null, { unresolvedPattern: true }),
      ],
      packedFiles: [],
    });
    const result = check(base, head);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-target',
        packageName: 'example',
        subpath: '.',
        condition: 'import',
        targetPath: 'dist/index.js',
        isDeclaration: false,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'unresolved-pattern',
        packageName: 'example',
        side: 'head',
        subpath: './other',
        condition: 'import',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('normalizes leading ./ consistently and ignores untrusted extra fields', () => {
    const base = pkg({
      targets: [target('.', 'import', 'dist/index.js', { evidenceLevel: 'runtime_verified' })],
      packedFiles: ['./dist/index.js'],
      note: 'private message',
    });
    const head = pkg({
      targets: [target('.', 'import', './dist/index.js')],
      packedFiles: ['dist/index.js'],
    });
    const result = check(base, head);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('private message');
    expect(JSON.stringify(result)).not.toContain('runtime_verified');
  });

  it('is deterministic across input ordering', () => {
    const a = pkg({
      targets: [
        target('./z', 'import', './dist/z.js'),
        target('.', 'types', './dist/index.d.ts'),
        target('.', 'import', './dist/index.js'),
      ],
      packedFiles: [],
    });
    const b = pkg({
      targets: [
        target('.', 'import', './dist/index.js'),
        target('./z', 'import', './dist/z.js'),
        target('.', 'types', './dist/index.d.ts'),
      ],
      packedFiles: [],
    });
    const base = pkg({
      targets: [
        target('.', 'import', './dist/index.js'),
        target('.', 'types', './dist/index.d.ts'),
        target('./z', 'import', './dist/z.js'),
      ],
      packedFiles: ['dist/index.js', 'dist/index.d.ts', 'dist/z.js'],
    });
    expect(check(base, a)).toEqual(check(base, b));
  });

  it('rejects duplicate targets and duplicate packed files after normalization', () => {
    const dupTargets = pkg({
      targets: [target('.', 'import', './dist/a.js'), target('.', 'import', './dist/b.js')],
      packedFiles: ['dist/a.js', 'dist/b.js'],
    });
    expect(() => check(pkg(), dupTargets)).toThrow('invalid normalized input');

    const dupFiles = pkg({
      targets: [],
      packedFiles: ['./dist/index.js', 'dist/index.js'],
    });
    expect(() => check(pkg(), dupFiles)).toThrow('invalid normalized input');
  });

  it('rejects unsafe paths, traversal, schemes, backslashes, and mismatched package names', () => {
    const unsafePaths = [
      '../secret.js',
      './dist/../secret.js',
      '/etc/passwd',
      'C:\\Windows\\win.ini',
      'dist\\index.js',
      'file:///dist/index.js',
      'https://example.com/index.js',
      'dist/index.js\0.txt',
      'dist/index.js?v=1',
      'dist/index.js#hash',
      'dist//index.js',
      'dist/',
      '',
      '.',
      '..',
    ];
    for (const bad of unsafePaths) {
      expect(() => check(pkg(), pkg({ targets: [target('.', 'import', bad)] }))).toThrow(
        'invalid normalized input',
      );
      expect(() => check(pkg(), pkg({ packedFiles: [bad] }))).toThrow('invalid normalized input');
    }

    const unsafeSubpaths = ['../secret', '/abs', './a/../b', './a\\b', './', ''];
    for (const bad of unsafeSubpaths) {
      expect(() => check(pkg(), pkg({ targets: [target(bad, 'import', './dist/a.js')] }))).toThrow(
        'invalid normalized input',
      );
    }

    expect(() => check(pkg({ packageName: 'pkg-a' }), pkg({ packageName: 'pkg-b' }))).toThrow(
      'invalid normalized input',
    );
  });

  it('rejects malformed, sparse, null-target without unresolved flag, and oversized inputs', () => {
    const invalidInputs = [
      null,
      {},
      pkg({ inventoryComplete: 'yes' }),
      pkg({ unresolvedPatterns: 'no' }),
      pkg({ targets: [target('.', 'import', null)] }),
      pkg({ targets: [target('.', 'bad condition', './dist/a.js')] }),
      pkg({ targets: new Array(1) }),
      pkg({ packedFiles: new Array(1) }),
      pkg({ targets: Array(1001).fill(target('.', 'import', './dist/a.js')) }),
      pkg({ packedFiles: Array(10001).fill('dist/a.js') }),
    ];
    for (const item of invalidInputs) {
      expect(() => check(pkg(), item)).toThrow('invalid normalized input');
    }
  });
});
