import { type DbtSnapshotDeletionSource } from './dbt-snapshot-deletion-coverage.js';

/** Offline comparison of surviving classified dbt snapshots for direct upstream relation retargets. */
export const DBT_SNAPSHOT_SOURCE_RETARGET_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const ID_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./-]{0,511}$/;
const FILE_PATTERN = /^[A-Za-z0-9_./-]{1,256}$/;
const TEXT_LIMIT = 256;

export type DbtSnapshotUpstreamKind = 'model' | 'source';

export interface DbtSnapshotSourceRef {
  readonly unique_id: string;
  readonly resource_type: DbtSnapshotUpstreamKind;
  /** Optional display label (e.g. name or alias); never used as identity. */
  readonly label?: string;
  /** Optional normalized metadata digest or token; changes alone are not retargets. */
  readonly metadataHash?: string;
  readonly source: DbtSnapshotDeletionSource;
}

export interface DbtClassifiedSnapshotRecord {
  readonly unique_id: string;
  readonly resource_type: 'snapshot';
  /** Optional display label (e.g. name or alias); never used as identity. */
  readonly label?: string;
  readonly source: DbtSnapshotDeletionSource;
  /**
   * Direct upstream dependency IDs.
   * `undefined` means direct lineage was not captured (incomplete).
   * An empty array means capture succeeded and reported zero direct dependencies.
   */
  readonly dependsOnNodes?: readonly string[];
}

export interface DbtSnapshotSourceCapture {
  /** False means absence cannot establish removal or unchanged lineage. */
  readonly complete: boolean;
  readonly snapshots: readonly DbtClassifiedSnapshotRecord[];
  readonly upstreams: readonly DbtSnapshotSourceRef[];
}

export interface DbtSnapshotSourceRetargetInput {
  readonly classifiedSnapshotIds: readonly string[];
  readonly before: DbtSnapshotSourceCapture;
  readonly after: DbtSnapshotSourceCapture;
}

export interface DbtSnapshotDependencySummary {
  readonly unique_id: string;
  readonly resource_type: DbtSnapshotUpstreamKind;
  readonly label?: string;
  readonly source: DbtSnapshotDeletionSource;
}

export type DbtSnapshotSourceRetargetStatus =
  | 'retargeted'
  | 'unchanged'
  | 'label-renamed'
  | 'metadata-changed'
  | 'removed-snapshot'
  | 'not-in-before'
  | 'ambiguous-inputs'
  | 'unresolved-upstream'
  | 'incomplete-capture'
  | 'duplicate-identity';

