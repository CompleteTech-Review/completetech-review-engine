/** Offline comparison of public runtime and declaration entry-point source lineage. */
export const RELEASE_TYPE_RUNTIME_PAIRING_VERSION = '1.0.0';

const MAX_PROFILES = 1000;
const MAX_PACKED_FILES = 10000;
const MAX_LINEAGE = 10000;
const MAX_SOURCES_PER_OUTPUT = 1000;
const MAX_PACKAGE_NAME_LENGTH = 214;
const MAX_SUBPATH_LENGTH = 512;
const MAX_CONDITION_LENGTH = 64;
const MAX_PATH_LENGTH = 512;
const MAX_SOURCE_ID_LENGTH = 512;

const PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const SUBPATH_RE =
  /^(?:\.|\.\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*)(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*)$/;
const CONDITION_RE = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const PATH_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const SOURCE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/;

export interface ReleaseTypeRuntimeProfile {
  readonly subpath: string;
  readonly condition: string;
  readonly runtimePath: string;
  readonly declarationPath: string;
}

export interface ReleaseTypeRuntimeLineage {
  readonly outputPath: string;
  readonly sourceIds: readonly string[];
  /** False for bundled or otherwise only partially attributed output. */
  readonly complete: boolean;
}

export interface ReleaseTypeRuntimeSnapshot {
  readonly packageName: string;
  readonly inventoryComplete: boolean;
  readonly profiles: readonly ReleaseTypeRuntimeProfile[];
  readonly packedFiles: readonly string[];
  readonly lineage: readonly ReleaseTypeRuntimeLineage[];
}

export interface CheckReleaseTypeRuntimePairingInput {
  readonly base: ReleaseTypeRuntimeSnapshot;
  readonly head: ReleaseTypeRuntimeSnapshot;
}

export type ReleaseTypeRuntimePairingDiagnostic =
  | {
      readonly code: 'newly-disjoint-sources';
      readonly packageName: string;
      readonly subpath: string;
      readonly condition: string;
      readonly runtimeSources: readonly string[];
      readonly declarationSources: readonly string[];
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code:
        | 'incomplete-lineage'
        | 'missing-lineage'
        | 'missing-target'
        | 'incomplete-inventory'
        | 'unmatched-profile';
      readonly packageName: string;
      readonly side: 'base' | 'head';
      readonly subpath?: string;
      readonly condition?: string;
      readonly evidenceLevel: 'static_tool';
    };

export interface ReleaseTypeRuntimePairingResult {
  readonly validatorVersion: typeof RELEASE_TYPE_RUNTIME_PAIRING_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly ReleaseTypeRuntimePairingDiagnostic[];
}

interface NormalizedProfile {
  readonly subpath: string;
  readonly condition: string;
  readonly runtimePath: string;
  readonly declarationPath: string;
}
interface NormalizedSnapshot {
  readonly packageName: string;
  readonly inventoryComplete: boolean;
  readonly profiles: Map<string, NormalizedProfile>;
  readonly packedFiles: Set<string>;
  readonly lineage: Map<
    string,
    { readonly sourceIds: readonly string[]; readonly complete: boolean }
  >;
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const key = (subpath: string, condition: string): string => JSON.stringify([subpath, condition]);
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function normalizePath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH)
    return invalid();
  const path = value.startsWith('./') ? value.slice(2) : value;
  if (!path || path.startsWith('/') || path.endsWith('/')) return invalid();
  const segments = path.split('/');
  if (segments.some((part) => part === '.' || part === '..' || !PATH_SEGMENT_RE.test(part)))
    return invalid();
  return segments.join('/');
}

function normalizeSnapshot(value: unknown): NormalizedSnapshot {
  if (!isObject(value)) return invalid();
  const { packageName, inventoryComplete, profiles, packedFiles, lineage } = value;
  if (
    typeof packageName !== 'string' ||
    packageName.length > MAX_PACKAGE_NAME_LENGTH ||
    !PACKAGE_NAME_RE.test(packageName) ||
    typeof inventoryComplete !== 'boolean' ||
    !Array.isArray(profiles) ||
    profiles.length > MAX_PROFILES ||
    !Array.isArray(packedFiles) ||
    packedFiles.length > MAX_PACKED_FILES ||
    !Array.isArray(lineage) ||
    lineage.length > MAX_LINEAGE
  )
    return invalid();

  const normalizedFiles = new Set<string>();
  for (let i = 0; i < packedFiles.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(packedFiles, i)) return invalid();
    const path = normalizePath(packedFiles[i]);
    if (normalizedFiles.has(path)) return invalid();
    normalizedFiles.add(path);
  }
  const normalizedProfiles = new Map<string, NormalizedProfile>();
  for (let i = 0; i < profiles.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(profiles, i) || !isObject(profiles[i]))
      return invalid();
    const profile = profiles[i];
    if (
      typeof profile.subpath !== 'string' ||
      profile.subpath.length > MAX_SUBPATH_LENGTH ||
      !SUBPATH_RE.test(profile.subpath) ||
      typeof profile.condition !== 'string' ||
      profile.condition.length > MAX_CONDITION_LENGTH ||
      !CONDITION_RE.test(profile.condition)
    )
      return invalid();
    const normalized = {
      subpath: profile.subpath,
      condition: profile.condition,
      runtimePath: normalizePath(profile.runtimePath),
      declarationPath: normalizePath(profile.declarationPath),
    };
    const profileKey = key(normalized.subpath, normalized.condition);
    if (normalizedProfiles.has(profileKey)) return invalid();
    normalizedProfiles.set(profileKey, normalized);
  }
  const normalizedLineage = new Map<
    string,
    { readonly sourceIds: readonly string[]; readonly complete: boolean }
  >();
  for (let i = 0; i < lineage.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(lineage, i) || !isObject(lineage[i]))
      return invalid();
    const record = lineage[i];
    const outputPath = normalizePath(record.outputPath);
    if (
      typeof record.complete !== 'boolean' ||
      !Array.isArray(record.sourceIds) ||
      record.sourceIds.length === 0 ||
      record.sourceIds.length > MAX_SOURCES_PER_OUTPUT
    )
      return invalid();
    const sourceIds = new Set<string>();
    for (let j = 0; j < record.sourceIds.length; j++) {
      const id = record.sourceIds[j];
      if (
        !Object.prototype.hasOwnProperty.call(record.sourceIds, j) ||
        typeof id !== 'string' ||
        id.length > MAX_SOURCE_ID_LENGTH ||
        !SOURCE_ID_RE.test(id) ||
        sourceIds.has(id)
      )
        return invalid();
      sourceIds.add(id);
    }
    if (normalizedLineage.has(outputPath)) return invalid();
    normalizedLineage.set(outputPath, {
      sourceIds: [...sourceIds].sort(compare),
      complete: record.complete,
    });
  }
  return {
    packageName,
    inventoryComplete,
    profiles: normalizedProfiles,
    packedFiles: normalizedFiles,
    lineage: normalizedLineage,
  };
}

