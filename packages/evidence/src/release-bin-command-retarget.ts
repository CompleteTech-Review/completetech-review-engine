/** Offline comparison of normalized package bin commands across revisions. */
export const RELEASE_BIN_COMMAND_RETARGET_VERSION = '1.0.0';

const MAX_PACKAGES = 500;
const MAX_BINS = 200;
const MAX_FILES = 10000;
const MAX_PACKAGE_NAME_LENGTH = 214;
const MAX_COMMAND_NAME_LENGTH = 128;
const MAX_PATH_LENGTH = 512;
const PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const COMMAND_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

export interface ReleaseBinSourceLocation {
  readonly filePath: string;
  readonly line: number;
}

export interface ReleaseBinCommandEntry {
  readonly commandName: string;
  readonly targetPath: string;
  readonly sourceLocation: ReleaseBinSourceLocation;
}

export interface ReleaseBinCommandPackage {
  readonly packageName: string;
  readonly inventoryComplete: boolean;
  readonly bins: readonly ReleaseBinCommandEntry[];
  readonly files: readonly string[];
}

export interface ReleaseBinCommandSnapshot {
  readonly inventoryComplete: boolean;
  readonly packages: readonly ReleaseBinCommandPackage[];
}

export interface CompareReleaseBinCommandRetargetsInput {
  readonly before: ReleaseBinCommandSnapshot;
  readonly after: ReleaseBinCommandSnapshot;
}

export interface ReleaseBinCommandRetarget {
  readonly packageName: string;
  readonly commandName: string;
  readonly beforeTargetPath: string;
  readonly afterTargetPath: string;
  readonly beforeSourceLocation: ReleaseBinSourceLocation;
  readonly afterSourceLocation: ReleaseBinSourceLocation;
  readonly evidenceLevel: 'static_tool';
}

export interface ReleaseBinCommandMissingTarget {
  readonly packageName: string;
  readonly commandName: string;
  readonly targetPath: string;
  readonly sourceLocation: ReleaseBinSourceLocation;
  readonly evidenceLevel: 'static_tool';
}

export interface ReleaseBinCommandCollision {
  readonly commandName: string;
  readonly packageNames: readonly string[];
  readonly evidenceLevel: 'static_tool';
}

export interface ReleaseBinCommandAlias {
  readonly packageName: string;
  readonly commandName: string;
  readonly targetPath: string;
  readonly sourceLocation: ReleaseBinSourceLocation;
  readonly evidenceLevel: 'static_tool';
}

export type ReleaseBinCommandDiagnostic = {
  readonly code: 'incomplete-inventory';
  readonly side: 'before' | 'after';
  readonly packageName?: string;
  readonly evidenceLevel: 'static_tool';
};

export interface ReleaseBinCommandRetargetsResult {
  readonly validatorVersion: typeof RELEASE_BIN_COMMAND_RETARGET_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly ReleaseBinCommandDiagnostic[];
  readonly retargets: readonly ReleaseBinCommandRetarget[];
  readonly missingTargets: readonly ReleaseBinCommandMissingTarget[];
  readonly collisions: readonly ReleaseBinCommandCollision[];
  readonly newAliases: readonly ReleaseBinCommandAlias[];
}

interface NormalizedBin extends ReleaseBinCommandEntry {
  readonly targetPath: string;
}
interface NormalizedPackage {
  readonly packageName: string;
  readonly inventoryComplete: boolean;
  readonly bins: ReadonlyMap<string, NormalizedBin>;
  readonly files: ReadonlySet<string>;
}
interface NormalizedSnapshot {
  readonly inventoryComplete: boolean;
  readonly packages: ReadonlyMap<string, NormalizedPackage>;
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function normalizePath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH)
    return invalid();
  const path = value.startsWith('./') ? value.slice(2) : value;
  if (path.length === 0 || path.startsWith('/') || path.endsWith('/')) return invalid();
  const parts = path.split('/');
  if (parts.some((part) => part === '.' || part === '..' || !SAFE_SEGMENT_RE.test(part)))
    return invalid();
  return parts.join('/');
}

