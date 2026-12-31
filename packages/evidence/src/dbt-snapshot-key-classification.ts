const SNAPSHOT_LIMIT = 5000;
const INPUT_ENTRY_LIMIT = 20000;
const NAME_LIMIT = 512;

export interface DbtSnapshotKeyComponent {
  /** Caller-normalized expression; it is not parsed or evaluated here. */
  readonly expression: string;
  /** Omitted when lineage could not be explicitly resolved to one source column. */
  readonly source?: { readonly modelId: string; readonly columnName: string };
}

export interface DbtSnapshotKeySnapshot {
  readonly uniqueId: string;
  readonly keyComponents: readonly DbtSnapshotKeyComponent[];
}

export interface DbtSnapshotKeyClassifiedColumn {
  readonly modelId: string;
  readonly columnName: string;
  readonly classificationIds: readonly string[];
}

export interface DbtSnapshotKeyRevision {
  readonly complete: boolean;
  readonly snapshots: readonly DbtSnapshotKeySnapshot[];
  readonly classifiedColumns: readonly DbtSnapshotKeyClassifiedColumn[];
}

export interface DbtSnapshotKeyExposure {
  readonly snapshotId: string;
  readonly sourceModelId: string;
  readonly sourceColumnName: string;
  readonly classificationIds: readonly string[];
  readonly causes: readonly ('key_changed' | 'classification_changed')[];
  readonly evidenceLevel: 'model_inferred';
}

/** Compares retained snapshots by normalized, explicitly resolved key source coordinates. */
export function compareDbtSnapshotKeyClassification(input: {
  readonly base: DbtSnapshotKeyRevision;
  readonly head: DbtSnapshotKeyRevision;
}): {
  readonly exposures: readonly DbtSnapshotKeyExposure[];
  readonly uncomparable: readonly ('incomplete-base-coverage' | 'incomplete-head-coverage')[];
  readonly evidenceLevel: 'model_inferred';
} {
  const invalid = () => new Error('invalid dbt snapshot key classification input');
  const idOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= NAME_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  const nameOk = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= NAME_LIMIT;
  if (!input || typeof input !== 'object') throw invalid();
  let inputEntryCount = 0;
  const validate = (revision: DbtSnapshotKeyRevision) => {
    if (
      !revision ||
      typeof revision !== 'object' ||
      typeof revision.complete !== 'boolean' ||
      !Array.isArray(revision.snapshots) ||
      revision.snapshots.length > SNAPSHOT_LIMIT ||
      !Array.isArray(revision.classifiedColumns)
    )
      throw invalid();
    const snapshots = new Map<string, Set<string>>();
    for (const snapshot of revision.snapshots) {
      if (
        !snapshot ||
        typeof snapshot !== 'object' ||
        Array.isArray(snapshot) ||
        !idOk(snapshot.uniqueId) ||
        snapshots.has(snapshot.uniqueId) ||
        !Array.isArray(snapshot.keyComponents)
      )
        throw invalid();
      const sources = new Set<string>();
      for (const component of snapshot.keyComponents) {
        if (
          !component ||
          typeof component !== 'object' ||
          Array.isArray(component) ||
          !nameOk(component.expression) ||
          ++inputEntryCount > INPUT_ENTRY_LIMIT
        )
          throw invalid();
        if (component.source !== undefined) {
          const source = component.source;
          if (
            !source ||
            typeof source !== 'object' ||
            Array.isArray(source) ||
            !idOk(source.modelId) ||
            !nameOk(source.columnName)
          )
            throw invalid();
          sources.add(JSON.stringify([source.modelId, source.columnName]));
        }
      }
      snapshots.set(snapshot.uniqueId, sources);
    }
    const classifications = new Map<string, Set<string>>();
    for (const column of revision.classifiedColumns) {
      if (
        !column ||
        typeof column !== 'object' ||
        Array.isArray(column) ||
        !idOk(column.modelId) ||
        !nameOk(column.columnName) ||
        !Array.isArray(column.classificationIds)
      )
        throw invalid();
      const key = JSON.stringify([column.modelId, column.columnName]);
      if (classifications.has(key) || ++inputEntryCount > INPUT_ENTRY_LIMIT) throw invalid();
      const ids = new Set<string>();
      for (const id of column.classificationIds) {
        if (!idOk(id) || ++inputEntryCount > INPUT_ENTRY_LIMIT) throw invalid();
        ids.add(id);
      }
      classifications.set(key, ids);
    }
    return { snapshots, classifications };
  };
  const base = validate(input.base);
  const head = validate(input.head);
  if (!input.base.complete)
    return {
      exposures: [],
      uncomparable: ['incomplete-base-coverage'],
      evidenceLevel: 'model_inferred',
    };
  if (!input.head.complete)
    return {
      exposures: [],
      uncomparable: ['incomplete-head-coverage'],
      evidenceLevel: 'model_inferred',
    };

  const exposures: DbtSnapshotKeyExposure[] = [];
  for (const snapshotId of [...head.snapshots.keys()].sort()) {
    const current = head.snapshots.get(snapshotId)!;
    const previous = base.snapshots.get(snapshotId);
    if (!previous) continue;
    for (const sourceKey of [...current].sort()) {
      const currentIds = head.classifications.get(sourceKey) ?? new Set<string>();
      if (currentIds.size === 0) continue;
      const priorIds = base.classifications.get(sourceKey) ?? new Set<string>();
      const newlyClassified = [...currentIds].filter((id) => !priorIds.has(id)).sort();
      const keyChanged = !previous.has(sourceKey);
      if (!keyChanged && newlyClassified.length === 0) continue;
      const [sourceModelId, sourceColumnName] = JSON.parse(sourceKey) as [string, string];
      exposures.push({
        snapshotId,
        sourceModelId,
        sourceColumnName,
        classificationIds: [...currentIds].sort(),
        causes: [
          ...(keyChanged ? ['key_changed' as const] : []),
          ...(newlyClassified.length ? ['classification_changed' as const] : []),
        ],
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return { exposures, uncomparable: [], evidenceLevel: 'model_inferred' };
}
