/** Offline comparison of dbt snapshot check-column declarations. */
export const DBT_SNAPSHOT_CHECK_COLUMNS_VERSION = '1.0.0';

const SNAPSHOT_LIMIT = 1000;
const COLUMN_LIMIT = 20000;
const TEXT_LIMIT = 512;
const ID_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/;

export interface DbtSnapshotCheckSource {
  readonly file: string;
  readonly line: number;
}

export interface DbtSnapshotCheckRecord {
  readonly unique_id: string;
  readonly package_name: string;
  readonly name: string;
  readonly strategy: string;
  /** dbt's `all` value or explicit check_cols declaration. */
  readonly check_cols: 'all' | readonly string[];
  readonly source: DbtSnapshotCheckSource;
}

export interface DbtSnapshotColumnInventory {
  readonly revision: string;
  readonly complete: boolean;
  readonly columns: readonly string[];
  readonly source: DbtSnapshotCheckSource;
}

export interface DbtSnapshotCheckRevision {
  readonly revision: string;
  readonly complete: boolean;
  readonly snapshots: readonly DbtSnapshotCheckRecord[];
  /** Complete, revision-matched columns are required to expand `check_cols: all`. */
  readonly columnInventories: Readonly<Record<string, DbtSnapshotColumnInventory>>;
}

export interface DbtSnapshotCheckProvenance {
  readonly revision: string;
  readonly unique_id: string;
  readonly package_name: string;
  readonly snapshot_name: string;
  readonly source: DbtSnapshotCheckSource;
  readonly column_source?: DbtSnapshotCheckSource;
}