function normalizeSnapshot(value: unknown): NormalizedSnapshot {
  if (
    !isObject(value) ||
    typeof value.inventoryComplete !== 'boolean' ||
    !Array.isArray(value.packages) ||
    value.packages.length > MAX_PACKAGES
  )
    return invalid();
  const packages = new Map<string, NormalizedPackage>();
  for (let i = 0; i < value.packages.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(value.packages, i)) return invalid();
    const raw = value.packages[i];
    if (
      !isObject(raw) ||
      typeof raw.packageName !== 'string' ||
      raw.packageName.length > MAX_PACKAGE_NAME_LENGTH ||
      !PACKAGE_NAME_RE.test(raw.packageName) ||
      typeof raw.inventoryComplete !== 'boolean' ||
      !Array.isArray(raw.bins) ||
      raw.bins.length > MAX_BINS ||
      !Array.isArray(raw.files) ||
      raw.files.length > MAX_FILES ||
      packages.has(raw.packageName)
    )
      return invalid();
    const bins = new Map<string, NormalizedBin>();
    for (let j = 0; j < raw.bins.length; j += 1) {
      if (!Object.prototype.hasOwnProperty.call(raw.bins, j)) return invalid();
      const bin = raw.bins[j];
      if (
        !isObject(bin) ||
        typeof bin.commandName !== 'string' ||
        bin.commandName.length > MAX_COMMAND_NAME_LENGTH ||
        !COMMAND_NAME_RE.test(bin.commandName) ||
        bins.has(bin.commandName) ||
        !isObject(bin.sourceLocation) ||
        typeof bin.sourceLocation.filePath !== 'string' ||
        bin.sourceLocation.filePath.length === 0 ||
        bin.sourceLocation.filePath.length > MAX_PATH_LENGTH ||
        !Number.isSafeInteger(bin.sourceLocation.line) ||
        (bin.sourceLocation.line as number) < 1
      )
        return invalid();
      bins.set(bin.commandName, {
        commandName: bin.commandName,
        targetPath: normalizePath(bin.targetPath),
        sourceLocation: {
          filePath: normalizePath(bin.sourceLocation.filePath),
          line: bin.sourceLocation.line as number,
        },
      });
    }
    const files = new Set<string>();
    for (let j = 0; j < raw.files.length; j += 1) {
      if (!Object.prototype.hasOwnProperty.call(raw.files, j)) return invalid();
      const path = normalizePath(raw.files[j]);
      if (files.has(path)) return invalid();
      files.add(path);
    }
    packages.set(raw.packageName, {
      packageName: raw.packageName,
      inventoryComplete: raw.inventoryComplete,
      bins,
      files,
    });
  }
  return { inventoryComplete: value.inventoryComplete, packages };
}

/** Compare package-local bin targets against complete shipped-file inventories. */
export function compareReleaseBinCommandRetargets(
  input: CompareReleaseBinCommandRetargetsInput,
): ReleaseBinCommandRetargetsResult {
  if (!isObject(input)) return invalid();
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const diagnostics: ReleaseBinCommandDiagnostic[] = [];
  for (const [side, snapshot] of [
    ['before', before],
    ['after', after],
  ] as const) {
    if (!snapshot.inventoryComplete)
      diagnostics.push({ code: 'incomplete-inventory', side, evidenceLevel: 'static_tool' });
    for (const pkg of snapshot.packages.values())
      if (!pkg.inventoryComplete)
        diagnostics.push({
          code: 'incomplete-inventory',
          side,
          packageName: pkg.packageName,
          evidenceLevel: 'static_tool',
        });
  }
  diagnostics.sort(
    (a, b) => compare(a.side, b.side) || compare(a.packageName ?? '', b.packageName ?? ''),
  );
  const retargets: ReleaseBinCommandRetarget[] = [];
  const missingTargets: ReleaseBinCommandMissingTarget[] = [];
  const collisions: ReleaseBinCommandCollision[] = [];
  const newAliases: ReleaseBinCommandAlias[] = [];
  const ready = (pkg: NormalizedPackage | undefined) =>
    pkg !== undefined &&
    before.inventoryComplete &&
    after.inventoryComplete &&
    pkg.inventoryComplete;
  if (diagnostics.length === 0) {
    const byCommand = new Map<string, string[]>();
    for (const pkg of after.packages.values())
      for (const commandName of pkg.bins.keys())
        byCommand.set(commandName, [...(byCommand.get(commandName) ?? []), pkg.packageName]);
    for (const [commandName, packages] of byCommand)
      if (packages.length > 1)
        collisions.push({
          commandName,
          packageNames: packages.sort(compare),
          evidenceLevel: 'static_tool',
        });
    for (const [packageName, head] of after.packages) {
      const base = before.packages.get(packageName);
      if (!ready(head) || (base !== undefined && !ready(base))) continue;
      for (const bin of head.bins.values()) {
        if (!head.files.has(bin.targetPath))
          missingTargets.push({
            packageName,
            commandName: bin.commandName,
            targetPath: bin.targetPath,
            sourceLocation: bin.sourceLocation,
            evidenceLevel: 'static_tool',
          });
        const old = base?.bins.get(bin.commandName);
        if (
          old &&
          old.targetPath !== bin.targetPath &&
          base?.files.has(old.targetPath) &&
          head.files.has(bin.targetPath)
        )
          retargets.push({
            packageName,
            commandName: bin.commandName,
            beforeTargetPath: old.targetPath,
            afterTargetPath: bin.targetPath,
            beforeSourceLocation: old.sourceLocation,
            afterSourceLocation: bin.sourceLocation,
            evidenceLevel: 'static_tool',
          });
        if (
          !old &&
          [...head.bins.values()].some(
            (other) => other.commandName !== bin.commandName && other.targetPath === bin.targetPath,
          )
        )
          newAliases.push({
            packageName,
            commandName: bin.commandName,
            targetPath: bin.targetPath,
            sourceLocation: bin.sourceLocation,
            evidenceLevel: 'static_tool',
          });
      }
    }
  }
  retargets.sort(
    (a, b) => compare(a.packageName, b.packageName) || compare(a.commandName, b.commandName),
  );
  missingTargets.sort(
    (a, b) => compare(a.packageName, b.packageName) || compare(a.commandName, b.commandName),
  );
  collisions.sort((a, b) => compare(a.commandName, b.commandName));
  newAliases.sort(
    (a, b) => compare(a.packageName, b.packageName) || compare(a.commandName, b.commandName),
  );
  return {
    validatorVersion: RELEASE_BIN_COMMAND_RETARGET_VERSION,
    status: diagnostics.length ? 'inconclusive' : 'complete',
    diagnostics,
    retargets,
    missingTargets,
    collisions,
    newAliases,
  };
}