export interface DbtSnapshotSourceRetargetAssessment {
  readonly unique_id: string;
  readonly status: DbtSnapshotSourceRetargetStatus;
  readonly beforeDependencyId: string | null;
  readonly afterDependencyId: string | null;
  readonly beforeDependency: DbtSnapshotDependencySummary | null;
  readonly afterDependency: DbtSnapshotDependencySummary | null;
  readonly beforeSnapshotSources: readonly DbtSnapshotDeletionSource[];
  readonly afterSnapshotSources: readonly DbtSnapshotDeletionSource[];
  readonly unresolvedNodeIds: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSnapshotSourceRetargetReport {
  readonly validatorVersion: typeof DBT_SNAPSHOT_SOURCE_RETARGET_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly DbtSnapshotSourceRetargetAssessment[];
}

const fail = (): never => {
  throw new Error('invalid normalized input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const dense = (value: unknown): value is readonly unknown[] => {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index++) if (!(index in value)) return false;
  return true;
};
const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  ID_PATTERN.test(value) &&
  !value.split('/').some((part) => !part || part === '.' || part === '..');
const validOptionalText = (value: unknown): value is string | undefined =>
  value === undefined ||
  (typeof value === 'string' &&
    value.length > 0 &&
    value.length <= TEXT_LIMIT &&
    value.trim().length > 0);
const validSource = (value: unknown): value is DbtSnapshotDeletionSource =>
  record(value) &&
  typeof value.file === 'string' &&
  FILE_PATTERN.test(value.file) &&
  Number.isSafeInteger(value.line) &&
  (value.line as number) >= 1;
const compareSources = (a: DbtSnapshotDeletionSource, b: DbtSnapshotDeletionSource): number =>
  compareText(a.file, b.file) || a.line - b.line;

const normalizeCapture = (capture: DbtSnapshotSourceCapture) => {
  if (
    !record(capture) ||
    typeof capture.complete !== 'boolean' ||
    !dense(capture.snapshots) ||
    !dense(capture.upstreams) ||
    capture.snapshots.length > ITEM_LIMIT ||
    capture.upstreams.length > ITEM_LIMIT
  )
    fail();

  const snapshots = new Map<string, DbtClassifiedSnapshotRecord[]>();
  for (const item of capture.snapshots) {
    if (
      !record(item) ||
      !validId(item.unique_id) ||
      item.resource_type !== 'snapshot' ||
      !validOptionalText(item.label) ||
      !validSource(item.source)
    )
      fail();
    let dependsOnNodes: readonly string[] | undefined;
    if (item.dependsOnNodes !== undefined) {
      if (!dense(item.dependsOnNodes) || item.dependsOnNodes.length > ITEM_LIMIT) fail();
      for (const depId of item.dependsOnNodes) {
        if (!validId(depId)) fail();
      }
      dependsOnNodes = [...item.dependsOnNodes];
    }
    const normalized: DbtClassifiedSnapshotRecord = {
      unique_id: item.unique_id,
      resource_type: 'snapshot',
      ...(item.label !== undefined ? { label: item.label } : {}),
      source: { file: item.source.file, line: item.source.line },
      ...(dependsOnNodes !== undefined ? { dependsOnNodes } : {}),
    };
    const entries = snapshots.get(item.unique_id) ?? [];
    entries.push(normalized);
    snapshots.set(item.unique_id, entries);
  }

  const upstreams = new Map<string, DbtSnapshotSourceRef[]>();
  for (const item of capture.upstreams) {
    if (
      !record(item) ||
      !validId(item.unique_id) ||
      (item.resource_type !== 'model' && item.resource_type !== 'source') ||
      !validOptionalText(item.label) ||
      !validOptionalText(item.metadataHash) ||
      !validSource(item.source)
    )
      fail();
    const normalized: DbtSnapshotSourceRef = {
      unique_id: item.unique_id,
      resource_type: item.resource_type,
      ...(item.label !== undefined ? { label: item.label } : {}),
      ...(item.metadataHash !== undefined ? { metadataHash: item.metadataHash } : {}),
      source: { file: item.source.file, line: item.source.line },
    };
    const entries = upstreams.get(item.unique_id) ?? [];
    entries.push(normalized);
    upstreams.set(item.unique_id, entries);
  }

  return { complete: capture.complete, snapshots, upstreams };
};

const summarizeDependency = (dep: DbtSnapshotSourceRef): DbtSnapshotDependencySummary => ({
  unique_id: dep.unique_id,
  resource_type: dep.resource_type,
  ...(dep.label !== undefined ? { label: dep.label } : {}),
  source: { ...dep.source },
});

const hasDuplicateIds = (ids: readonly string[]): boolean => new Set(ids).size !== ids.length;

/**
 * Compares direct upstream dependencies of surviving classified dbt snapshots by exact unique ID.
 * Names, labels, metadata hashes, and removed snapshots are separated from dependency retargets.
 * Every assessment is `model_inferred` and cannot prove historical data loss.
 */
export function reviewDbtSnapshotSourceRetargets(
  input: DbtSnapshotSourceRetargetInput,
): DbtSnapshotSourceRetargetReport {
  if (
    !record(input) ||
    !dense(input.classifiedSnapshotIds) ||
    input.classifiedSnapshotIds.length > ITEM_LIMIT
  )
    fail();

  const classifiedIds = new Set<string>();
  for (const id of input.classifiedSnapshotIds) {
    if (!validId(id) || classifiedIds.has(id)) fail();
    classifiedIds.add(id);
  }

  const before = normalizeCapture(input.before);
  const after = normalizeCapture(input.after);

  const assessments: DbtSnapshotSourceRetargetAssessment[] = [...classifiedIds]
    .sort(compareText)
    .map((unique_id) => {
      const beforeEntries = before.snapshots.get(unique_id) ?? [];
      const afterEntries = after.snapshots.get(unique_id) ?? [];
      const beforeSnapshotSources = beforeEntries
        .map((entry) => ({ ...entry.source }))
        .sort(compareSources);
      const afterSnapshotSources = afterEntries
        .map((entry) => ({ ...entry.source }))
        .sort(compareSources);

      const base = (
        status: DbtSnapshotSourceRetargetStatus,
        overrides?: Partial<
          Pick<
            DbtSnapshotSourceRetargetAssessment,
            | 'beforeDependencyId'
            | 'afterDependencyId'
            | 'beforeDependency'
            | 'afterDependency'
            | 'unresolvedNodeIds'
          >
        >,
      ): DbtSnapshotSourceRetargetAssessment => ({
        unique_id,
        status,
        beforeDependencyId: overrides?.beforeDependencyId ?? null,
        afterDependencyId: overrides?.afterDependencyId ?? null,
        beforeDependency: overrides?.beforeDependency ?? null,
        afterDependency: overrides?.afterDependency ?? null,
        beforeSnapshotSources,
        afterSnapshotSources,
        unresolvedNodeIds: overrides?.unresolvedNodeIds ?? [],
        evidenceLevel: 'model_inferred',
      });

      if (beforeEntries.length > 1 || afterEntries.length > 1) return base('duplicate-identity');

      const beforeSnap = beforeEntries[0];
      const afterSnap = afterEntries[0];

      if (!beforeSnap) {
        return base(before.complete && after.complete ? 'not-in-before' : 'incomplete-capture');
      }
      if (!afterSnap) {
        return base(before.complete && after.complete ? 'removed-snapshot' : 'incomplete-capture');
      }

      if (
        (beforeSnap.dependsOnNodes !== undefined && hasDuplicateIds(beforeSnap.dependsOnNodes)) ||
        (afterSnap.dependsOnNodes !== undefined && hasDuplicateIds(afterSnap.dependsOnNodes))
      ) {
        return base('duplicate-identity');
      }

      if (
        !before.complete ||
        !after.complete ||
        beforeSnap.dependsOnNodes === undefined ||
        afterSnap.dependsOnNodes === undefined
      ) {
        return base('incomplete-capture');
      }

      if (beforeSnap.dependsOnNodes.length !== 1 || afterSnap.dependsOnNodes.length !== 1) {
        return base('ambiguous-inputs');
      }

      const beforeDepId = beforeSnap.dependsOnNodes[0]!;
      const afterDepId = afterSnap.dependsOnNodes[0]!;
      const beforeDepEntries = before.upstreams.get(beforeDepId) ?? [];
      const afterDepEntries = after.upstreams.get(afterDepId) ?? [];

      if (beforeDepEntries.length > 1 || afterDepEntries.length > 1) {
        return base('duplicate-identity', {
          beforeDependencyId: beforeDepId,
          afterDependencyId: afterDepId,
        });
      }

      const unresolved = new Set<string>();
      if (beforeDepEntries.length === 0) unresolved.add(beforeDepId);
      if (afterDepEntries.length === 0) unresolved.add(afterDepId);
      if (unresolved.size > 0) {
        return base('unresolved-upstream', {
          beforeDependencyId: beforeDepId,
          afterDependencyId: afterDepId,
          unresolvedNodeIds: [...unresolved].sort(compareText),
        });
      }

      const beforeDep = beforeDepEntries[0]!;
      const afterDep = afterDepEntries[0]!;
      const deps = {
        beforeDependencyId: beforeDep.unique_id,
        afterDependencyId: afterDep.unique_id,
        beforeDependency: summarizeDependency(beforeDep),
        afterDependency: summarizeDependency(afterDep),
      };

      if (beforeDep.unique_id !== afterDep.unique_id) return base('retargeted', deps);

      const labelChanged =
        (beforeSnap.label ?? null) !== (afterSnap.label ?? null) ||
        (beforeDep.label ?? null) !== (afterDep.label ?? null);
      if (labelChanged) return base('label-renamed', deps);

      const metadataChanged = (beforeDep.metadataHash ?? null) !== (afterDep.metadataHash ?? null);
      if (metadataChanged) return base('metadata-changed', deps);

      return base('unchanged', deps);
    });

  return {
    validatorVersion: DBT_SNAPSHOT_SOURCE_RETARGET_VERSION,
    evidenceLevel: 'model_inferred',
    assessments,
  };
}
