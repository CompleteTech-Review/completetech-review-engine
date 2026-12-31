/** Offline comparison for newly inserted earlier package export conditions. */
export const RELEASE_EXPORT_CONDITION_SHADOW_VERSION = '1.0.0';

const MAX_NODES = 2000;
const MAX_DEPTH = 32;
const MAX_PROFILES = 100;
const MAX_CONDITIONS = 1000;
const MAX_NAME_LENGTH = 128;
const MAX_PATH_LENGTH = 512;
const CONDITION_RE = /^(?:default|[A-Za-z][A-Za-z0-9._-]{0,63})$/;
const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const PACKAGE_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const SUBPATH_RE = /^(?:\.|\.\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*)$/;

export type ReleaseExportConditionTree =
  string | null | { readonly [condition: string]: ReleaseExportConditionTree };

export interface ReleaseExportConditionShadowSnapshot {
  readonly inventoryComplete: boolean;
  readonly tree: ReleaseExportConditionTree;
  readonly packedFiles: readonly string[];
}

export interface ReleaseExportConditionShadowProfile {
  readonly name: string;
  /** Active named conditions. `default` is always eligible. */
  readonly conditions: readonly string[];
}

export interface CompareReleaseExportConditionShadowInput {
  readonly packageName: string;
  readonly subpath: string;
  readonly before: ReleaseExportConditionShadowSnapshot;
  readonly after: ReleaseExportConditionShadowSnapshot;
  readonly consumers: readonly ReleaseExportConditionShadowProfile[];
}

export interface ReleaseExportConditionShadow {
  readonly profile: string;
  readonly before: {
    readonly conditionPath: readonly string[];
    readonly targetPath: string | null;
  };
  readonly after: { readonly conditionPath: readonly string[]; readonly targetPath: string | null };
  readonly evidenceLevel: 'static_tool';
}

