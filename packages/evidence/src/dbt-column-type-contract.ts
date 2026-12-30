const MODEL_LIMIT = 5_000;
const COLUMN_LIMIT = 20_000;
const NAME_LIMIT = 512;
const hasControlCharacters = (value: string): boolean =>
  [...value].some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });

export interface DbtColumnTypeContractColumn {
  /** Canonical column name supplied by the caller. */
  readonly name: string;
  /** Canonical declared dbt contract type supplied by the caller. */
  readonly type?: string;
}

export interface DbtColumnTypeContractModel {
  readonly uniqueId: string;
  readonly contractEnforced: boolean;
  readonly columns: readonly DbtColumnTypeContractColumn[];
}

export interface DbtColumnTypeContractInventory {
  readonly projectId: string;
  readonly targetId: string;
  readonly adapter: string;
  readonly models: readonly DbtColumnTypeContractModel[];
}

export interface DbtColumnTypeChange {
  readonly modelId: string;
  readonly columnName: string;
  readonly beforeType: string;
  readonly afterType: string;
}

export type DbtColumnTypeContractUncomparable =
  | { readonly modelId: string; readonly reason: 'model-removed' }
  | { readonly modelId: string; readonly reason: 'contract-not-enforced-base' }
  | { readonly modelId: string; readonly reason: 'contract-not-enforced-head' }
  | {
      readonly modelId: string;
      readonly columnName: string;
      readonly reason: 'column-removed';
    }
  | {
      readonly modelId: string;
      readonly columnName: string;
      readonly reason: 'type-metadata-unavailable';
    };

/** Compare caller-normalized declared column types in compatible enforced contracts. */
export function compareDbtColumnTypeContract(input: {
  readonly base: DbtColumnTypeContractInventory;
  readonly head: DbtColumnTypeContractInventory;
}): {
  readonly typeChanges: readonly DbtColumnTypeChange[];
  readonly uncomparable: readonly DbtColumnTypeContractUncomparable[];
  readonly evidenceLevel: 'model_inferred';
} {
  const invalid = () => new Error('invalid dbt column type contract inventory');
  const identifierOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= NAME_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  const typeOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= NAME_LIMIT &&
    value.trim() === value &&
    !hasControlCharacters(value);
  const columnNameOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= NAME_LIMIT &&
    value.trim() === value &&
    !hasControlCharacters(value);
  if (!input || typeof input !== 'object') throw invalid();
  let columnCount = 0;
  const validate = (inventory: DbtColumnTypeContractInventory) => {
    if (
      !inventory ||
      typeof inventory !== 'object' ||
      !identifierOk(inventory.projectId) ||
      !identifierOk(inventory.targetId) ||
      !identifierOk(inventory.adapter) ||
      !Array.isArray(inventory.models) ||
      inventory.models.length > MODEL_LIMIT
    )
      throw invalid();
    const models = new Map<string, DbtColumnTypeContractModel>();
    for (const model of inventory.models) {
      if (
        !model ||
        typeof model !== 'object' ||
        Array.isArray(model) ||
        !identifierOk(model.uniqueId) ||
        models.has(model.uniqueId) ||
        typeof model.contractEnforced !== 'boolean' ||
        !Array.isArray(model.columns)
      )
        throw invalid();
      const columns = new Set<string>();
      for (const column of model.columns) {
        if (
          !column ||
          typeof column !== 'object' ||
          Array.isArray(column) ||
          !columnNameOk(column.name) ||
          columns.has(column.name) ||
          (column.type !== undefined && !typeOk(column.type))
        )
          throw invalid();
        if (++columnCount > COLUMN_LIMIT) throw invalid();
        columns.add(column.name);
      }
      models.set(model.uniqueId, model);
    }
    return models;
  };
  const base = validate(input.base);
  const head = validate(input.head);
  if (
    input.base.projectId !== input.head.projectId ||
    input.base.targetId !== input.head.targetId ||
    input.base.adapter !== input.head.adapter
  )
    throw invalid();

  const typeChanges: DbtColumnTypeChange[] = [];
  const uncomparable: DbtColumnTypeContractUncomparable[] = [];
  for (const modelId of [...base.keys()].sort()) {
    const beforeModel = base.get(modelId)!;
    const afterModel = head.get(modelId);
    if (!afterModel) {
      uncomparable.push({ modelId, reason: 'model-removed' });
      continue;
    }
    if (!beforeModel.contractEnforced) {
      uncomparable.push({ modelId, reason: 'contract-not-enforced-base' });
    }
    if (!afterModel.contractEnforced) {
      uncomparable.push({ modelId, reason: 'contract-not-enforced-head' });
    }
    if (!beforeModel.contractEnforced || !afterModel.contractEnforced) continue;

    const afterColumns = new Map(afterModel.columns.map((column) => [column.name, column]));
    for (const beforeColumn of [...beforeModel.columns].sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const afterColumn = afterColumns.get(beforeColumn.name);
      if (!afterColumn) {
        uncomparable.push({
          modelId,
          columnName: beforeColumn.name,
          reason: 'column-removed',
        });
      } else if (beforeColumn.type === undefined || afterColumn.type === undefined) {
        uncomparable.push({
          modelId,
          columnName: beforeColumn.name,
          reason: 'type-metadata-unavailable',
        });
      } else if (beforeColumn.type !== afterColumn.type) {
        typeChanges.push({
          modelId,
          columnName: beforeColumn.name,
          beforeType: beforeColumn.type,
          afterType: afterColumn.type,
        });
      }
    }
  }
  typeChanges.sort(
    (a, b) => a.modelId.localeCompare(b.modelId) || a.columnName.localeCompare(b.columnName),
  );
  uncomparable.sort(
    (a, b) =>
      a.modelId.localeCompare(b.modelId) ||
      ('columnName' in a ? a.columnName : '').localeCompare(
        'columnName' in b ? b.columnName : '',
      ) ||
      a.reason.localeCompare(b.reason),
  );
  return { typeChanges, uncomparable, evidenceLevel: 'model_inferred' };
}
