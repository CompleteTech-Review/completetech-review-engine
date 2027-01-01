/** Checks caller-resolved declaration targets against complete package file inventories. */
export const RELEASE_PACKAGE_TYPES_TARGETS_VERSION = '1.0.0';
const ENTRY_LIMIT = 1000;
const FILE_LIMIT = 20000;
const TEXT_LIMIT = 512;

export type PackageResolutionProfile = 'import' | 'require';
export interface ResolvedPackageProfile {
  readonly profile: PackageResolutionProfile;
  /** Caller-resolved JavaScript implementation target; null for types-only entries. */
  readonly implementationTarget: string | null;
  /** Caller-resolved declaration target, or null when the profile has no mapping. */
  readonly declarationTarget: string | null;
}
export interface ResolvedPackageEntry {
  readonly packageName: string;
  readonly subpath: string;
  readonly profiles: readonly ResolvedPackageProfile[];
}
export interface PackageFileInventory {
  readonly revision: string;
  readonly complete: boolean;
  readonly files: readonly string[];
}
export interface ReleasePackageTypesTargetsInput {
  readonly before: {
    readonly entries: readonly ResolvedPackageEntry[];
    readonly inventory: PackageFileInventory;
  };
  readonly after: {
    readonly entries: readonly ResolvedPackageEntry[];
    readonly inventory: PackageFileInventory;
  };
}
export type ReleasePackageTypesTargetDiagnostic = {
  readonly code:
    'missing-declaration-mapping' | 'declaration-file-omitted' | 'incomplete-inventory';
  readonly packageName: string;
  readonly subpath: string;
  readonly profile: PackageResolutionProfile;
  readonly implementationTarget: string | null;
  readonly declarationTarget: string | null;
};

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const identity = (entry: Pick<ResolvedPackageEntry, 'packageName' | 'subpath'>): string =>
  JSON.stringify([entry.packageName, entry.subpath]);
function validText(value: unknown, max = TEXT_LIMIT): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    ![...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  );
}
function validPath(value: unknown): value is string {
  return (
    validText(value) &&
    !value.startsWith('/') &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
function normalizeInventory(raw: PackageFileInventory): Set<string> {
  if (
    !raw ||
    typeof raw !== 'object' ||
    !validText(raw.revision, 128) ||
    typeof raw.complete !== 'boolean' ||
    !Array.isArray(raw.files) ||
    raw.files.length > FILE_LIMIT
  )
    return invalid();
  const files = new Set<string>();
  for (const file of raw.files) {
    if (!validPath(file) || files.has(file)) return invalid();
    files.add(file);
  }
  return files;
}
function normalizeEntries(raw: readonly ResolvedPackageEntry[]): Map<string, ResolvedPackageEntry> {
  if (!Array.isArray(raw) || raw.length > ENTRY_LIMIT) return invalid();
  const entries = new Map<string, ResolvedPackageEntry>();
  let profilesSeen = 0;
  for (const value of raw) {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      !validText(value.packageName, 214) ||
      !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(value.packageName) ||
      !validText(value.subpath, 512) ||
      !/^(?:\.|\.\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*)(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*)$/.test(
        value.subpath,
      ) ||
      !Array.isArray(value.profiles) ||
      value.profiles.length < 1 ||
      value.profiles.length > 2
    )
      return invalid();
    const key = identity(value);
    if (entries.has(key)) return invalid();
    const seen = new Set<string>();
    const profiles = (value.profiles as readonly ResolvedPackageProfile[])
      .map((profile: ResolvedPackageProfile) => {
        profilesSeen++;
        if (
          profilesSeen > 2000 ||
          !profile ||
          typeof profile !== 'object' ||
          Array.isArray(profile) ||
          (profile.profile !== 'import' && profile.profile !== 'require') ||
          seen.has(profile.profile) ||
          (profile.implementationTarget !== null && !validPath(profile.implementationTarget)) ||
          (profile.declarationTarget !== null && !validPath(profile.declarationTarget))
        )
          return invalid();
        seen.add(profile.profile);
        return {
          profile: profile.profile,
          implementationTarget: profile.implementationTarget,
          declarationTarget: profile.declarationTarget,
        };
      })
      .sort((a: ResolvedPackageProfile, b: ResolvedPackageProfile) =>
        compare(a.profile, b.profile),
      );
    entries.set(key, { packageName: value.packageName, subpath: value.subpath, profiles });
  }
  return new Map([...entries].sort(([a], [b]) => compare(a, b)));
}

/** Inputs must be authenticated and bound by the caller to the same revisions as their inventories. */
export function checkReleasePackageTypesTargets(input: ReleasePackageTypesTargetsInput): {
  readonly validatorVersion: typeof RELEASE_PACKAGE_TYPES_TARGETS_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly ReleasePackageTypesTargetDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !input.before || !input.after)
    return invalid();
  normalizeInventory(input.before.inventory);
  const afterInventory = normalizeInventory(input.after.inventory);
  const before = normalizeEntries(input.before.entries);
  const after = normalizeEntries(input.after.entries);
  const diagnostics: ReleasePackageTypesTargetDiagnostic[] = [];
  for (const [key, entry] of after) {
    const oldEntry = before.get(key);
    if (!oldEntry) continue;
    for (const current of entry.profiles) {
      const old = oldEntry.profiles.find((item) => item.profile === current.profile);
      if (
        !old ||
        current.implementationTarget === null ||
        !afterInventory.has(current.implementationTarget)
      )
        continue;
      let code: ReleasePackageTypesTargetDiagnostic['code'] | undefined;
      if (current.declarationTarget === null) code = 'missing-declaration-mapping';
      else if (!input.after.inventory.complete) code = 'incomplete-inventory';
      else if (!afterInventory.has(current.declarationTarget)) code = 'declaration-file-omitted';
      if (code)
        diagnostics.push({
          code,
          packageName: entry.packageName,
          subpath: entry.subpath,
          profile: current.profile,
          implementationTarget: current.implementationTarget,
          declarationTarget: current.declarationTarget,
        });
    }
  }
  return {
    validatorVersion: RELEASE_PACKAGE_TYPES_TARGETS_VERSION,
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