export interface ReleaseExportConditionShadowResult {
  readonly validatorVersion: typeof RELEASE_EXPORT_CONDITION_SHADOW_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly {
    readonly code: 'incomplete-inventory' | 'unsupported-pattern';
    readonly side: 'before' | 'after';
  }[];
  readonly shadows: readonly ReleaseExportConditionShadow[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function normalizeTarget(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH)
    return invalid();
  const path = value.startsWith('./') ? value.slice(2) : value;
  const parts = path.split('/');
  if (!path || parts.some((part) => !SEGMENT_RE.test(part) || part === '.' || part === '..'))
    return invalid();
  return parts.join('/');
}

interface NormalizedSnapshot {
  inventoryComplete: boolean;
  tree: ReleaseExportConditionTree;
  packedFiles: Set<string>;
  hasPattern: boolean;
}
function normalizeSnapshot(value: unknown): NormalizedSnapshot {
  if (
    !isRecord(value) ||
    typeof value.inventoryComplete !== 'boolean' ||
    !Array.isArray(value.packedFiles)
  )
    return invalid();
  let nodes = 0;
  let hasPattern = false;
  const visit = (node: unknown, depth: number): ReleaseExportConditionTree => {
    nodes += 1;
    if (nodes > MAX_NODES || depth > MAX_DEPTH) return invalid();
    if (node === null || typeof node === 'string') return normalizeTarget(node);
    if (!isRecord(node)) return invalid();
    const keys = Object.keys(node);
    if (keys.length === 0 || keys.length > MAX_CONDITIONS) return invalid();
    const normalized: Record<string, ReleaseExportConditionTree> = Object.create(null) as Record<
      string,
      ReleaseExportConditionTree
    >;
    for (const key of keys) {
      if (key.includes('*') || key.includes(':')) {
        hasPattern = true;
        continue;
      }
      if (!CONDITION_RE.test(key)) return invalid();
      normalized[key] = visit(node[key], depth + 1);
    }
    return normalized;
  };
  const tree = visit(value.tree, 0);
  const packedFiles = new Set<string>();
  if (value.packedFiles.length > MAX_NODES) return invalid();
  for (const entry of value.packedFiles) {
    const target = normalizeTarget(entry);
    if (target === null || packedFiles.has(target)) return invalid();
    packedFiles.add(target);
  }
  return { inventoryComplete: value.inventoryComplete, tree, packedFiles, hasPattern };
}

interface Selection {
  path: string[];
  target: string | null;
}
function select(tree: ReleaseExportConditionTree, active: Set<string>): Selection | undefined {
  let node = tree;
  const path: string[] = [];
  while (typeof node === 'object' && node !== null) {
    const key = Object.keys(node).find(
      (condition) => condition === 'default' || active.has(condition),
    );
    if (key === undefined) return undefined;
    path.push(key);
    node = node[key] as ReleaseExportConditionTree;
  }
  return { path, target: node };
}

function containsSelection(tree: ReleaseExportConditionTree, selection: Selection): boolean {
  let node = tree;
  for (const condition of selection.path) {
    if (
      typeof node !== 'object' ||
      node === null ||
      !Object.prototype.hasOwnProperty.call(node, condition)
    )
      return false;
    node = node[condition] as ReleaseExportConditionTree;
  }
  return node === selection.target;
}

/** Compare caller-supplied normalized export trees; no package code is loaded. */
export function compareReleaseExportConditionShadow(
  input: CompareReleaseExportConditionShadowInput,
): ReleaseExportConditionShadowResult {
  if (
    !isRecord(input) ||
    typeof input.packageName !== 'string' ||
    !PACKAGE_RE.test(input.packageName) ||
    typeof input.subpath !== 'string' ||
    !SUBPATH_RE.test(input.subpath) ||
    !Array.isArray(input.consumers) ||
    input.consumers.length > MAX_PROFILES
  )
    return invalid();
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const names = new Set<string>();
  const profiles: ReleaseExportConditionShadowProfile[] = [];
  for (const profile of input.consumers) {
    if (
      !isRecord(profile) ||
      typeof profile.name !== 'string' ||
      !profile.name ||
      profile.name.length > MAX_NAME_LENGTH ||
      !Array.isArray(profile.conditions) ||
      profile.conditions.length > MAX_CONDITIONS ||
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
    profiles.push({ name: profile.name, conditions: [...conditions] });
  }
  const diagnostics: ReleaseExportConditionShadowResult['diagnostics'][number][] = [];
  for (const [side, snapshot] of [
    ['before', before],
    ['after', after],
  ] as const) {
    if (!snapshot.inventoryComplete) diagnostics.push({ code: 'incomplete-inventory', side });
    if (snapshot.hasPattern) diagnostics.push({ code: 'unsupported-pattern', side });
  }
  const shadows: ReleaseExportConditionShadow[] = [];
  if (diagnostics.length === 0)
    for (const profile of profiles) {
      const active = new Set(profile.conditions);
      const old = select(before.tree, active);
      const next = select(after.tree, active);
      if (!old || !next || old.target === next.target || !containsSelection(after.tree, old))
        continue;
      // Require a newly added active condition on the winning after path. This excludes reorder-only changes.
      const beforeKeys = new Set<string>();
      const collect = (tree: ReleaseExportConditionTree): void => {
        if (typeof tree !== 'object' || tree === null) return;
        for (const [key, child] of Object.entries(tree)) {
          beforeKeys.add(key);
          collect(child);
        }
      };
      collect(before.tree);
      if (
        !next.path.some(
          (condition) =>
            condition !== 'default' && active.has(condition) && !beforeKeys.has(condition),
        )
      )
        continue;
      if (
        (old.target !== null && !before.packedFiles.has(old.target)) ||
        (next.target !== null && !after.packedFiles.has(next.target))
      )
        continue;
      shadows.push({
        profile: profile.name,
        before: { conditionPath: old.path, targetPath: old.target },
        after: { conditionPath: next.path, targetPath: next.target },
        evidenceLevel: 'static_tool',
      });
    }
  shadows.sort((a, b) => compare(a.profile, b.profile));
  return {
    validatorVersion: RELEASE_EXPORT_CONDITION_SHADOW_VERSION,
    status: diagnostics.length ? 'inconclusive' : 'complete',
    diagnostics,
    shadows,
  };
}
