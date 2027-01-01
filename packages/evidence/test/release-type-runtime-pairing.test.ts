import { describe, expect, it } from 'vitest';
import { checkReleaseTypeRuntimePairing } from '../src/release-type-runtime-pairing.js';

const profile = (
  condition = 'import',
  runtimePath = 'dist/index.js',
  declarationPath = 'dist/index.d.ts',
) => ({
  subpath: '.',
  condition,
  runtimePath,
  declarationPath,
});
const snapshot = (overrides: Record<string, unknown> = {}) => ({
  packageName: 'example',
  inventoryComplete: true,
  profiles: [profile()],
  packedFiles: ['dist/index.js', 'dist/index.d.ts'],
  lineage: [
    { outputPath: 'dist/index.js', sourceIds: ['src/index.ts'], complete: true },
    { outputPath: 'dist/index.d.ts', sourceIds: ['src/index.ts'], complete: true },
  ],
  ...overrides,
});
const compare = (base: unknown, head: unknown) =>
  checkReleaseTypeRuntimePairing({ base, head } as never);

describe('release type runtime pairing', () => {
  it('accepts matching source lineage', () => {
    expect(compare(snapshot(), snapshot())).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('detects a declaration file swapped to a disjoint source even when both targets exist', () => {
    const head = snapshot({
      lineage: [
        { outputPath: 'dist/index.js', sourceIds: ['src/runtime.ts'], complete: true },
        { outputPath: 'dist/index.d.ts', sourceIds: ['src/other.ts'], complete: true },
      ],
    });
    expect(compare(snapshot(), head)).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'newly-disjoint-sources',
          subpath: '.',
          condition: 'import',
          runtimeSources: ['src/runtime.ts'],
          declarationSources: ['src/other.ts'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('keeps import and require profiles independent', () => {
    const base = snapshot({
      profiles: [profile('import'), profile('require', 'dist/index.cjs', 'dist/index.d.cts')],
      packedFiles: ['dist/index.js', 'dist/index.d.ts', 'dist/index.cjs', 'dist/index.d.cts'],
      lineage: [
        { outputPath: 'dist/index.js', sourceIds: ['src/esm.ts'], complete: true },
        { outputPath: 'dist/index.d.ts', sourceIds: ['src/esm.ts'], complete: true },
        { outputPath: 'dist/index.cjs', sourceIds: ['src/cjs.ts'], complete: true },
        { outputPath: 'dist/index.d.cts', sourceIds: ['src/cjs.ts'], complete: true },
      ],
    });
    const head = {
      ...base,
      lineage: base.lineage.map((row) =>
        row.outputPath === 'dist/index.d.cts' ? { ...row, sourceIds: ['src/wrong.ts'] } : row,
      ),
    };
    expect(compare(base, head).diagnostics).toMatchObject([
      { code: 'newly-disjoint-sources', condition: 'require' },
    ]);
  });

  it('accepts shared output whose origins overlap', () => {
    const data = snapshot({
      lineage: [
        { outputPath: 'dist/index.js', sourceIds: ['src/a.ts', 'src/shared.ts'], complete: true },
        {
          outputPath: 'dist/index.d.ts',
          sourceIds: ['src/shared.ts', 'src/types.ts'],
          complete: true,
        },
      ],
    });
    expect(compare(data, data).diagnostics).toEqual([]);
  });

  it('ignores output path changes when stable source identities still overlap', () => {
    const head = snapshot({
      profiles: [profile('import', 'build/main.js', 'build/main.d.ts')],
      packedFiles: ['build/main.js', 'build/main.d.ts'],
      lineage: [
        { outputPath: 'build/main.js', sourceIds: ['src/index.ts'], complete: true },
        { outputPath: 'build/main.d.ts', sourceIds: ['src/index.ts'], complete: true },
      ],
    });
    expect(compare(snapshot(), head).diagnostics).toEqual([]);
  });

  it('makes missing and incomplete lineage inconclusive', () => {
    const missing = snapshot({
      lineage: [{ outputPath: 'dist/index.js', sourceIds: ['src/index.ts'], complete: true }],
    });
    expect(compare(snapshot(), missing)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'missing-lineage', side: 'head' }],
    });
    const bundled = snapshot({
      lineage: [
        { outputPath: 'dist/index.js', sourceIds: ['src/index.ts'], complete: true },
        { outputPath: 'dist/index.d.ts', sourceIds: ['src/index.ts'], complete: false },
      ],
    });
    expect(compare(snapshot(), bundled)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'incomplete-lineage', side: 'head' }],
    });
  });

  it('reports unresolved package boundary and missing packed targets as inconclusive', () => {
    expect(() =>
      compare(snapshot({ packageName: 'one' }), snapshot({ packageName: 'two' })),
    ).toThrow('invalid normalized input');
    const absent = snapshot({ packedFiles: ['dist/index.js'] });
    expect(compare(snapshot(), absent)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'missing-target', side: 'head' }],
    });
  });

  it('rejects unsafe paths, duplicate profiles, malformed lineage, and oversized collections', () => {
    for (const path of ['../x.d.ts', '/tmp/x.d.ts', 'dist\\x.d.ts', 'https://x']) {
      expect(() =>
        compare(snapshot(), snapshot({ profiles: [profile('import', path, 'dist/index.d.ts')] })),
      ).toThrow('invalid normalized input');
    }
    expect(() => compare(snapshot(), snapshot({ profiles: [profile(), profile()] }))).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      compare(
        snapshot(),
        snapshot({ lineage: [{ outputPath: 'dist/a.d.ts', sourceIds: [], complete: true }] }),
      ),
    ).toThrow('invalid normalized input');
    expect(() => compare(snapshot(), snapshot({ profiles: Array(1001).fill(profile()) }))).toThrow(
      'invalid normalized input',
    );
  });
});
