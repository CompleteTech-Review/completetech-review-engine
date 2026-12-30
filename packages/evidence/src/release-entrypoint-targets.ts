/** Offline ReleaseGuard check comparing declared entry-point targets to packed files. */
export const RELEASE_ENTRYPOINT_TARGETS_VERSION = '1.0.0';

const MAX_TARGETS = 1000;
const MAX_PACKED_FILES = 10000;
const MAX_PACKAGE_NAME_LENGTH = 214;
const MAX_SUBPATH_LENGTH = 512;
const MAX_CONDITION_LENGTH = 64;
const MAX_PATH_LENGTH = 512;

const PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const SUBPATH_RE =
  /^(?:\.|\.\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*)(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*)$/;
const CONDITION_RE = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const PATH_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const DECLARATION_FILE_RE = /\.d\.(?:[cm]?ts)$/;

export interface ReleaseEntryPointTarget {
  readonly subpath: string;
  readonly condition: string;
  readonly targetPath: string | null;
  readonly unresolvedPattern?: boolean;
}

export interface PackageEntryPointInventory {
  readonly packageName: string;
  readonly inventoryComplete: boolean;
  readonly targets: readonly ReleaseEntryPointTarget[];
  readonly packedFiles: readonly string[];
  readonly unresolvedPatterns?: boolean;
}

export interface CheckReleaseEntryPointTargetsInput {
  readonly base: PackageEntryPointInventory;
  readonly head: PackageEntryPointInventory;
}

export interface EntryPointMissingRecord {
  readonly packageName: string;
  readonly subpath: string;
  readonly condition: string;
  readonly targetPath: string;
  readonly isDeclaration: boolean;
}

export type ReleaseEntryPointDiagnostic =
  | (EntryPointMissingRecord & {
      readonly code: 'missing-target';
      readonly evidenceLevel: 'static_tool';
    })
  | {
      readonly code: 'incomplete-inventory';
      readonly packageName: string;
      readonly side: 'base' | 'head';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unresolved-pattern';
      readonly packageName: string;
      readonly side: 'base' | 'head';
      readonly subpath?: string;
      readonly condition?: string;
      readonly evidenceLevel: 'static_tool';
    };

export interface ReleaseEntryPointTargetsResult {
  readonly validatorVersion: typeof RELEASE_ENTRYPOINT_TARGETS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly ReleaseEntryPointDiagnostic[];
  readonly preexistingOmissions: readonly EntryPointMissingRecord[];
}

interface NormalizedTarget {
  readonly subpath: string;
  readonly condition: string;
  readonly targetPath: string | null;
  readonly unresolvedPattern: boolean;
}

interface NormalizedSnapshot {
  readonly packageName: string;
  readonly inventoryComplete: boolean;
  readonly unresolvedPatterns: boolean;
  readonly targets: Map<string, NormalizedTarget>;
  readonly packedFiles: Set<string>;
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const targetKey = (subpath: string, condition: string): string =>
  JSON.stringify([subpath, condition]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isDeclarationFile = (filePath: string): boolean => DECLARATION_FILE_RE.test(filePath);

function normalizeRelativePath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH) {
    return invalid();
  }
  const stripped = value.startsWith('./') ? value.slice(2) : value;
  if (stripped.length === 0 || stripped.startsWith('/') || stripped.endsWith('/')) {
    return invalid();
  }
  const segments = stripped.split('/');
  for (const segment of segments) {
    if (segment === '.' || segment === '..' || !PATH_SEGMENT_RE.test(segment)) {
      return invalid();
    }
  }
  return segments.join('/');
}

function normalizeSnapshot(value: unknown): NormalizedSnapshot {
  if (!isObject(value)) return invalid();
  const { packageName, inventoryComplete, targets, packedFiles, unresolvedPatterns } = value;
  if (
    typeof packageName !== 'string' ||
    packageName.length > MAX_PACKAGE_NAME_LENGTH ||
    !PACKAGE_NAME_RE.test(packageName) ||
    typeof inventoryComplete !== 'boolean' ||
    (unresolvedPatterns !== undefined && typeof unresolvedPatterns !== 'boolean') ||
    !Array.isArray(targets) ||
    targets.length > MAX_TARGETS ||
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

  const normalizedTargets = new Map<string, NormalizedTarget>();
  for (let i = 0; i < targets.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(targets, i)) return invalid();
    const raw = targets[i];
    if (!isObject(raw)) return invalid();
    const { subpath, condition, targetPath, unresolvedPattern } = raw;
    if (
      typeof subpath !== 'string' ||
      subpath.length > MAX_SUBPATH_LENGTH ||
      !SUBPATH_RE.test(subpath) ||
      typeof condition !== 'string' ||
      condition.length > MAX_CONDITION_LENGTH ||
      !CONDITION_RE.test(condition) ||
      (unresolvedPattern !== undefined && typeof unresolvedPattern !== 'boolean')
    ) {
      return invalid();
    }
    const isUnresolved = unresolvedPattern === true;
    let normalizedPath: string | null;
    if (targetPath === null) {
      if (!isUnresolved) return invalid();
      normalizedPath = null;
    } else {
      normalizedPath = normalizeRelativePath(targetPath);
    }
    const key = targetKey(subpath, condition);
    if (normalizedTargets.has(key)) return invalid();
    normalizedTargets.set(key, {
      subpath,
      condition,
      targetPath: normalizedPath,
      unresolvedPattern: isUnresolved,
    });
  }

  return {
    packageName,
    inventoryComplete,
    unresolvedPatterns: unresolvedPatterns === true,
    targets: normalizedTargets,
    packedFiles: normalizedFiles,
  };
}

