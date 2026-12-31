/**
 * Offline comparison of restic snapshot partitions induced by caller-supplied
 * old and new grouping settings. Snapshot attributes are used only to form
 * groups and are never returned. No restic command or repository is accessed.
 */
export const RESTIC_POLICY_GROUP_MERGERS_VERSION = '1.0.0';

const SNAPSHOT_LIMIT = 10_000;
const POLICY_LIMIT = 1_000;

export type ResticPolicyGroupDimension = 'host' | 'paths' | 'tags';
export type ResticPolicyGroupSetting =
  | { readonly kind: 'explicit'; readonly dimensions: readonly ResticPolicyGroupDimension[] }
  | { readonly kind: 'unknown' };

export interface ResticPolicySnapshot {
  readonly repository: string;
  readonly snapshotId: string;
  readonly host: string;
  readonly paths: readonly string[];
  readonly tags: readonly string[];
}

export interface ResticPolicyGroupPolicy {
  readonly repository: string;
  readonly baseGrouping: ResticPolicyGroupSetting;
  readonly headGrouping: ResticPolicyGroupSetting;
  readonly retentionCount: number;
}

export interface ResticPolicyGroupMergerInput {
  readonly snapshots: readonly ResticPolicySnapshot[];
  readonly policies: readonly ResticPolicyGroupPolicy[];
}

export interface ResticFormerGroup {
  readonly groupId: string;
  readonly snapshotCount: number;
}

export interface ResticPolicyGroupMerger {
  readonly repository: string;
  readonly groupId: string;
  readonly formerGroups: readonly ResticFormerGroup[];
  readonly formerGroupCount: number;
  readonly currentSnapshotCount: number;
  readonly retentionCount: number;
  readonly evidenceLevel: 'model_inferred';
}

export type ResticPolicyGroupUnknownReason = 'unknown-base-grouping' | 'unknown-head-grouping';
export interface ResticPolicyGroupRepositoryResult {
  readonly repository: string;
  readonly status: 'compared' | 'unknown';
  readonly baseGroupCount?: number;
  readonly headGroupCount?: number;
  readonly uncertaintyReasons?: readonly ResticPolicyGroupUnknownReason[];
}

export interface ResticPolicyGroupPartitionChanges {
  readonly splitFormerGroupCount: number;
  readonly mergeCurrentGroupCount: number;
  readonly unchangedGroupCount: number;
}

export interface ResticPolicyGroupMergerReport {
  readonly checkerVersion: typeof RESTIC_POLICY_GROUP_MERGERS_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly repositoryResults: readonly ResticPolicyGroupRepositoryResult[];
  readonly partitionChanges: ResticPolicyGroupPartitionChanges;
  readonly mergers: readonly ResticPolicyGroupMerger[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'The comparison uses only the caller-supplied synthetic snapshot population and grouping settings; it does not inspect a restic repository.',
  'Snapshot host, path, and tag values are input attributes used for partitioning and are not included in the report.',
  'A reported merger means multiple former groups share one current group and therefore compete under the supplied current retention count; no deletion or retention outcome is predicted.',
  'Unknown grouping settings are not inferred, and an explicit empty grouping forms one group per repository containing snapshots.',
  'All observations are model_inferred and do not demonstrate restic execution, backup integrity, or recovery success.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function dense(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index++) if (!(index in value)) return false;
  return true;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);
}

function opaqueValue(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return false;
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code <= 31 || code === 127) return false;
  }
  return true;
}

function dimension(value: unknown): value is ResticPolicyGroupDimension {
  return value === 'host' || value === 'paths' || value === 'tags';
}

function setting(value: unknown): ResticPolicyGroupSetting {
  if (!isRecord(value)) fail();
  if (value.kind === 'unknown') return { kind: 'unknown' };
  if (value.kind !== 'explicit' || !dense(value.dimensions)) fail();
  const unique = new Set<ResticPolicyGroupDimension>();
  for (const item of value.dimensions) {
    if (!dimension(item)) fail();
    unique.add(item);
  }
  return { kind: 'explicit', dimensions: [...unique].sort() };
}

function textArray(value: unknown): readonly string[] {
  if (!dense(value) || value.length > 1000) fail();
  const result: string[] = [];
  for (const item of value) {
    if (!opaqueValue(item)) fail();
    result.push(item);
  }
  return [...new Set(result)].sort();
}

function tupleKey(value: unknown): string {
  return JSON.stringify(value);
}

function normalize(input: unknown): {
  snapshots: ResticPolicySnapshot[];
  policies: ResticPolicyGroupPolicy[];
} {
  if (!isRecord(input) || !dense(input.snapshots) || !dense(input.policies)) fail();
  if (input.snapshots.length > SNAPSHOT_LIMIT || input.policies.length > POLICY_LIMIT) fail();
  const policies: ResticPolicyGroupPolicy[] = [];
  const repositories = new Set<string>();
  for (const item of input.policies) {
    if (!isRecord(item) || !identifier(item.repository) || repositories.has(item.repository))
      fail();
    if (!Number.isSafeInteger(item.retentionCount) || (item.retentionCount as number) < 0) fail();
    repositories.add(item.repository);
    policies.push({
      repository: item.repository,
      baseGrouping: setting(item.baseGrouping),
      headGrouping: setting(item.headGrouping),
      retentionCount: item.retentionCount as number,
    });
  }
  const snapshots: ResticPolicySnapshot[] = [];
  const snapshotIds = new Set<string>();
  for (const item of input.snapshots) {
    if (
      !isRecord(item) ||
      !identifier(item.repository) ||
      !identifier(item.snapshotId) ||
      !repositories.has(item.repository) ||
      !opaqueValue(item.host)
    )
      fail();
    const id = tupleKey([item.repository, item.snapshotId]);
    if (snapshotIds.has(id)) fail();
    snapshotIds.add(id);
    snapshots.push({
      repository: item.repository,
      snapshotId: item.snapshotId,
      host: item.host,
      paths: textArray(item.paths),
      tags: textArray(item.tags),
    });
  }
  policies.sort((a, b) => (a.repository < b.repository ? -1 : a.repository > b.repository ? 1 : 0));
  return { snapshots, policies };
}

