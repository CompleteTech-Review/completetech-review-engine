/** Offline comparison of ordered, flat package export condition lists. */
export const RELEASE_CONDITION_ORDER_CHANGE_VERSION = '1.0.0';

const MAX_CONDITIONS = 1000;
const MAX_PROFILES = 100;
const MAX_PACKED_FILES = 10000;
const MAX_NAME_LENGTH = 128;
const MAX_PATH_LENGTH = 512;
const PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const SUBPATH_RE = /^(?:\.|\.\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*)$/;
const CONDITION_RE = /^(?:default|[A-Za-z][A-Za-z0-9._-]{0,63})$/;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

export interface ReleaseConditionTarget {
  readonly condition: string;
  readonly targetPath: string;
}

export interface ReleaseConditionOrderSnapshot {
  readonly inventoryComplete: boolean;
  readonly unresolvedNesting?: boolean;
  readonly conditions: readonly ReleaseConditionTarget[];
  readonly packedFiles: readonly string[];
}

export interface ReleaseConditionConsumerProfile {
  readonly name: string;
  /** Active named conditions. The `default` condition is always eligible. */
  readonly conditions: readonly string[];
}

export interface CompareReleaseConditionOrderChangeInput {
  readonly packageName: string;
  readonly subpath: string;
  readonly before: ReleaseConditionOrderSnapshot;
  readonly after: ReleaseConditionOrderSnapshot;
  readonly consumers: readonly ReleaseConditionConsumerProfile[];
}

export type ReleaseConditionOrderChangeDiagnostic =
  | {
      readonly code: 'incomplete-inventory';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unresolved-nesting';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'missing-target';
      readonly side: 'before' | 'after';
      readonly profile: string;
      readonly condition: string;
      readonly targetPath: string;
      readonly evidenceLevel: 'static_tool';
    };

export interface ReleaseConditionSelection {
  readonly condition: string;
  readonly targetPath: string;
}

export interface ReleaseConditionOrderSwitch {
  readonly profile: string;
  readonly before: ReleaseConditionSelection;
  readonly after: ReleaseConditionSelection;
  readonly evidenceLevel: 'static_tool';
}

export interface ReleaseConditionOrderChangeResult {
  readonly validatorVersion: typeof RELEASE_CONDITION_ORDER_CHANGE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly ReleaseConditionOrderChangeDiagnostic[];
  readonly switches: readonly ReleaseConditionOrderSwitch[];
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
  const parts = path.split('/');
  if (
    path.length === 0 ||
    parts.some((part) => !SAFE_SEGMENT_RE.test(part) || part === '.' || part === '..')
  ) {
    return invalid();
  }
  return parts.join('/');
}

function normalizeSnapshot(value: unknown): {
  inventoryComplete: boolean;
  unresolvedNesting: boolean;
  conditions: readonly ReleaseConditionTarget[];
  packedFiles: ReadonlySet<string>;
} {
  if (!isObject(value)) return invalid();
  const { inventoryComplete, unresolvedNesting, conditions, packedFiles } = value;
  if (
    typeof inventoryComplete !== 'boolean' ||
    (unresolvedNesting !== undefined && typeof unresolvedNesting !== 'boolean') ||
    !Array.isArray(conditions) ||
    conditions.length > MAX_CONDITIONS ||
    !Array.isArray(packedFiles) ||
    packedFiles.length > MAX_PACKED_FILES
  )
    return invalid();

  const seenConditions = new Set<string>();
  const normalizedConditions: ReleaseConditionTarget[] = [];
  for (let i = 0; i < conditions.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(conditions, i)) return invalid();
    const entry = conditions[i];
    if (
      !isObject(entry) ||
      typeof entry.condition !== 'string' ||
      !CONDITION_RE.test(entry.condition)
    )
      return invalid();
    if (seenConditions.has(entry.condition)) return invalid();
    seenConditions.add(entry.condition);
    normalizedConditions.push({
      condition: entry.condition,
      targetPath: normalizePath(entry.targetPath),
    });
  }
  const normalizedFiles = new Set<string>();
  for (let i = 0; i < packedFiles.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(packedFiles, i)) return invalid();
    const path = normalizePath(packedFiles[i]);
    if (normalizedFiles.has(path)) return invalid();
    normalizedFiles.add(path);
  }
  return {
    inventoryComplete,
    unresolvedNesting: unresolvedNesting === true,
    conditions: normalizedConditions,
    packedFiles: normalizedFiles,
  };
}

