/** Compares caller-normalized dbt snapshot validity column metadata and consumer references. */
export const DBT_SNAPSHOT_VALIDITY_COLUMNS_VERSION = '1.0.0';

const LIMIT = 5000;
const ID = /^[A-Za-z0-9_@][A-Za-z0-9_@./-]{0,511}$/;
const COLUMN = /^[A-Za-z_][A-Za-z0-9_$-]{0,255}$/;

export interface DbtSnapshotValidityMetadata {
  readonly unique_id: string;
  /** Effective name after dbt defaults and explicit aliases have been normalized. */
  readonly validity_start: string | null;
  /** Effective name after dbt defaults and explicit aliases have been normalized. */
  readonly validity_end: string | null;
}

export interface DbtSnapshotColumnReference {
  readonly model_id: string;
  readonly snapshot_id: string;
  readonly column_name: string;
}

export interface DbtSnapshotStaleColumnReference {
  readonly model_id: string;
  readonly removed_column: string;
  readonly replacement_column: string;
}

export type DbtSnapshotValidityStatus =
  | 'unchanged'
  | 'renamed-migrated'
  | 'renamed-no-consumers'
  | 'stale-consumer'
  | 'incomplete-lineage'
  | 'incomplete-columns';

export interface DbtSnapshotValidityAssessment {
  readonly unique_id: string;
  readonly status: DbtSnapshotValidityStatus;
  readonly renamedColumns: readonly { readonly from: string; readonly to: string }[];
  readonly staleReferences: readonly DbtSnapshotStaleColumnReference[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSnapshotValidityColumnsInput {
  readonly before: readonly DbtSnapshotValidityMetadata[];
  readonly after: readonly DbtSnapshotValidityMetadata[];
  readonly beforeReferences: readonly DbtSnapshotColumnReference[];
  readonly afterReferences: readonly DbtSnapshotColumnReference[];
  readonly snapshotInventoriesComplete: boolean;
  /** True only when downstream lineage identities are fully inventoried on both revisions. */
  readonly lineageComplete: boolean;
  /** True only when caller-declared column references are complete on both revisions. */
  readonly columnInventoriesComplete: boolean;
}

export interface DbtSnapshotValidityColumnsReport {
  readonly validatorVersion: typeof DBT_SNAPSHOT_VALIDITY_COLUMNS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly DbtSnapshotValidityAssessment[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const dense = (v: unknown): v is readonly unknown[] => {
  if (!Array.isArray(v)) return false;
  for (let i = 0; i < v.length; i++) if (!(i in v)) return false;
  return true;
};
const idOk = (v: unknown): v is string =>
  typeof v === 'string' && ID.test(v) && v.split('/').every((p) => p && p !== '.' && p !== '..');

/** Compares exact dbt resource IDs and caller-supplied downstream model column references. */
export function reviewDbtSnapshotValidityColumns(
  input: DbtSnapshotValidityColumnsInput,
): DbtSnapshotValidityColumnsReport {
  if (
    !record(input) ||
    !dense(input.before) ||
    !dense(input.after) ||
    !dense(input.beforeReferences) ||
    !dense(input.afterReferences) ||
    input.before.length > LIMIT ||
    input.after.length > LIMIT ||
    input.beforeReferences.length > LIMIT ||
    input.afterReferences.length > LIMIT ||
    typeof input.snapshotInventoriesComplete !== 'boolean' ||
    typeof input.lineageComplete !== 'boolean' ||
    typeof input.columnInventoriesComplete !== 'boolean'
  )
    invalid();

  const normalizeSnapshots = (items: readonly DbtSnapshotValidityMetadata[]) => {
    const result = new Map<string, DbtSnapshotValidityMetadata>();
    for (const item of items) {
      if (
        !record(item) ||
        !idOk(item.unique_id) ||
        (item.validity_start !== null &&
          (typeof item.validity_start !== 'string' || !COLUMN.test(item.validity_start))) ||
        (item.validity_end !== null &&
          (typeof item.validity_end !== 'string' || !COLUMN.test(item.validity_end))) ||
        (item.validity_start !== null && item.validity_start === item.validity_end) ||
        result.has(item.unique_id)
      )
        invalid();
      result.set(item.unique_id, {
        unique_id: item.unique_id,
        validity_start: item.validity_start,
        validity_end: item.validity_end,
      });
    }
    return result;
  };
  const before = normalizeSnapshots(input.before);
  const after = normalizeSnapshots(input.after);
  const normalizeReferences = (items: readonly DbtSnapshotColumnReference[]) => {
    const result: DbtSnapshotColumnReference[] = [];
    for (const item of items) {
      if (
        !record(item) ||
        !idOk(item.model_id) ||
        !idOk(item.snapshot_id) ||
        typeof item.column_name !== 'string' ||
        !COLUMN.test(item.column_name)
      )
        invalid();
      result.push({
        model_id: item.model_id,
        snapshot_id: item.snapshot_id,
        column_name: item.column_name,
      });
    }
    return result;
  };
  const beforeRefs = normalizeReferences(input.beforeReferences);
  const afterRefs = normalizeReferences(input.afterReferences);
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort(compare);

  const assessments = ids.map((unique_id): DbtSnapshotValidityAssessment => {
    const oldMeta = before.get(unique_id);
    const newMeta = after.get(unique_id);
    if (!oldMeta || !newMeta || !input.snapshotInventoriesComplete) {
      return {
        unique_id,
        status: 'incomplete-columns',
        renamedColumns: [],
        staleReferences: [],
        evidenceLevel: 'model_inferred',
      };
    }
    if (
      oldMeta.validity_start === null ||
      oldMeta.validity_end === null ||
      newMeta.validity_start === null ||
      newMeta.validity_end === null
    ) {
      return {
        unique_id,
        status: 'incomplete-columns',
        renamedColumns: [],
        staleReferences: [],
        evidenceLevel: 'model_inferred',
      };
    }
    const renamedColumns: { from: string; to: string }[] = [];
    for (const key of ['validity_start', 'validity_end'] as const) {
      const from = oldMeta[key];
      const to = newMeta[key];
      if (from !== to && from !== null && to !== null) renamedColumns.push({ from, to });
    }
    if (renamedColumns.length === 0)
      return {
        unique_id,
        status: 'unchanged',
        renamedColumns,
        staleReferences: [],
        evidenceLevel: 'model_inferred',
      };
    if (!input.lineageComplete)
      return {
        unique_id,
        status: 'incomplete-lineage',
        renamedColumns,
        staleReferences: [],
        evidenceLevel: 'model_inferred',
      };
    if (!input.columnInventoriesComplete)
      return {
        unique_id,
        status: 'incomplete-columns',
        renamedColumns,
        staleReferences: [],
        evidenceLevel: 'model_inferred',
      };

    const oldNames = new Map(renamedColumns.map(({ from, to }) => [from, to]));
    const oldConsumers = beforeRefs.filter(
      (ref) => ref.snapshot_id === unique_id && oldNames.has(ref.column_name),
    );
    const currentByModel = new Map<string, Set<string>>();
    for (const ref of afterRefs) {
      if (ref.snapshot_id !== unique_id) continue;
      const names = currentByModel.get(ref.model_id) ?? new Set<string>();
      names.add(ref.column_name);
      currentByModel.set(ref.model_id, names);
    }
    const staleReferences = oldConsumers
      .filter((ref) => currentByModel.get(ref.model_id)?.has(ref.column_name))
      .map((ref) => ({
        model_id: ref.model_id,
        removed_column: ref.column_name,
        replacement_column: oldNames.get(ref.column_name)!,
      }))
      .sort(
        (a, b) => compare(a.model_id, b.model_id) || compare(a.removed_column, b.removed_column),
      );
    const status = staleReferences.length
      ? 'stale-consumer'
      : oldConsumers.length
        ? 'renamed-migrated'
        : 'renamed-no-consumers';
    return { unique_id, status, renamedColumns, staleReferences, evidenceLevel: 'model_inferred' };
  });
  return {
    validatorVersion: DBT_SNAPSHOT_VALIDITY_COLUMNS_VERSION,
    evidenceLevel: 'model_inferred',
    assessments,
  };
}
