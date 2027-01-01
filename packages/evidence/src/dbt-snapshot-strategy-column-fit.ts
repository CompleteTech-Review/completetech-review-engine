/** Compares retained timestamp snapshot bindings to caller supplied direct upstream inventories. */
export const DBT_SNAPSHOT_STRATEGY_COLUMN_FIT_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const COLUMN_LIMIT = 2000;
const ID_RE = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,511}$/;
const COLUMN_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FILE_RE = /^[A-Za-z0-9_./-]{1,256}$/;

export interface DbtSnapshotColumnSource {
  readonly file: string;
  readonly line: number;
}

export interface DbtSnapshotColumnUpstream {
  readonly unique_id: string;
  readonly resource_type: 'model' | 'source';
  readonly source: DbtSnapshotColumnSource;
  readonly columnsComplete: boolean;
  readonly columns: readonly string[];
}

export interface DbtSnapshotColumnSnapshot {
  readonly unique_id: string;
  readonly enabled: boolean;
  readonly strategy: 'timestamp' | 'check';
  /** Null means the normalized snapshot has no updated_at setting. */
  readonly updated_at: string | null;
  /** Direct dependencies from the decoded dbt lineage graph. */
  readonly dependsOnNodes: readonly string[];
  /** Caller confirmation that the snapshot directly projects the named upstream columns. */
  readonly directProjection: boolean;
  readonly source: DbtSnapshotColumnSource;
}

export interface DbtSnapshotColumnCapture {
  readonly complete: boolean;
  readonly snapshots: readonly DbtSnapshotColumnSnapshot[];
  readonly upstreams: readonly DbtSnapshotColumnUpstream[];
}