function groupKey(
  snapshot: ResticPolicySnapshot,
  dimensions: readonly ResticPolicyGroupDimension[],
): string {
  return tupleKey(
    dimensions.map((item) => {
      if (item === 'host') return snapshot.host;
      if (item === 'paths') return snapshot.paths;
      return snapshot.tags;
    }),
  );
}

function assignIds(groups: Map<string, number>): Map<string, string> {
  return new Map(
    [...groups.keys()]
      .sort()
      .map((key, index) => [key, `group-${String(index + 1).padStart(4, '0')}`]),
  );
}

/** Compare old and new partitions over one bounded, caller-supplied population. */
export function reviewResticPolicyGroupMergers(
  input: ResticPolicyGroupMergerInput,
): ResticPolicyGroupMergerReport {
  const normalized = normalize(input);
  const repositoryResults: ResticPolicyGroupRepositoryResult[] = [];
  const mergers: ResticPolicyGroupMerger[] = [];
  let splitFormerGroupCount = 0;
  let mergeCurrentGroupCount = 0;
  let unchangedGroupCount = 0;

  for (const policy of normalized.policies) {
    const baseGrouping = policy.baseGrouping;
    const headGrouping = policy.headGrouping;
    const reasons: ResticPolicyGroupUnknownReason[] = [];
    if (baseGrouping.kind === 'unknown') reasons.push('unknown-base-grouping');
    if (headGrouping.kind === 'unknown') reasons.push('unknown-head-grouping');
    if (baseGrouping.kind === 'unknown' || headGrouping.kind === 'unknown') {
      repositoryResults.push({
        repository: policy.repository,
        status: 'unknown',
        uncertaintyReasons: reasons,
      });
      continue;
    }
    const snapshots = normalized.snapshots.filter(
      (snapshot) => snapshot.repository === policy.repository,
    );
    const oldGroups = new Map<string, number>();
    const newGroups = new Map<string, number>();
    const overlaps = new Map<string, number>();
    for (const snapshot of snapshots) {
      const oldKey = groupKey(snapshot, baseGrouping.dimensions);
      const newKey = groupKey(snapshot, headGrouping.dimensions);
      oldGroups.set(oldKey, (oldGroups.get(oldKey) ?? 0) + 1);
      newGroups.set(newKey, (newGroups.get(newKey) ?? 0) + 1);
      const overlapKey = tupleKey([oldKey, newKey]);
      overlaps.set(overlapKey, (overlaps.get(overlapKey) ?? 0) + 1);
    }
    const oldIds = assignIds(oldGroups);
    const newIds = assignIds(newGroups);
    const oldToNew = new Map<string, Set<string>>();
    const newToOld = new Map<string, Map<string, number>>();
    for (const [key, count] of overlaps) {
      const [oldKey, newKey] = JSON.parse(key) as [string, string];
      const oldId = oldIds.get(oldKey)!;
      const newId = newIds.get(newKey)!;
      const destinations = oldToNew.get(oldId) ?? new Set<string>();
      destinations.add(newId);
      oldToNew.set(oldId, destinations);
      const sources = newToOld.get(newId) ?? new Map<string, number>();
      sources.set(oldId, count);
      newToOld.set(newId, sources);
    }
    for (const destinations of oldToNew.values())
      if (destinations.size > 1) splitFormerGroupCount++;
    for (const [newId, sources] of newToOld) {
      if (sources.size > 1) {
        mergeCurrentGroupCount++;
        const formerGroups = [...sources]
          .map(([groupId, snapshotCount]) => ({ groupId, snapshotCount }))
          .sort((a, b) => (a.groupId < b.groupId ? -1 : 1));
        mergers.push({
          repository: policy.repository,
          groupId: newId,
          formerGroups,
          formerGroupCount: formerGroups.length,
          currentSnapshotCount: newGroups.get([...newIds].find(([, id]) => id === newId)![0])!,
          retentionCount: policy.retentionCount,
          evidenceLevel: 'model_inferred',
        });
      } else if (sources.size === 1) {
        const oldId = sources.keys().next().value as string;
        if (oldToNew.get(oldId)?.size === 1) unchangedGroupCount++;
      }
    }
    repositoryResults.push({
      repository: policy.repository,
      status: 'compared',
      baseGroupCount: oldGroups.size,
      headGroupCount: newGroups.size,
    });
  }
  mergers.sort((a, b) =>
    a.repository < b.repository
      ? -1
      : a.repository > b.repository
        ? 1
        : a.groupId < b.groupId
          ? -1
          : 1,
  );
  return {
    checkerVersion: RESTIC_POLICY_GROUP_MERGERS_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    repositoryResults,
    partitionChanges: { splitFormerGroupCount, mergeCurrentGroupCount, unchangedGroupCount },
    mergers,
    limitations: [...LIMITATIONS],
  };
}
