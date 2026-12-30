const MODEL_LIMIT = 5000;
const COLUMN_LIMIT = 20000;
const CLASSIFICATION_LIMIT = 20000;
const NAME_LIMIT = 512;

export interface DbtColumnClassificationColumn {
  readonly name: string;
  /** Present as an empty array when extraction succeeded and found no classifications. */
  readonly classificationIds?: readonly string[];
}

export interface DbtColumnClassificationModel {
  readonly uniqueId: string;
  readonly metadataState: 'available' | 'unavailable';
  readonly columns: readonly DbtColumnClassificationColumn[];
}

export interface DbtColumnClassificationInventory {
  readonly complete: boolean;
  readonly models: readonly DbtColumnClassificationModel[];
}

export interface DbtColumnClassificationLoss {
  readonly modelId: string;
  readonly columnName: string;
  readonly classificationId: string;
}

export type DbtColumnClassificationUncomparable =
  | { readonly reason: 'incomplete-head-coverage' }
  | { readonly reason: 'incomplete-base-coverage' }
  | { readonly modelId: string; readonly reason: 'metadata-unavailable' }
  | { readonly modelId: string; readonly columnName: string; readonly reason: 'column-missing' }
  | {
      readonly modelId: string;
      readonly columnName: string;
      readonly reason: 'metadata-unavailable';
    };

/** Compare explicit normalized classification identifiers in two caller supplied inventories. */
export function compareDbtColumnClassificationLoss(input: {
  readonly base: DbtColumnClassificationInventory;
  readonly head: DbtColumnClassificationInventory;
}): {
  readonly removedAssignments: readonly DbtColumnClassificationLoss[];
  readonly uncomparable: readonly DbtColumnClassificationUncomparable[];
  readonly evidenceLevel: 'model_inferred';
} {
  const invalid = () => new Error('invalid dbt column classification inventory');
  const idOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= NAME_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  const nameOk = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= NAME_LIMIT;
  if (!input || typeof input !== 'object') throw invalid();
  let columnCount = 0;
  let classificationCount = 0;
  const validate = (inventory: DbtColumnClassificationInventory) => {
    if (
      !inventory ||
      typeof inventory !== 'object' ||
      typeof inventory.complete !== 'boolean' ||
      !Array.isArray(inventory.models) ||
      inventory.models.length > MODEL_LIMIT
    )
      throw invalid();
    const models = new Map<string, Map<string, Set<string>> | null>();
    for (const model of inventory.models) {
      if (
        !model ||
        typeof model !== 'object' ||
        Array.isArray(model) ||
        !idOk(model.uniqueId) ||
        models.has(model.uniqueId) ||
        !['available', 'unavailable'].includes(model.metadataState) ||
        !Array.isArray(model.columns)
      )
        throw invalid();
      const columns = new Map<string, Set<string>>();
      for (const column of model.columns) {
        if (
          !column ||
          typeof column !== 'object' ||
          Array.isArray(column) ||
          !nameOk(column.name) ||
          columns.has(column.name)
        )
          throw invalid();
        if (++columnCount > COLUMN_LIMIT) throw invalid();
        columns.set(column.name, new Set());
        if (model.metadataState === 'unavailable') {
          if (column.classificationIds !== undefined) throw invalid();
          continue;
        }
        if (!Array.isArray(column.classificationIds)) throw invalid();
        const ids = new Set<string>();
        for (const classificationId of column.classificationIds) {
          if (!idOk(classificationId)) throw invalid();
          ids.add(classificationId);
          if (++classificationCount > CLASSIFICATION_LIMIT) throw invalid();
        }
        columns.set(column.name, ids);
      }
      models.set(model.uniqueId, model.metadataState === 'available' ? columns : null);
    }
    return models;
  };
  const base = validate(input.base);
  const head = validate(input.head);
  if (!input.base.complete)
    return {
      removedAssignments: [],
      uncomparable: [{ reason: 'incomplete-base-coverage' }],
      evidenceLevel: 'model_inferred',
    };
  if (!input.head.complete)
    return {
      removedAssignments: [],
      uncomparable: [{ reason: 'incomplete-head-coverage' }],
      evidenceLevel: 'model_inferred',
    };

  const removedAssignments: DbtColumnClassificationLoss[] = [];
  const uncomparable: DbtColumnClassificationUncomparable[] = [];
  for (const modelId of [...base.keys()].sort()) {
    const baseColumns = base.get(modelId)!;
    const headColumns = head.get(modelId);
    // A model absent from head is not retained, so it cannot produce column losses.
    if (!head.has(modelId)) continue;
    const currentColumns = headColumns!;
    if (baseColumns === null || currentColumns === null) {
      uncomparable.push({ modelId, reason: 'metadata-unavailable' });
      continue;
    }
    for (const columnName of [...baseColumns.keys()].sort()) {
      const before = baseColumns.get(columnName)!;
      if (!currentColumns.has(columnName)) {
        uncomparable.push({ modelId, columnName, reason: 'column-missing' });
        continue;
      }
      const after = currentColumns.get(columnName)!;
      for (const classificationId of [...before].sort())
        if (!after.has(classificationId))
          removedAssignments.push({ modelId, columnName, classificationId });
    }
  }
  return { removedAssignments, uncomparable, evidenceLevel: 'model_inferred' };
}