function diagnosticOrder(a: ReleaseEntryPointDiagnostic, b: ReleaseEntryPointDiagnostic): number {
  const byCode = compare(a.code, b.code);
  if (byCode !== 0) return byCode;
  const aSubpath = 'subpath' in a && a.subpath !== undefined ? a.subpath : '';
  const bSubpath = 'subpath' in b && b.subpath !== undefined ? b.subpath : '';
  const bySubpath = compare(aSubpath, bSubpath);
  if (bySubpath !== 0) return bySubpath;
  const aCondition = 'condition' in a && a.condition !== undefined ? a.condition : '';
  const bCondition = 'condition' in b && b.condition !== undefined ? b.condition : '';
  const byCondition = compare(aCondition, bCondition);
  if (byCondition !== 0) return byCondition;
  const aSide = 'side' in a ? a.side : '';
  const bSide = 'side' in b ? b.side : '';
  return compare(aSide, bSide);
}

/**
 * Compare declared published entry-point targets for base and head against each
 * snapshot's own complete packed-file inventory. Does not load modules, read files,
 * publish packages, or recommend versions.
 */
export function checkReleaseEntryPointTargets(
  input: CheckReleaseEntryPointTargetsInput,
): ReleaseEntryPointTargetsResult {
  if (!isObject(input)) return invalid();
  const base = normalizeSnapshot(input.base);
  const head = normalizeSnapshot(input.head);
  if (base.packageName !== head.packageName) return invalid();

  const packageName = head.packageName;
  const diagnostics: ReleaseEntryPointDiagnostic[] = [];
  const preexistingOmissions: EntryPointMissingRecord[] = [];
  let inconclusive = false;

  for (const [side, snapshot] of [
    ['base', base],
    ['head', head],
  ] as const) {
    if (!snapshot.inventoryComplete) {
      inconclusive = true;
      diagnostics.push({
        code: 'incomplete-inventory',
        packageName,
        side,
        evidenceLevel: 'static_tool',
      });
    }
    if (snapshot.unresolvedPatterns) {
      inconclusive = true;
      diagnostics.push({
        code: 'unresolved-pattern',
        packageName,
        side,
        evidenceLevel: 'static_tool',
      });
    }
    for (const entry of snapshot.targets.values()) {
      if (entry.unresolvedPattern) {
        inconclusive = true;
        diagnostics.push({
          code: 'unresolved-pattern',
          packageName,
          side,
          subpath: entry.subpath,
          condition: entry.condition,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  const canEvaluateMissing = base.inventoryComplete && head.inventoryComplete;
  if (canEvaluateMissing) {
    for (const [key, headTarget] of head.targets.entries()) {
      if (headTarget.unresolvedPattern || headTarget.targetPath === null) continue;
      if (head.packedFiles.has(headTarget.targetPath)) continue;

      const baseTarget = base.targets.get(key);
      if (base.unresolvedPatterns || baseTarget?.unresolvedPattern) {
        continue;
      }

      const record: EntryPointMissingRecord = {
        packageName,
        subpath: headTarget.subpath,
        condition: headTarget.condition,
        targetPath: headTarget.targetPath,
        isDeclaration: isDeclarationFile(headTarget.targetPath),
      };

      const baseWasMissing =
        baseTarget !== undefined &&
        baseTarget.targetPath !== null &&
        !base.packedFiles.has(baseTarget.targetPath);

      if (baseWasMissing) {
        preexistingOmissions.push(record);
      } else {
        diagnostics.push({
          code: 'missing-target',
          ...record,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  diagnostics.sort(diagnosticOrder);
  preexistingOmissions.sort(
    (a, b) => compare(a.subpath, b.subpath) || compare(a.condition, b.condition),
  );

  return {
    validatorVersion: RELEASE_ENTRYPOINT_TARGETS_VERSION,
    status: inconclusive ? 'inconclusive' : 'complete',
    diagnostics,
    preexistingOmissions,
  };
}
