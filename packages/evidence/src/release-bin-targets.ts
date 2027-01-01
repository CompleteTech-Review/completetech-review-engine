/** Offline ReleaseGuard check comparing named CLI commands to packed files. */
export const RELEASE_BIN_TARGETS_VERSION = '1.0.0';

const MAX_COMMANDS = 1000;
const MAX_PACKED_FILES = 10000;
const MAX_PACKAGE_NAME_LENGTH = 214;
const MAX_COMMAND_NAME_LENGTH = 214;
const MAX_PATH_LENGTH = 512;

const PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const COMMAND_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PATH_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

export interface ReleaseBinCommand {
  readonly name: string;
  readonly targetPath: string;
}

export interface PackageBinInventory {
  readonly packageName: string;
  readonly inventoryComplete: boolean;
  readonly commands: readonly ReleaseBinCommand[];
  readonly packedFiles: readonly string[];
}

export interface CheckReleaseBinTargetsInput {
  readonly base: PackageBinInventory;
  readonly head: PackageBinInventory;
}

export type ReleaseBinTargetDiagnostic =
  | {
      readonly code: 'removed-command';
      readonly packageName: string;
      readonly command: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'missing-target';
      readonly packageName: string;
      readonly command: string;
      readonly targetPath: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-inventory';
      readonly packageName: string;
      readonly side: 'base' | 'head';
      readonly evidenceLevel: 'static_tool';
    };

export interface ReleaseBinTargetsResult {
  readonly validatorVersion: typeof RELEASE_BIN_TARGETS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly ReleaseBinTargetDiagnostic[];
}

interface NormalizedSnapshot {
  readonly packageName: string;
  readonly inventoryComplete: boolean;
  readonly commands: Map<string, string>;
  readonly packedFiles: Set<string>;
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function normalizeRelativePath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH) {
    return invalid();
  }
  const stripped = value.startsWith('./') ? value.slice(2) : value;
  if (stripped.length === 0 || stripped.startsWith('/') || stripped.endsWith('/')) return invalid();
  const segments = stripped.split('/');
  if (
    segments.some(
      (segment) => segment === '.' || segment === '..' || !PATH_SEGMENT_RE.test(segment),
    )
  ) {
    return invalid();
  }
  return segments.join('/');
}

function normalizeSnapshot(value: unknown): NormalizedSnapshot {
  if (!isObject(value)) return invalid();
  const { packageName, inventoryComplete, commands, packedFiles } = value;
  if (
    typeof packageName !== 'string' ||
    packageName.length > MAX_PACKAGE_NAME_LENGTH ||
    !PACKAGE_NAME_RE.test(packageName) ||
    typeof inventoryComplete !== 'boolean' ||
    !Array.isArray(commands) ||
    commands.length > MAX_COMMANDS ||
    !Array.isArray(packedFiles) ||
    packedFiles.length > MAX_PACKED_FILES
  ) {
    return invalid();
  }

  const normalizedFiles = new Set<string>();
  for (let i = 0; i < packedFiles.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(packedFiles, i)) return invalid();
    const file = normalizeRelativePath(packedFiles[i]);
    if (normalizedFiles.has(file)) return invalid();
    normalizedFiles.add(file);
  }

  const normalizedCommands = new Map<string, string>();
  for (let i = 0; i < commands.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(commands, i)) return invalid();
    const command = commands[i];
    if (!isObject(command)) return invalid();
    const { name, targetPath } = command;
    if (
      typeof name !== 'string' ||
      name.length > MAX_COMMAND_NAME_LENGTH ||
      !COMMAND_NAME_RE.test(name)
    ) {
      return invalid();
    }
    const path = normalizeRelativePath(targetPath);
    if (normalizedCommands.has(name)) return invalid();
    normalizedCommands.set(name, path);
  }

  return {
    packageName,
    inventoryComplete,
    commands: normalizedCommands,
    packedFiles: normalizedFiles,
  };
}

/** Compare complete base and head bin maps with their own packed-file inventories. */
export function checkReleaseBinTargets(
  input: CheckReleaseBinTargetsInput,
): ReleaseBinTargetsResult {
  if (!isObject(input)) return invalid();
  const base = normalizeSnapshot(input.base);
  const head = normalizeSnapshot(input.head);
  if (base.packageName !== head.packageName) return invalid();

  const packageName = head.packageName;
  const diagnostics: ReleaseBinTargetDiagnostic[] = [];
  if (!base.inventoryComplete || !head.inventoryComplete) {
    for (const [side, snapshot] of [
      ['base', base],
      ['head', head],
    ] as const) {
      if (!snapshot.inventoryComplete) {
        diagnostics.push({
          code: 'incomplete-inventory',
          packageName,
          side,
          evidenceLevel: 'static_tool',
        });
      }
    }
  } else {
    for (const [name, targetPath] of head.commands) {
      if (!head.packedFiles.has(targetPath)) {
        diagnostics.push({
          code: 'missing-target',
          packageName,
          command: name,
          targetPath,
          evidenceLevel: 'static_tool',
        });
      }
    }
    for (const name of base.commands.keys()) {
      if (!head.commands.has(name)) {
        diagnostics.push({
          code: 'removed-command',
          packageName,
          command: name,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  diagnostics.sort((a, b) => {
    const byCode = compare(a.code, b.code);
    if (byCode !== 0) return byCode;
    const byCommand = compare('command' in a ? a.command : '', 'command' in b ? b.command : '');
    if (byCommand !== 0) return byCommand;
    return compare('side' in a ? a.side : '', 'side' in b ? b.side : '');
  });

  return {
    validatorVersion: RELEASE_BIN_TARGETS_VERSION,
    status: diagnostics.some((item) => item.code === 'incomplete-inventory')
      ? 'inconclusive'
      : 'complete',
    diagnostics,
  };
}
