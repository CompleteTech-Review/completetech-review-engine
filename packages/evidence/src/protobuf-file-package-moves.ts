/** Offline comparison of normalized protobuf files and explicit Go package options. */
export const PROTOBUF_FILE_PACKAGE_MOVES_VERSION = '1.0.0';

export type ProtobufFilePackageInventoryStatus = 'complete' | 'incomplete' | 'unknown';

export interface ProtobufGoPackageOption {
  readonly importPath: string;
  readonly alias?: string;
}

export interface ProtobufFilePackageRecord {
  readonly path: string;
  readonly symbols: readonly string[];
  /** undefined: generator settings unavailable; null: option explicitly absent. */
  readonly goPackage: ProtobufGoPackageOption | null | undefined;
}

export interface ProtobufFilePackageInventory {
  readonly status: ProtobufFilePackageInventoryStatus;
  readonly files: readonly ProtobufFilePackageRecord[];
}

export type ProtobufFilePackageMoveDiagnostic =
  | {
      readonly code: 'changed-go-import-path';
      readonly beforeImportPath: string;
      readonly afterImportPath: string;
      readonly symbols: readonly string[];
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'changed-go-package-alias';
      readonly beforeImportPath: string;
      readonly afterImportPath: string;
      readonly beforeAlias: string | null;
      readonly afterAlias: string | null;
      readonly symbols: readonly string[];
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'go-package-option-removed' | 'go-package-settings-unknown';
      readonly side: 'before' | 'after';
      readonly symbols: readonly string[];
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufFilePackageMovesResult {
  readonly validatorVersion: typeof PROTOBUF_FILE_PACKAGE_MOVES_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufFilePackageMoveDiagnostic[];
}

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const PATH_RE = /^[A-Za-z0-9][A-Za-z0-9._~+/-]*$/;
const FILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*\.proto$/;
const ALIAS_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function cleanInventory(
  raw: unknown,
): Map<string, { goPackage: ProtobufGoPackageOption | null | undefined }> {
  if (!plain(raw)) return invalid();
  const { status, files } = raw;
  if (
    (status !== 'complete' && status !== 'incomplete' && status !== 'unknown') ||
    !Array.isArray(files) ||
    files.length > 2000
  )
    return invalid();
  const symbols = new Map<string, { goPackage: ProtobufGoPackageOption | null | undefined }>();
  const paths = new Set<string>();
  let total = 0;
  for (let i = 0; i < files.length; i++) {
    if (!(i in files)) return invalid();
    const file = files[i];
    if (!plain(file)) return invalid();
    const { path, symbols: names, goPackage } = file;
    if (
      typeof path !== 'string' ||
      path.length > 512 ||
      !FILE_RE.test(path) ||
      paths.has(path) ||
      !Array.isArray(names)
    )
      return invalid();
    paths.add(path);
    total += names.length;
    if (total > 10000) return invalid();
    let cleanGoPackage: ProtobufGoPackageOption | null | undefined = goPackage as
      ProtobufGoPackageOption | null | undefined;
    if (goPackage !== undefined && goPackage !== null) {
      if (!plain(goPackage)) return invalid();
      const { importPath, alias } = goPackage;
      if (
        typeof importPath !== 'string' ||
        importPath.length > 512 ||
        !PATH_RE.test(importPath) ||
        importPath.includes('//') ||
        importPath.endsWith('/') ||
        (alias !== undefined && (typeof alias !== 'string' || !ALIAS_RE.test(alias)))
      )
        return invalid();
      cleanGoPackage = {
        importPath,
        ...(alias === undefined ? {} : { alias }),
      };
    }
    for (let j = 0; j < names.length; j++) {
      if (!(j in names)) return invalid();
      const fullName = names[j];
      if (
        typeof fullName !== 'string' ||
        fullName.length > 256 ||
        !NAME_RE.test(fullName) ||
        symbols.has(fullName)
      )
        return invalid();
      symbols.set(fullName, { goPackage: cleanGoPackage });
    }
  }
  return symbols;
}

/** Caller must authenticate and bind both normalized inventories to the intended revisions. */
export function diffProtobufFilePackageMoves(input: {
  readonly before: ProtobufFilePackageInventory;
  readonly after: ProtobufFilePackageInventory;
}): ProtobufFilePackageMovesResult {
  if (!plain(input)) return invalid();
  const before = cleanInventory(input.before);
  const after = cleanInventory(input.after);
  const diagnostics: ProtobufFilePackageMoveDiagnostic[] = [];
  let inconclusive = false;
  for (const [side, inventory] of [
    ['before', input.before],
    ['after', input.after],
  ] as const) {
    if (inventory.status !== 'complete') {
      inconclusive = true;
      diagnostics.push({
        code: inventory.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
        side,
        evidenceLevel: 'static_tool',
      });
    }
  }
  const importGroups = new Map<
    string,
    { beforeImportPath: string; afterImportPath: string; symbols: string[] }
  >();
  const aliasGroups = new Map<
    string,
    {
      beforeImportPath: string;
      afterImportPath: string;
      beforeAlias: string | null;
      afterAlias: string | null;
      symbols: string[];
    }
  >();
  for (const fullName of [...before.keys()].filter((name) => after.has(name)).sort(cmp)) {
    const oldOption = before.get(fullName)!.goPackage;
    const newOption = after.get(fullName)!.goPackage;
    if (oldOption === undefined || newOption === undefined) {
      inconclusive = true;
      diagnostics.push({
        code: 'go-package-settings-unknown',
        side: oldOption === undefined ? 'before' : 'after',
        symbols: [fullName],
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    if (oldOption === null || newOption === null) {
      if (oldOption !== newOption) {
        inconclusive = true;
        diagnostics.push({
          code: 'go-package-option-removed',
          side: newOption === null ? 'after' : 'before',
          symbols: [fullName],
          evidenceLevel: 'static_tool',
        });
      }
      continue;
    }
    if (oldOption.importPath !== newOption.importPath) {
      const key = JSON.stringify([oldOption.importPath, newOption.importPath]);
      const group = importGroups.get(key) ?? {
        beforeImportPath: oldOption.importPath,
        afterImportPath: newOption.importPath,
        symbols: [],
      };
      group.symbols.push(fullName);
      importGroups.set(key, group);
    }
    if ((oldOption.alias ?? null) !== (newOption.alias ?? null)) {
      const key = JSON.stringify([
        oldOption.importPath,
        newOption.importPath,
        oldOption.alias ?? null,
        newOption.alias ?? null,
      ]);
      const group = aliasGroups.get(key) ?? {
        beforeImportPath: oldOption.importPath,
        afterImportPath: newOption.importPath,
        beforeAlias: oldOption.alias ?? null,
        afterAlias: newOption.alias ?? null,
        symbols: [],
      };
      group.symbols.push(fullName);
      aliasGroups.set(key, group);
    }
  }
  for (const group of [...importGroups.values()].sort(
    (a, b) =>
      cmp(a.beforeImportPath, b.beforeImportPath) || cmp(a.afterImportPath, b.afterImportPath),
  ))
    diagnostics.push({ code: 'changed-go-import-path', ...group, evidenceLevel: 'static_tool' });
  for (const group of [...aliasGroups.values()].sort(
    (a, b) =>
      cmp(a.beforeImportPath, b.beforeImportPath) ||
      cmp(a.afterImportPath, b.afterImportPath) ||
      cmp(a.beforeAlias ?? '', b.beforeAlias ?? '') ||
      cmp(a.afterAlias ?? '', b.afterAlias ?? ''),
  ))
    diagnostics.push({ code: 'changed-go-package-alias', ...group, evidenceLevel: 'static_tool' });
  return {
    validatorVersion: PROTOBUF_FILE_PACKAGE_MOVES_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
  };
}
