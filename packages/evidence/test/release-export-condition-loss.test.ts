import { describe, expect, it } from 'vitest';
import { compareReleaseExportConditionLoss } from '../src/release-export-condition-loss.js';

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

const compare = (base: unknown, head: unknown) =>
  compareReleaseExportConditionLoss({ base, head } as never);

describe('release export condition loss', () => {
  it('ignores a moved target when its condition identity remains and all targets ship', () => {
    const result = compare(
      pkg({
        targets: [target('.', 'import', './dist/old.js'), target('.', 'require', './dist/cjs.js')],
        packedFiles: ['dist/old.js', 'dist/cjs.js'],
      }),
      pkg({
        targets: [target('.', 'import', './dist/new.js'), target('.', 'require', './dist/cjs.js')],
        packedFiles: ['dist/new.js', 'dist/cjs.js'],
      }),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('reports a removed condition separately from shipped remaining targets', () => {
    const result = compare(
      pkg({
        targets: [
          target('.', 'import', './dist/index.js'),
          target('.', 'require', './dist/index.cjs'),
          target('.', 'types', './dist/index.d.ts'),
        ],
        packedFiles: ['dist/index.js', 'dist/index.cjs', 'dist/index.d.ts'],
      }),
      pkg({
        targets: [
          target('.', 'import', './dist/index.js'),
          target('.', 'types', './dist/index.d.ts'),
        ],
        packedFiles: ['dist/index.js', 'dist/index.d.ts'],
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-condition',
        packageName: 'example',
        subpath: '.',
        condition: 'require',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('matches conditions by subpath and does not report a removed subpath', () => {
    const result = compare(
      pkg({
        targets: [
          target('.', 'require', './dist/index.cjs'),
          target('./other', 'require', './dist/other.cjs'),
          target('./gone', 'types', './dist/gone.d.ts'),
        ],
        packedFiles: ['dist/index.cjs', 'dist/other.cjs', 'dist/gone.d.ts'],
      }),
      pkg({
        targets: [
          target('.', 'import', './dist/index.js'),
          target('./other', 'require', './dist/other.cjs'),
        ],
        packedFiles: ['dist/index.js', 'dist/other.cjs'],
      }),
    );
    expect(
      result.diagnostics.map((item) => [
        item.code,
        'subpath' in item && item.subpath,
        'condition' in item && item.condition,
      ]),
    ).toEqual([['missing-condition', '.', 'require']]);
  });

  it('reports missing packed artifacts independently from a missing branch', () => {
    const result = compare(
      pkg({
        targets: [
          target('.', 'import', './dist/index.js'),
          target('.', 'require', './dist/index.cjs'),
        ],
        packedFiles: ['dist/index.js', 'dist/index.cjs'],
      }),
      pkg({
        targets: [
          target('.', 'import', './dist/index.js'),
          target('./sub', 'types', './dist/sub.d.ts'),
        ],
        packedFiles: [],
      }),
    );
    expect(result.diagnostics.map((item) => item.code)).toEqual([
      'missing-condition',
      'missing-target',
      'missing-target',
    ]);
  });

  it('marks unresolved patterns inconclusive and suppresses branch comparison', () => {
    const result = compare(
      pkg({
        targets: [target('.', 'require', null, { unresolvedPattern: true })],
        unresolvedPatterns: true,
      }),
      pkg({ targets: [target('.', 'import', './dist/index.js')], packedFiles: ['dist/index.js'] }),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.some((item) => item.code === 'missing-condition')).toBe(false);
    expect(result.diagnostics.some((item) => item.code === 'unresolved-pattern')).toBe(true);
  });

  it('rejects duplicate identities and changed package identity', () => {
    const duplicate = pkg({
      targets: [target('.', 'import', './a.js'), target('.', 'import', './b.js')],
    });
    expect(() => compare(pkg(), duplicate)).toThrow('invalid normalized input');
    expect(() => compare(pkg(), pkg({ packageName: 'other' }))).toThrow('invalid normalized input');
  });
});
