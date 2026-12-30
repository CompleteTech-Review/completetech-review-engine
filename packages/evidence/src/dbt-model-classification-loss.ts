const MODEL_LIMIT = 5000;
const LABELS_PER_MODEL_LIMIT = 100;
const TOTAL_LABEL_LIMIT = 20000;
const LABEL_LENGTH_LIMIT = 128;

export interface DbtNormalizedModelMetadata {
  readonly unique_id: string;
  readonly package_name: string;
  readonly name: string;
  readonly alias: string;
  readonly classification: {
    readonly complete: boolean;
    readonly labels: readonly string[];
  };
  /** Column names mapped to normalized, caller extracted annotation labels. */
  readonly columns: Readonly<Record<string, readonly string[]>>;
}
export interface DbtModelClassificationLoss {
  readonly modelId: string;
  readonly packageName: string;
  readonly name: string;
  readonly beforeAlias: string;
  readonly afterAlias: string;
  readonly lostLabels: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}
export interface DbtModelClassificationReplacement {
  readonly modelId: string;
  readonly packageName: string;
  readonly name: string;
  readonly beforeAlias: string;
  readonly afterAlias: string;
  readonly labels: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}
export type DbtModelClassificationLossDiagnostic =
  | { readonly code: 'unknown-classification-metadata'; readonly modelId: string }
  | { readonly code: 'column-annotations-changed'; readonly modelId: string }
  | {
      readonly code: 'removed-model';
      readonly modelId: string;
      readonly packageName: string;
      readonly name: string;
      readonly alias: string;
    };

/** Compares normalized caller supplied model metadata by exact dbt unique ID. */
export function compareDbtModelClassificationLoss(input: {
  readonly before: readonly DbtNormalizedModelMetadata[];
  readonly after: readonly DbtNormalizedModelMetadata[];
}): {
  readonly evidenceLevel: 'model_inferred';
  readonly losses: readonly DbtModelClassificationLoss[];
  readonly replacements: readonly DbtModelClassificationReplacement[];
  readonly diagnostics: readonly DbtModelClassificationLossDiagnostic[];
} {
  const invalid = () => new Error('invalid dbt model classification loss input');
  const idOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  const labelOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= LABEL_LENGTH_LIMIT &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value);
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.before) ||
    !Array.isArray(input.after) ||
    input.before.length > MODEL_LIMIT ||
    input.after.length > MODEL_LIMIT
  )
    throw invalid();

  let totalLabels = 0;
  const normalize = (records: readonly DbtNormalizedModelMetadata[]) => {
    const map = new Map<string, DbtNormalizedModelMetadata>();
    for (const record of records) {
      if (
        !record ||
        typeof record !== 'object' ||
        Array.isArray(record) ||
        !idOk(record.unique_id) ||
        typeof record.package_name !== 'string' ||
        !idOk(record.package_name) ||
        typeof record.name !== 'string' ||
        !idOk(record.name) ||
        typeof record.alias !== 'string' ||
        !idOk(record.alias) ||
        map.has(record.unique_id) ||
        !record.classification ||
        typeof record.classification !== 'object' ||
        typeof record.classification.complete !== 'boolean' ||
        !Array.isArray(record.classification.labels) ||
        record.classification.labels.length > LABELS_PER_MODEL_LIMIT ||
        !record.columns ||
        typeof record.columns !== 'object' ||
        Array.isArray(record.columns)
      )
        throw invalid();
      const labels = new Set<string>();
      for (const label of record.classification.labels) {
        if (!labelOk(label) || labels.has(label) || ++totalLabels > TOTAL_LABEL_LIMIT)
          throw invalid();
        labels.add(label);
      }
      const columns = Object.entries(record.columns);
      if (columns.length > 5000) throw invalid();
      const seenColumns = new Set<string>();
      for (const [column, annotations] of columns) {
        if (
          !idOk(column) ||
          seenColumns.has(column) ||
          !Array.isArray(annotations) ||
          annotations.length > LABELS_PER_MODEL_LIMIT
        )
          throw invalid();
        seenColumns.add(column);
        const columnLabels = new Set<string>();
        for (const label of annotations) {
          if (!labelOk(label) || columnLabels.has(label) || ++totalLabels > TOTAL_LABEL_LIMIT)
            throw invalid();
          columnLabels.add(label);
        }
      }
      map.set(record.unique_id, record);
    }
    return map;
  };
  const before = normalize(input.before);
  const after = normalize(input.after);
  const losses: DbtModelClassificationLoss[] = [];
  const replacements: DbtModelClassificationReplacement[] = [];
  const diagnostics: DbtModelClassificationLossDiagnostic[] = [];
  for (const [modelId, oldModel] of [...before].sort(([a], [b]) => a.localeCompare(b))) {
    const newModel = after.get(modelId);
    if (!newModel) {
      diagnostics.push({
        code: 'removed-model',
        modelId,
        packageName: oldModel.package_name,
        name: oldModel.name,
        alias: oldModel.alias,
      });
      continue;
    }
    const sameColumns = (model: DbtNormalizedModelMetadata) =>
      JSON.stringify(
        Object.entries(model.columns)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([column, labels]) => [column, [...labels].sort()]),
      );
    const columnsChanged = sameColumns(oldModel) !== sameColumns(newModel);
    const classificationUnknown =
      !oldModel.classification.complete || !newModel.classification.complete;
    if (classificationUnknown)
      diagnostics.push({ code: 'unknown-classification-metadata', modelId });
    if (columnsChanged) diagnostics.push({ code: 'column-annotations-changed', modelId });
    if (classificationUnknown || columnsChanged) continue;
    const oldLabels = new Set(oldModel.classification.labels);
    const newLabels = new Set(newModel.classification.labels);
    const lostLabels = [...oldLabels]
      .filter((label) => !newLabels.has(label))
      .sort((a, b) => a.localeCompare(b));
    const addedLabels = [...newLabels]
      .filter((label) => !oldLabels.has(label))
      .sort((a, b) => a.localeCompare(b));
    if (lostLabels.length)
      losses.push({
        modelId,
        packageName: newModel.package_name,
        name: newModel.name,
        beforeAlias: oldModel.alias,
        afterAlias: newModel.alias,
        lostLabels,
        evidenceLevel: 'model_inferred',
      });
    if (addedLabels.length)
      replacements.push({
        modelId,
        packageName: newModel.package_name,
        name: newModel.name,
        beforeAlias: oldModel.alias,
        afterAlias: newModel.alias,
        labels: addedLabels,
        evidenceLevel: 'model_inferred',
      });
  }
  return { evidenceLevel: 'model_inferred', losses, replacements, diagnostics };
}
