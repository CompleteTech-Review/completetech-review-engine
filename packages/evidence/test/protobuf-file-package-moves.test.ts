import { describe, expect, it } from 'vitest';
import { diffProtobufFilePackageMoves } from '../src/protobuf-file-package-moves.js';
import type {
  ProtobufFilePackageInventory,
  ProtobufFilePackageRecord,
} from '../src/protobuf-file-package-moves.js';

const file = (
  path: string,
  symbols: string[],
  goPackage: ProtobufFilePackageRecord['goPackage'] = { importPath: 'example.com/api/v1' },
): ProtobufFilePackageRecord => ({ path, symbols, goPackage });
const inventory = (
  files: ProtobufFilePackageRecord[],
  status: ProtobufFilePackageInventory['status'] = 'complete',
): ProtobufFilePackageInventory => ({ status, files });
const diff = (before: ProtobufFilePackageInventory, after: ProtobufFilePackageInventory) =>
  diffProtobufFilePackageMoves({ before, after });

describe('protobuf file Go package moves', () => {
  it('groups retained symbols by changed import path and detects splits', () => {
    const result = diff(
      inventory([file('old.proto', ['acme.v1.A', 'acme.v1.B'])]),
      inventory([
        file('a.proto', ['acme.v1.A'], { importPath: 'example.com/api/a' }),
        file('b.proto', ['acme.v1.B'], { importPath: 'example.com/api/b' }),
      ]),
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'changed-go-import-path',
        beforeImportPath: 'example.com/api/v1',
        afterImportPath: 'example.com/api/a',
        symbols: ['acme.v1.A'],
      }),
      expect.objectContaining({
        code: 'changed-go-import-path',
        beforeImportPath: 'example.com/api/v1',
        afterImportPath: 'example.com/api/b',
        symbols: ['acme.v1.B'],
      }),
    ]);
  });

  it('ignores a file move preserving the import path and compares aliases separately', () => {
    expect(
      diff(
        inventory([file('old.proto', ['acme.v1.A'])]),
        inventory([file('new.proto', ['acme.v1.A'])]),
      ).diagnostics,
    ).toEqual([]);
    expect(
      diff(
        inventory([
          file('a.proto', ['acme.v1.A'], { importPath: 'example.com/api', alias: 'old' }),
        ]),
        inventory([
          file('a.proto', ['acme.v1.A'], { importPath: 'example.com/api', alias: 'new' }),
        ]),
      ).diagnostics,
    ).toContainEqual(
      expect.objectContaining({
        code: 'changed-go-package-alias',
        beforeAlias: 'old',
        afterAlias: 'new',
        symbols: ['acme.v1.A'],
      }),
    );
  });

  it('matches fully qualified identities, not short names', () => {
    expect(
      diff(
        inventory([file('a.proto', ['one.v1.Record'])]),
        inventory([
          file('a.proto', ['one.v1.Record']),
          file('b.proto', ['two.v1.Record'], { importPath: 'example.com/other' }),
        ]),
      ).diagnostics,
    ).toEqual([]);
  });

  it('marks missing settings, removed options, and incomplete inventories uncertain', () => {
    const absent = diff(
      inventory([file('a.proto', ['acme.v1.A'])]),
      inventory([file('a.proto', ['acme.v1.A'], null)]),
    );
    expect(absent.status).toBe('inconclusive');
    expect(absent.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'go-package-option-removed', symbols: ['acme.v1.A'] }),
    );
    expect(
      diff(
        inventory([{ path: 'a.proto', symbols: ['acme.v1.A'], goPackage: undefined }]),
        inventory([file('a.proto', ['acme.v1.A'])]),
      ).status,
    ).toBe('inconclusive');
    expect(diff(inventory([]), inventory([], 'incomplete')).status).toBe('inconclusive');
  });

  it('rejects duplicate symbol declarations and duplicate files', () => {
    expect(() =>
      diff(
        inventory([file('a.proto', ['acme.v1.A']), file('b.proto', ['acme.v1.A'])]),
        inventory([]),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      diff(inventory([file('a.proto', []), file('a.proto', [])]), inventory([])),
    ).toThrow('invalid normalized input');
  });
});