/** Compare bounded caller-resolved profiles using explicit source identities only. */
export function checkReleaseTypeRuntimePairing(
  input: CheckReleaseTypeRuntimePairingInput,
): ReleaseTypeRuntimePairingResult {
  if (!isObject(input)) return invalid();
  const base = normalizeSnapshot(input.base);
  const head = normalizeSnapshot(input.head);
  if (base.packageName !== head.packageName) return invalid();
  const packageName = head.packageName;
  const diagnostics: ReleaseTypeRuntimePairingDiagnostic[] = [];
  let inconclusive = false;
  const add = (diagnostic: ReleaseTypeRuntimePairingDiagnostic): void => {
    diagnostics.push(diagnostic);
    inconclusive = true;
  };

  for (const [side, snapshot] of [
    ['base', base],
    ['head', head],
  ] as const) {
    if (!snapshot.inventoryComplete)
      add({ code: 'incomplete-inventory', packageName, side, evidenceLevel: 'static_tool' });
    for (const profile of snapshot.profiles.values()) {
      if (!snapshot.inventoryComplete) continue;
      if (
        !snapshot.packedFiles.has(profile.runtimePath) ||
        !snapshot.packedFiles.has(profile.declarationPath)
      ) {
        add({
          code: 'missing-target',
          packageName,
          side,
          subpath: profile.subpath,
          condition: profile.condition,
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      const runtime = snapshot.lineage.get(profile.runtimePath);
      const declaration = snapshot.lineage.get(profile.declarationPath);
      if (!runtime || !declaration) {
        add({
          code: 'missing-lineage',
          packageName,
          side,
          subpath: profile.subpath,
          condition: profile.condition,
          evidenceLevel: 'static_tool',
        });
      } else if (!runtime.complete || !declaration.complete) {
        add({
          code: 'incomplete-lineage',
          packageName,
          side,
          subpath: profile.subpath,
          condition: profile.condition,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  for (const [profileKey, profile] of head.profiles) {
    const prior = base.profiles.get(profileKey);
    if (!prior) {
      add({
        code: 'unmatched-profile',
        packageName,
        side: 'base',
        subpath: profile.subpath,
        condition: profile.condition,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    const br = base.lineage.get(prior.runtimePath),
      bd = base.lineage.get(prior.declarationPath);
    const hr = head.lineage.get(profile.runtimePath),
      hd = head.lineage.get(profile.declarationPath);
    if (
      !base.inventoryComplete ||
      !head.inventoryComplete ||
      !br?.complete ||
      !bd?.complete ||
      !hr?.complete ||
      !hd?.complete ||
      !base.packedFiles.has(prior.runtimePath) ||
      !base.packedFiles.has(prior.declarationPath) ||
      !head.packedFiles.has(profile.runtimePath) ||
      !head.packedFiles.has(profile.declarationPath)
    )
      continue;
    const overlaps = (a: readonly string[], b: readonly string[]) => a.some((id) => b.includes(id));
    const wasDisjoint = !overlaps(br.sourceIds, bd.sourceIds);
    const isDisjoint = !overlaps(hr.sourceIds, hd.sourceIds);
    if (isDisjoint && !wasDisjoint)
      diagnostics.push({
        code: 'newly-disjoint-sources',
        packageName,
        subpath: profile.subpath,
        condition: profile.condition,
        runtimeSources: hr.sourceIds,
        declarationSources: hd.sourceIds,
        evidenceLevel: 'static_tool',
      });
  }
  diagnostics.sort(
    (a, b) =>
      compare(a.code, b.code) ||
      compare('subpath' in a ? (a.subpath ?? '') : '', 'subpath' in b ? (b.subpath ?? '') : '') ||
      compare(
        'condition' in a ? (a.condition ?? '') : '',
        'condition' in b ? (b.condition ?? '') : '',
      ) ||
      compare('side' in a ? a.side : '', 'side' in b ? b.side : ''),
  );
  return {
    validatorVersion: RELEASE_TYPE_RUNTIME_PAIRING_VERSION,
    status: inconclusive ? 'inconclusive' : 'complete',
    diagnostics,
  };
}