/** Compare first matching flat conditions for explicit consumers; no module loading occurs. */
export function compareReleaseConditionOrderChange(
  input: CompareReleaseConditionOrderChangeInput,
): ReleaseConditionOrderChangeResult {
  if (!isObject(input)) return invalid();
  const { packageName, subpath, consumers } = input;
  if (
    typeof packageName !== 'string' ||
    packageName.length > 214 ||
    !PACKAGE_NAME_RE.test(packageName) ||
    typeof subpath !== 'string' ||
    subpath.length > 512 ||
    !SUBPATH_RE.test(subpath) ||
    !Array.isArray(consumers) ||
    consumers.length > MAX_PROFILES
  )
    return invalid();
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const profiles = new Set<string>();
  const normalizedProfiles: ReleaseConditionConsumerProfile[] = [];
  for (let i = 0; i < consumers.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(consumers, i)) return invalid();
    const profile = consumers[i];
    if (
      !isObject(profile) ||
      typeof profile.name !== 'string' ||
      profile.name.length === 0 ||
      profile.name.length > MAX_NAME_LENGTH ||
      !Array.isArray(profile.conditions) ||
      profile.conditions.length > MAX_CONDITIONS
    )
      return invalid();
    if (profiles.has(profile.name)) return invalid();
    profiles.add(profile.name);
    const names = new Set<string>();
    for (const condition of profile.conditions) {
      if (
        typeof condition !== 'string' ||
        !CONDITION_RE.test(condition) ||
        condition === 'default' ||
        names.has(condition)
      )
        return invalid();
      names.add(condition);
    }
    normalizedProfiles.push({ name: profile.name, conditions: [...names] });
  }

  const diagnostics: ReleaseConditionOrderChangeDiagnostic[] = [];
  let inconclusive = false;
  for (const [side, snapshot] of [
    ['before', before],
    ['after', after],
  ] as const) {
    if (!snapshot.inventoryComplete) {
      inconclusive = true;
      diagnostics.push({ code: 'incomplete-inventory', side, evidenceLevel: 'static_tool' });
    }
    if (snapshot.unresolvedNesting) {
      inconclusive = true;
      diagnostics.push({ code: 'unresolved-nesting', side, evidenceLevel: 'static_tool' });
    }
  }

  const switches: ReleaseConditionOrderSwitch[] = [];
  const ready =
    before.inventoryComplete &&
    after.inventoryComplete &&
    !before.unresolvedNesting &&
    !after.unresolvedNesting;
  if (ready) {
    for (const profile of normalizedProfiles) {
      const active = new Set(profile.conditions);
      const select = (snapshot: typeof before) =>
        snapshot.conditions.find(
          (entry) => entry.condition === 'default' || active.has(entry.condition),
        );
      const oldSelection = select(before);
      const newSelection = select(after);
      if (oldSelection === undefined || newSelection === undefined) continue;
      const oldPresent = before.packedFiles.has(oldSelection.targetPath);
      const newPresent = after.packedFiles.has(newSelection.targetPath);
      if (!oldPresent || !newPresent) {
        inconclusive = true;
        if (!oldPresent)
          diagnostics.push({
            code: 'missing-target',
            side: 'before',
            profile: profile.name,
            ...oldSelection,
            evidenceLevel: 'static_tool',
          });
        if (!newPresent)
          diagnostics.push({
            code: 'missing-target',
            side: 'after',
            profile: profile.name,
            ...newSelection,
            evidenceLevel: 'static_tool',
          });
        continue;
      }
      if (oldSelection.targetPath !== newSelection.targetPath) {
        switches.push({
          profile: profile.name,
          before: oldSelection,
          after: newSelection,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  diagnostics.sort(
    (a, b) =>
      compare(a.code, b.code) ||
      compare('profile' in a ? a.profile : '', 'profile' in b ? b.profile : '') ||
      compare(a.side, b.side),
  );
  switches.sort((a, b) => compare(a.profile, b.profile));
  return {
    validatorVersion: RELEASE_CONDITION_ORDER_CHANGE_VERSION,
    status: inconclusive ? 'inconclusive' : 'complete',
    diagnostics,
    switches,
  };
}
