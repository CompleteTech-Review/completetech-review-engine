/** Offline comparison of bounded conditional package exports and packed files. */
export const RELEASE_CONDITION_TARGET_EXCHANGE_VERSION = '1.0.0';

const MAX_SUBPATHS = 500;
const MAX_CONDITIONS = 1000;
const MAX_DEPTH = 16;
const MAX_PROFILES = 100;
const MAX_PACKED_FILES = 10000;
const MAX_NAME_LENGTH = 128;
const MAX_PATH_LENGTH = 512;
const PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const SUBPATH_RE = /^(?:\.|\.\/[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*)$/;
const CONDITION_RE = /^(?:default|[A-Za-z][A-Za-z0-9._-]{0,63})$/;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

export type ReleaseExportTarget =
  string | readonly ReleaseExportTarget[] | ReleaseExportConditionMap;

export interface ReleaseExportConditionMap {
  readonly [condition: string]: ReleaseExportTarget;
}

export interface ReleaseConditionTargetExchangeSnapshot {
  readonly inventoryComplete: boolean;
  readonly exports: readonly { readonly subpath: string; readonly target: ReleaseExportTarget }[];
  readonly packedFiles: readonly string[];
}

export interface ReleaseConditionTargetExchangeProfile {
  readonly name: string;
  readonly mode: 'import' | 'require';
  readonly conditions: readonly string[];
  readonly complete: boolean;
}

export interface CompareReleaseConditionTargetExchangeInput {
  readonly packageName: string;
  readonly before: ReleaseConditionTargetExchangeSnapshot;
  readonly after: ReleaseConditionTargetExchangeSnapshot;
  readonly profiles: readonly ReleaseConditionTargetExchangeProfile[];
}

export type ReleaseConditionTargetExchangeDiagnostic =
  | {
      readonly code: 'incomplete-inventory';
      readonly side: 'before' | 'after';
      readonly packageName: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-profile';
      readonly profile: string;
      readonly packageName: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'missing-target';
      readonly side: 'before' | 'after';
      readonly packageName: string;
      readonly subpath: string;
      readonly profile: string;
      readonly targetPath: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unresolved-export';
      readonly side: 'before' | 'after';
      readonly packageName: string;
      readonly subpath: string;
      readonly profile: string;
      readonly evidenceLevel: 'static_tool';
    };

export interface ReleaseConditionResolution {
  readonly condition: string;
  readonly targetPath: string;
}

export interface ReleaseConditionTargetExchange {
  readonly packageName: string;
  readonly subpath: string;
  readonly profiles: readonly [string, string];
  readonly before: readonly [ReleaseConditionResolution, ReleaseConditionResolution];
  readonly after: readonly [ReleaseConditionResolution, ReleaseConditionResolution];
  readonly evidenceLevel: 'static_tool';
}

export interface ReleaseConditionTargetExchangeResult {
  readonly validatorVersion: typeof RELEASE_CONDITION_TARGET_EXCHANGE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly ReleaseConditionTargetExchangeDiagnostic[];
  readonly exchanges: readonly ReleaseConditionTargetExchange[];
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
  if (!path || parts.some((part) => !SAFE_SEGMENT_RE.test(part) || part === '.' || part === '..'))
    return invalid();
  return parts.join('/');
}

type NormalizedTarget = string | readonly NormalizedTarget[] | Map<string, NormalizedTarget>;
function normalizeTarget(
  value: unknown,
  budget: { conditions: number },
  depth = 0,
): NormalizedTarget {
  if (depth > MAX_DEPTH) return invalid();
  if (typeof value === 'string') return normalizePath(value);
  if (Array.isArray(value)) {
    if (value.length === 0 || value.length > MAX_CONDITIONS) return invalid();
    return value.map((entry) => {
      if (Array.isArray(entry) || isObject(entry)) return invalid();
      return normalizeTarget(entry, budget, depth + 1);
    });
  }
  if (!isObject(value)) return invalid();
  const entries = Object.entries(value);
  if (entries.length === 0 || budget.conditions + entries.length > MAX_CONDITIONS) return invalid();
  budget.conditions += entries.length;
  const result = new Map<string, NormalizedTarget>();
  for (const [condition, target] of entries) {
    if (!CONDITION_RE.test(condition) || result.has(condition)) return invalid();
    result.set(condition, normalizeTarget(target, budget, depth + 1));
  }
  return result;
}

interface Snapshot {
  inventoryComplete: boolean;
  exports: Map<string, NormalizedTarget>;
  packedFiles: Set<string>;
}
function normalizeSnapshot(value: unknown): Snapshot {
  if (
    !isObject(value) ||
    typeof value.inventoryComplete !== 'boolean' ||
    !Array.isArray(value.exports) ||
    value.exports.length > MAX_SUBPATHS ||
    !Array.isArray(value.packedFiles) ||
    value.packedFiles.length > MAX_PACKED_FILES
  )
    return invalid();
  const exports = new Map<string, NormalizedTarget>();
  for (const entry of value.exports) {
    if (
      !isObject(entry) ||
      typeof entry.subpath !== 'string' ||
      entry.subpath.length > 512 ||
      !SUBPATH_RE.test(entry.subpath) ||
      exports.has(entry.subpath)
    )
      return invalid();
    exports.set(entry.subpath, normalizeTarget(entry.target, { conditions: 0 }));
  }
  const packedFiles = new Set<string>();
  for (const file of value.packedFiles) {
    const path = normalizePath(file);
    if (packedFiles.has(path)) return invalid();
    packedFiles.add(path);
  }
  return { inventoryComplete: value.inventoryComplete, exports, packedFiles };
}

function resolve(
  target: NormalizedTarget,
  active: ReadonlySet<string>,
  files: ReadonlySet<string>,
): ReleaseConditionResolution | null {
  if (typeof target === 'string')
    return files.has(target) ? { condition: 'target', targetPath: target } : null;
  if (!(target instanceof Map)) {
    for (const candidate of target) {
      const selected = resolve(candidate, active, files);
      if (selected) return selected;
    }
    return null;
  }
  for (const [condition, branch] of target) {
    if (condition === 'default' || active.has(condition)) {
      const selected = resolve(branch, active, files);
      return selected
        ? {
            condition:
              selected.condition === 'target' ? condition : `${condition}/${selected.condition}`,
            targetPath: selected.targetPath,
          }
        : null;
    }
  }
  return null;
}

function firstDeclaredPath(target: NormalizedTarget, active: ReadonlySet<string>): string | null {
  if (typeof target === 'string') return target;
  if (!(target instanceof Map)) return target.length ? firstDeclaredPath(target[0]!, active) : null;
  for (const [condition, branch] of target) {
    if (condition === 'default' || active.has(condition)) {
      return firstDeclaredPath(branch, active);
    }
  }
  return null;
}

/** Reports only reciprocal target swaps between profiles on retained subpaths. */
export function compareReleaseConditionTargetExchange(
  input: CompareReleaseConditionTargetExchangeInput,
): ReleaseConditionTargetExchangeResult {
  if (
    !isObject(input) ||
    typeof input.packageName !== 'string' ||
    input.packageName.length > 214 ||
    !PACKAGE_NAME_RE.test(input.packageName) ||
    !Array.isArray(input.profiles) ||
    input.profiles.length > MAX_PROFILES
  )
    return invalid();
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const names = new Set<string>();
  const profiles: ReleaseConditionTargetExchangeProfile[] = [];
  for (const profile of input.profiles) {
    if (
      !isObject(profile) ||
      typeof profile.name !== 'string' ||
      !profile.name ||
      profile.name.length > MAX_NAME_LENGTH ||
      (profile.mode !== 'import' && profile.mode !== 'require') ||
      !Array.isArray(profile.conditions) ||
      profile.conditions.length > MAX_CONDITIONS ||
      typeof profile.complete !== 'boolean' ||
      names.has(profile.name)
    )
      return invalid();
    names.add(profile.name);
    const conditions = new Set<string>();
    for (const condition of profile.conditions) {
      if (
        typeof condition !== 'string' ||
        !CONDITION_RE.test(condition) ||
        condition === 'default' ||
        conditions.has(condition)
      )
        return invalid();
      conditions.add(condition);
    }
    profiles.push({
      name: profile.name,
      mode: profile.mode,
      complete: profile.complete,
      conditions: [...conditions],
    });
  }
  const diagnostics: ReleaseConditionTargetExchangeDiagnostic[] = [];
  const exchanges: ReleaseConditionTargetExchange[] = [];
  for (const side of ['before', 'after'] as const) {
    const snapshot = side === 'before' ? before : after;
    if (!snapshot.inventoryComplete)
      diagnostics.push({
        code: 'incomplete-inventory',
        side,
        packageName: input.packageName,
        evidenceLevel: 'static_tool',
      });
  }
  for (const profile of profiles)
    if (!profile.complete)
      diagnostics.push({
        code: 'incomplete-profile',
        profile: profile.name,
        packageName: input.packageName,
        evidenceLevel: 'static_tool',
      });
  if (diagnostics.length === 0) {
    const subpaths = [...before.exports.keys()]
      .filter((subpath) => after.exports.has(subpath))
      .sort(compare);
    for (const subpath of subpaths) {
      const resolved = new Map<
        string,
        { before: ReleaseConditionResolution; after: ReleaseConditionResolution }
      >();
      for (const profile of profiles) {
        const active = new Set([profile.mode, ...profile.conditions]);
        const beforeTree = before.exports.get(subpath)!;
        const afterTree = after.exports.get(subpath)!;
        const oldTarget = resolve(beforeTree, active, before.packedFiles);
        const newTarget = resolve(afterTree, active, after.packedFiles);
        for (const [side, result, tree, snapshot] of [
          ['before', oldTarget, beforeTree, before],
          ['after', newTarget, afterTree, after],
        ] as const) {
          if (result) continue;
          const candidatePath = firstDeclaredPath(tree, active);
          if (candidatePath && !snapshot.packedFiles.has(candidatePath))
            diagnostics.push({
              code: 'missing-target',
              side,
              packageName: input.packageName,
              subpath,
              profile: profile.name,
              targetPath: candidatePath,
              evidenceLevel: 'static_tool',
            });
          else
            diagnostics.push({
              code: 'unresolved-export',
              side,
              packageName: input.packageName,
              subpath,
              profile: profile.name,
              evidenceLevel: 'static_tool',
            });
        }
        if (oldTarget && newTarget)
          resolved.set(profile.name, { before: oldTarget, after: newTarget });
      }
      if (diagnostics.length) continue;
      for (let i = 0; i < profiles.length; i += 1)
        for (let j = i + 1; j < profiles.length; j += 1) {
          const profileA = profiles[i]!;
          const profileB = profiles[j]!;
          const a = resolved.get(profileA.name)!;
          const b = resolved.get(profileB.name)!;
          if (
            profileA.mode !== profileB.mode &&
            a.before.targetPath !== b.before.targetPath &&
            a.after.targetPath === b.before.targetPath &&
            b.after.targetPath === a.before.targetPath
          ) {
            exchanges.push({
              packageName: input.packageName,
              subpath,
              profiles: [profileA.name, profileB.name],
              before: [a.before, b.before],
              after: [a.after, b.after],
              evidenceLevel: 'static_tool',
            });
          }
        }
    }
  }
  diagnostics.sort(
    (a, b) =>
      compare(a.code, b.code) ||
      compare('subpath' in a ? a.subpath : '', 'subpath' in b ? b.subpath : '') ||
      compare('profile' in a ? a.profile : '', 'profile' in b ? b.profile : '') ||
      compare('side' in a ? a.side : '', 'side' in b ? b.side : ''),
  );
  exchanges.sort(
    (a, b) =>
      compare(a.subpath, b.subpath) ||
      compare(a.profiles[0], b.profiles[0]) ||
      compare(a.profiles[1], b.profiles[1]),
  );
  return {
    validatorVersion: RELEASE_CONDITION_TARGET_EXCHANGE_VERSION,
    status: diagnostics.length ? 'inconclusive' : 'complete',
    diagnostics,
    exchanges,
  };
}