export interface DbtSnapshotStrategyColumnFitDiagnostic {
  readonly code: 'updated-at-column-missing' | 'ambiguous-lineage' | 'incomplete-inventory';
  readonly snapshot_id: string;
  readonly source_id: string | null;
  readonly updated_at: string | null;
  readonly snapshot_source: DbtSnapshotColumnSource;
  readonly upstream_source: DbtSnapshotColumnSource | null;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSnapshotStrategyColumnFitReport {
  readonly validatorVersion: typeof DBT_SNAPSHOT_STRATEGY_COLUMN_FIT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly DbtSnapshotStrategyColumnFitDiagnostic[];
}

const invalid = (): never => {
  throw new Error('invalid dbt snapshot strategy column-fit input');
};
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const dense = (value: unknown): value is readonly unknown[] => {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
};
const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  ID_RE.test(value) &&
  !value.split('/').some((part) => !part || part === '.' || part === '..');
const validSource = (value: unknown): value is DbtSnapshotColumnSource =>
  record(value) &&
  typeof value.file === 'string' &&
  FILE_RE.test(value.file) &&
  Number.isSafeInteger(value.line) &&
  (value.line as number) > 0;

function normalize(capture: DbtSnapshotColumnCapture) {
  if (
    !record(capture) ||
    typeof capture.complete !== 'boolean' ||
    !dense(capture.snapshots) ||
    !dense(capture.upstreams) ||
    capture.snapshots.length > ITEM_LIMIT ||
    capture.upstreams.length > ITEM_LIMIT
  )
    invalid();
  const snapshots = new Map<string, DbtSnapshotColumnSnapshot[]>();
  const upstreams = new Map<string, DbtSnapshotColumnUpstream[]>();
  for (const item of capture.snapshots) {
    if (
      !record(item) ||
      !validId(item.unique_id) ||
      typeof item.enabled !== 'boolean' ||
      (item.strategy !== 'timestamp' && item.strategy !== 'check') ||
      (item.updated_at !== null &&
        (typeof item.updated_at !== 'string' ||
          item.updated_at.length < 1 ||
          item.updated_at.length > 128)) ||
      !dense(item.dependsOnNodes) ||
      item.dependsOnNodes.length > ITEM_LIMIT ||
      item.dependsOnNodes.some((id: unknown) => !validId(id)) ||
      typeof item.directProjection !== 'boolean' ||
      !validSource(item.source)
    )
      invalid();
    const list = snapshots.get(item.unique_id) ?? [];
    list.push({ ...item, dependsOnNodes: [...item.dependsOnNodes], source: { ...item.source } });
    snapshots.set(item.unique_id, list);
  }
  for (const item of capture.upstreams) {
    if (
      !record(item) ||
      !validId(item.unique_id) ||
      (item.resource_type !== 'model' && item.resource_type !== 'source') ||
      typeof item.columnsComplete !== 'boolean' ||
      !dense(item.columns) ||
      item.columns.length > COLUMN_LIMIT ||
      item.columns.some(
        (c: unknown) => typeof c !== 'string' || c.length > 128 || !COLUMN_RE.test(c),
      ) ||
      !validSource(item.source)
    )
      invalid();
    const list = upstreams.get(item.unique_id) ?? [];
    list.push({ ...item, columns: [...item.columns], source: { ...item.source } });
    upstreams.set(item.unique_id, list);
  }
  return { complete: capture.complete, snapshots, upstreams };
}

/** Uses decoded lineage and complete column inventories only; it never parses SQL or queries a warehouse. */
export function reviewDbtSnapshotStrategyColumnFit(input: {
  readonly before: DbtSnapshotColumnCapture;
  readonly after: DbtSnapshotColumnCapture;
}): DbtSnapshotStrategyColumnFitReport {
  if (!record(input)) invalid();
  const before = normalize(input.before);
  const after = normalize(input.after);
  const diagnostics: DbtSnapshotStrategyColumnFitDiagnostic[] = [];
  for (const snapshotId of [
    ...new Set([...before.snapshots.keys(), ...after.snapshots.keys()]),
  ].sort(cmp)) {
    const oldEntries = before.snapshots.get(snapshotId) ?? [];
    const newEntries = after.snapshots.get(snapshotId) ?? [];
    if (oldEntries.length !== 1 || newEntries.length !== 1) continue;
    const oldSnap = oldEntries[0]!;
    const newSnap = newEntries[0]!;
    if (
      !oldSnap.enabled ||
      !newSnap.enabled ||
      oldSnap.strategy !== 'timestamp' ||
      newSnap.strategy !== 'timestamp' ||
      oldSnap.updated_at === null ||
      oldSnap.updated_at !== newSnap.updated_at ||
      !COLUMN_RE.test(oldSnap.updated_at)
    )
      continue;
    const oldDeps = oldSnap.dependsOnNodes;
    const newDeps = newSnap.dependsOnNodes;
    const sameSource = oldDeps.length === 1 && newDeps.length === 1 && oldDeps[0] === newDeps[0];
    if (!sameSource || !oldSnap.directProjection || !newSnap.directProjection) {
      const id =
        oldDeps.length === 1 && newDeps.length === 1 && oldDeps[0] === newDeps[0]
          ? oldDeps[0]!
          : null;
      diagnostics.push({
        code: 'ambiguous-lineage',
        snapshot_id: snapshotId,
        source_id: id,
        updated_at: oldSnap.updated_at,
        snapshot_source: { ...newSnap.source },
        upstream_source: null,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    const sourceId = oldDeps[0]!;
    const oldSources = before.upstreams.get(sourceId) ?? [];
    const newSources = after.upstreams.get(sourceId) ?? [];
    if (oldSources.length !== 1 || newSources.length !== 1) {
      diagnostics.push({
        code: 'ambiguous-lineage',
        snapshot_id: snapshotId,
        source_id: sourceId,
        updated_at: oldSnap.updated_at,
        snapshot_source: { ...newSnap.source },
        upstream_source: null,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    const oldUpstream = oldSources[0]!;
    const newUpstream = newSources[0]!;
    if (
      !before.complete ||
      !after.complete ||
      !oldUpstream.columnsComplete ||
      !newUpstream.columnsComplete
    ) {
      diagnostics.push({
        code: 'incomplete-inventory',
        snapshot_id: snapshotId,
        source_id: sourceId,
        updated_at: oldSnap.updated_at,
        snapshot_source: { ...newSnap.source },
        upstream_source: { ...newUpstream.source },
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (
      !oldUpstream.columns.includes(oldSnap.updated_at) ||
      newUpstream.columns.includes(newSnap.updated_at)
    )
      continue;
    diagnostics.push({
      code: 'updated-at-column-missing',
      snapshot_id: snapshotId,
      source_id: sourceId,
      updated_at: newSnap.updated_at,
      snapshot_source: { ...newSnap.source },
      upstream_source: { ...newUpstream.source },
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    validatorVersion: DBT_SNAPSHOT_STRATEGY_COLUMN_FIT_VERSION,
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