export interface DbtSnapshotDroppedCheckColumn {
  readonly unique_id: string;
  readonly package_name: string;
  readonly snapshot_name: string;
  readonly column: string;
  readonly reason: 'physical-column-removal' | 'strategy-change' | 'check-cols-change';
  readonly before: DbtSnapshotCheckProvenance;
  readonly after: DbtSnapshotCheckProvenance;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSnapshotCheckDiagnostic {
  readonly side: 'before' | 'after';
  readonly unique_id: string;
  readonly reason: 'unresolved-column-inventory';
  readonly provenance: DbtSnapshotCheckProvenance;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSnapshotCheckReport {
  readonly validatorVersion: typeof DBT_SNAPSHOT_CHECK_COLUMNS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly droppedColumns: readonly DbtSnapshotDroppedCheckColumn[];
  readonly diagnostics: readonly DbtSnapshotCheckDiagnostic[];
}

const fail = (): never => {
  throw new Error('invalid dbt snapshot check-column input');
};
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= TEXT_LIMIT;
const id = (value: unknown): value is string =>
  text(value) &&
  ID_PATTERN.test(value) &&
  !value.split('/').some((part) => !part || part === '.' || part === '..');
const sourceOk = (value: unknown): value is DbtSnapshotCheckSource =>
  record(value) &&
  typeof value.file === 'string' &&
  /^[A-Za-z0-9_./-]{1,256}$/.test(value.file) &&
  Number.isSafeInteger(value.line) &&
  (value.line as number) > 0;
const dense = (value: unknown): value is readonly unknown[] => {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index++) if (!(index in value)) return false;
  return true;
};
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Compare watched columns from caller-normalized dbt revisions without running dbt or a warehouse. */
export function compareDbtSnapshotCheckColumns(input: {
  readonly before: DbtSnapshotCheckRevision;
  readonly after: DbtSnapshotCheckRevision;
}): DbtSnapshotCheckReport {
  if (!record(input)) fail();
  let columnCount = 0;
  const validate = (revision: unknown): DbtSnapshotCheckRevision => {
    if (
      !record(revision) ||
      !text(revision.revision) ||
      typeof revision.complete !== 'boolean' ||
      !dense(revision.snapshots) ||
      revision.snapshots.length > SNAPSHOT_LIMIT ||
      !record(revision.columnInventories)
    )
      fail();
    const candidate = revision as Record<string, unknown>;
    const keys = new Set<string>();
    const uniqueIds = new Set<string>();
    for (const snapshot of candidate.snapshots as readonly unknown[]) {
      if (
        !record(snapshot) ||
        !id(snapshot.unique_id) ||
        !text(snapshot.package_name) ||
        !text(snapshot.name) ||
        !text(snapshot.strategy) ||
        !sourceOk(snapshot.source) ||
        (snapshot.check_cols !== 'all' &&
          (!dense(snapshot.check_cols) ||
            snapshot.check_cols.length > COLUMN_LIMIT ||
            snapshot.check_cols.some((column) => !text(column))))
      )
        fail();
      const snapshotRecord = snapshot as Record<string, unknown>;
      const key = `${snapshotRecord.package_name}\0${snapshotRecord.unique_id}`;
      if (keys.has(key)) fail();
      keys.add(key);
      uniqueIds.add(snapshotRecord.unique_id as string);
      if (snapshotRecord.check_cols !== 'all')
        columnCount += (snapshotRecord.check_cols as readonly unknown[]).length;
      const inventory = (candidate.columnInventories as Record<string, unknown>)[
        snapshotRecord.unique_id as string
      ];
      if (inventory !== undefined) {
        if (
          !record(inventory) ||
          !text(inventory.revision) ||
          typeof inventory.complete !== 'boolean' ||
          !dense(inventory.columns) ||
          !sourceOk(inventory.source) ||
          inventory.columns.some((column) => !text(column))
        )
          fail();
        columnCount +=
          (inventory as Record<string, unknown>).columns instanceof Array
            ? ((inventory as Record<string, unknown>).columns as unknown[]).length
            : 0;
      }
      if (columnCount > COLUMN_LIMIT) fail();
    }
    for (const key of Object.keys(candidate.columnInventories as object)) {
      if (!uniqueIds.has(key)) {
        // Inventories for non-present snapshots cannot support a comparison.
        fail();
      }
    }
    return revision as unknown as DbtSnapshotCheckRevision;
  };
  const before = validate(input.before);
  const after = validate(input.after);
  const makeKey = (snapshot: DbtSnapshotCheckRecord) =>
    `${snapshot.package_name}\0${snapshot.unique_id}`;
  const afterByKey = new Map(after.snapshots.map((snapshot) => [makeKey(snapshot), snapshot]));
  const droppedColumns: DbtSnapshotDroppedCheckColumn[] = [];
  const diagnostics: DbtSnapshotCheckDiagnostic[] = [];

  const watched = (
    revision: DbtSnapshotCheckRevision,
    snapshot: DbtSnapshotCheckRecord,
    side: 'before' | 'after',
  ) => {
    const inventory = revision.columnInventories[snapshot.unique_id];
    const provenance: DbtSnapshotCheckProvenance = {
      revision: revision.revision,
      unique_id: snapshot.unique_id,
      package_name: snapshot.package_name,
      snapshot_name: snapshot.name,
      source: { ...snapshot.source },
      ...(inventory ? { column_source: { ...inventory.source } } : {}),
    };
    if (!revision.complete) return { columns: null, provenance };
    if (snapshot.check_cols === 'all') {
      if (!inventory || !inventory.complete || inventory.revision !== revision.revision) {
        diagnostics.push({
          side,
          unique_id: snapshot.unique_id,
          reason: 'unresolved-column-inventory',
          provenance,
          evidenceLevel: 'model_inferred',
        });
        return { columns: null, provenance };
      }
      return {
        columns: new Set(inventory.columns.map((column) => column.trim().toLowerCase())),
        provenance,
      };
    }
    return {
      columns: new Set(snapshot.check_cols.map((column) => column.trim().toLowerCase())),
      provenance,
    };
  };

  if (before.complete && after.complete) {
    for (const oldSnapshot of [...before.snapshots].sort((a, b) => cmp(makeKey(a), makeKey(b)))) {
      const newSnapshot = afterByKey.get(makeKey(oldSnapshot));
      if (!newSnapshot) continue;
      const oldWatched = watched(before, oldSnapshot, 'before');
      const newWatched = watched(after, newSnapshot, 'after');
      if (!oldWatched.columns || !newWatched.columns) continue;
      const newInventory = after.columnInventories[newSnapshot.unique_id];
      const newAvailable =
        newInventory?.complete && newInventory.revision === after.revision
          ? new Set(newInventory.columns.map((column) => column.trim().toLowerCase()))
          : null;
      for (const column of [...oldWatched.columns].sort(cmp)) {
        if (newWatched.columns.has(column)) continue;
        const reason =
          newAvailable && !newAvailable.has(column)
            ? 'physical-column-removal'
            : oldSnapshot.strategy !== newSnapshot.strategy
              ? 'strategy-change'
              : 'check-cols-change';
        droppedColumns.push({
          unique_id: newSnapshot.unique_id,
          package_name: newSnapshot.package_name,
          snapshot_name: newSnapshot.name,
          column,
          reason,
          before: oldWatched.provenance,
          after: newWatched.provenance,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  droppedColumns.sort((a, b) =>
    cmp(
      `${a.package_name}\0${a.unique_id}\0${a.column}`,
      `${b.package_name}\0${b.unique_id}\0${b.column}`,
    ),
  );
  diagnostics.sort((a, b) => cmp(`${a.side}\0${a.unique_id}`, `${b.side}\0${b.unique_id}`));
  return {
    validatorVersion: DBT_SNAPSHOT_CHECK_COLUMNS_VERSION,
    evidenceLevel: 'model_inferred',
    droppedColumns,
    diagnostics,
  };
}
