const MODEL_LIMIT = 5000;
const COLUMN_LIMIT = 20000;
const CLASSIFICATION_LIMIT = 20000;
const NAME_LIMIT = 512;

export type DbtColumnDescription =
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'doc_ref'; readonly resolved: boolean };

export interface DbtColumnDescriptionColumn {
  readonly name: string;
  readonly classificationIds: readonly string[];
  /** Missing description metadata is distinct from an explicitly blank string. */
  readonly description?: DbtColumnDescription;
  readonly line?: number;
}

export interface DbtColumnDescriptionModel {
  readonly uniqueId: string;
  readonly columns: readonly DbtColumnDescriptionColumn[];
  readonly path?: string;
}

export interface DbtColumnDescriptionInventory {
  readonly complete: boolean;
  readonly models: readonly DbtColumnDescriptionModel[];
}

export interface DbtColumnDescriptionLoss {
  readonly modelId: string;
  readonly columnName: string;
  readonly source?: { readonly path?: string; readonly line?: number };
}

export type DbtColumnDescriptionUncomparable =
  | { readonly reason: 'incomplete-base-coverage' }
  | { readonly reason: 'incomplete-head-coverage' }
  | { readonly modelId: string; readonly reason: 'classification-metadata-unavailable' }
  | { readonly modelId: string; readonly columnName: string; readonly reason: 'column-missing' }
  | {
      readonly modelId: string;
      readonly columnName: string;
      readonly reason: 'classification-changed';
    }
  | {
      readonly modelId: string;
      readonly columnName: string;
      readonly reason: 'description-metadata-absent';
    }
  | {
      readonly modelId: string;
      readonly columnName: string;
      readonly reason: 'unresolved-doc-reference';
    };

/** Compare descriptions of retained columns whose normalized classification identity is unchanged. */
export function compareDbtColumnDescriptionLoss(input: {
  readonly base: DbtColumnDescriptionInventory;
  readonly head: DbtColumnDescriptionInventory;
}): {
  readonly losses: readonly DbtColumnDescriptionLoss[];
  readonly uncomparable: readonly DbtColumnDescriptionUncomparable[];
  readonly evidenceLevel: 'model_inferred';
} {
  const invalid = () => new Error('invalid dbt column description inventory');
  const idOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= NAME_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  const nameOk = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= NAME_LIMIT;
  if (!input || typeof input !== 'object') throw invalid();
  let columnsSeen = 0;
  let classificationsSeen = 0;
  const validate = (inventory: DbtColumnDescriptionInventory) => {
    if (
      !inventory ||
      typeof inventory !== 'object' ||
      typeof inventory.complete !== 'boolean' ||
      !Array.isArray(inventory.models) ||
      inventory.models.length > MODEL_LIMIT
    )
      throw invalid();
    const models = new Map<string, Map<string, DbtColumnDescriptionColumn>>();
    for (const model of inventory.models) {
      if (
        !model ||
        typeof model !== 'object' ||
        Array.isArray(model) ||
        !idOk(model.uniqueId) ||
        models.has(model.uniqueId) ||
        !Array.isArray(model.columns) ||
        (model.path !== undefined &&
          (typeof model.path !== 'string' || !model.path || model.path.length > NAME_LIMIT))
      )
        throw invalid();
      const byName = new Map<string, DbtColumnDescriptionColumn>();
      for (const column of model.columns) {
        if (
          !column ||
          typeof column !== 'object' ||
          Array.isArray(column) ||
          !nameOk(column.name) ||
          byName.has(column.name) ||
          !Array.isArray(column.classificationIds)
        )
          throw invalid();
        if (++columnsSeen > COLUMN_LIMIT) throw invalid();
        for (const id of column.classificationIds) {
          if (!idOk(id) || ++classificationsSeen > CLASSIFICATION_LIMIT) throw invalid();
        }
        if (column.description !== undefined) {
          const description = column.description;
          if (!description || typeof description !== 'object' || Array.isArray(description))
            throw invalid();
          if (description.kind === 'text') {
            if (typeof description.value !== 'string' || description.value.length > 10000)
              throw invalid();
          } else if (description.kind === 'doc_ref') {
            if (typeof description.resolved !== 'boolean') throw invalid();
          } else throw invalid();
        }
        if (column.line !== undefined && (!Number.isSafeInteger(column.line) || column.line < 1))
          throw invalid();
        byName.set(column.name, column);
      }
      models.set(model.uniqueId, byName);
    }
    return models;
  };
  const base = validate(input.base);
  const head = validate(input.head);
  if (!input.base.complete)
    return {
      losses: [],
      uncomparable: [{ reason: 'incomplete-base-coverage' }],
      evidenceLevel: 'model_inferred',
    };
  if (!input.head.complete)
    return {
      losses: [],
      uncomparable: [{ reason: 'incomplete-head-coverage' }],
      evidenceLevel: 'model_inferred',
    };

  const losses: DbtColumnDescriptionLoss[] = [];
  const uncomparable: DbtColumnDescriptionUncomparable[] = [];
  const populated = (description: DbtColumnDescription | undefined): boolean | 'unknown' => {
    if (!description) return 'unknown';
    if (description.kind === 'doc_ref') return description.resolved ? true : 'unknown';
    return description.value.trim().length > 0;
  };
  const classifications = (column: DbtColumnDescriptionColumn) =>
    [...new Set(column.classificationIds)].sort();
  for (const [modelId, oldColumns] of [...base].sort(([a], [b]) => a.localeCompare(b))) {
    const currentColumns = head.get(modelId);
    if (!currentColumns) continue;
    const currentModel = input.head.models.find((model) => model.uniqueId === modelId)!;
    for (const [columnName, oldColumn] of [...oldColumns].sort(([a], [b]) => a.localeCompare(b))) {
      if (!classifications(oldColumn).length) continue;
      const current = currentColumns.get(columnName);
      if (!current) {
        uncomparable.push({ modelId, columnName, reason: 'column-missing' });
        continue;
      }
      if (JSON.stringify(classifications(oldColumn)) !== JSON.stringify(classifications(current))) {
        uncomparable.push({ modelId, columnName, reason: 'classification-changed' });
        continue;
      }
      const before = populated(oldColumn.description);
      const after = populated(current.description);
      if (before === 'unknown' || after === 'unknown') {
        const unresolved = [oldColumn.description, current.description].some(
          (description) => description?.kind === 'doc_ref' && !description.resolved,
        );
        uncomparable.push({
          modelId,
          columnName,
          reason: unresolved ? 'unresolved-doc-reference' : 'description-metadata-absent',
        });
      } else if (before && !after) {
        const source =
          current.line !== undefined || currentModel.path !== undefined
            ? {
                ...(currentModel.path === undefined ? {} : { path: currentModel.path }),
                ...(current.line === undefined ? {} : { line: current.line }),
              }
            : undefined;
        losses.push({ modelId, columnName, ...(source ? { source } : {}) });
      }
    }
  }
  return { losses, uncomparable, evidenceLevel: 'model_inferred' };
}
