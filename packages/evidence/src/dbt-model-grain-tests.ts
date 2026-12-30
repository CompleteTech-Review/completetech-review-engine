/** Compares caller-normalized dbt test bindings against caller-declared model grains. */
export const DBT_MODEL_GRAIN_TESTS_VERSION = '1.0.0';
const RECORD_LIMIT = 5000;
const VALUE_LIMIT = 512;

export interface DbtGrainModel {
  readonly unique_id: string;
  readonly grain_columns: readonly string[];
}
export interface DbtGrainTestBinding {
  readonly test_id: string;
  readonly model_id: string;
  readonly semantics: string;
  readonly columns: readonly string[];
  readonly enabled: boolean;
}
export interface DbtGrainInventory {
  readonly models: readonly DbtGrainModel[];
  readonly tests: readonly DbtGrainTestBinding[];
}
export type DbtGrainRegressionCode =
  'model-removed' | 'missing-not-null' | 'missing-grain-uniqueness';
export interface DbtGrainRegression {
  readonly model_id: string;
  readonly code: DbtGrainRegressionCode;
  readonly column?: string;
  readonly before_test_ids: readonly string[];
  readonly after_test_ids: readonly string[];
}
export interface DbtGrainDiagnostic {
  readonly code: 'unknown-semantics' | 'unresolved-model';
  readonly side: 'before' | 'after';
  readonly model_id: string;
  readonly test_id: string;
}
export interface DbtGrainModelResult {
  readonly model_id: string;
  readonly status: 'covered' | 'regressed' | 'inconclusive';
}

/** Test columns and grain columns are names supplied by the caller; no SQL or manifest parsing occurs. */
export function compareDbtModelGrainTests(input: {
  readonly before: DbtGrainInventory;
  readonly after: DbtGrainInventory;
}): {
  readonly validatorVersion: typeof DBT_MODEL_GRAIN_TESTS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly models: readonly DbtGrainModelResult[];
  readonly regressions: readonly DbtGrainRegression[];
  readonly diagnostics: readonly DbtGrainDiagnostic[];
} {
  const invalid = () => new Error('invalid dbt model grain test input');
  const validName = (v: unknown): v is string =>
    typeof v === 'string' && v.length > 0 && v.length <= VALUE_LIMIT;
  if (!input || !input.before || !input.after) throw invalid();
  const indexes = new Map<'before' | 'after', Map<string, DbtGrainModel>>();
  const diagnostics: DbtGrainDiagnostic[] = [];
  const bindings = new Map<'before' | 'after', Map<string, DbtGrainTestBinding[]>>();
  for (const side of ['before', 'after'] as const) {
    const inventory = input[side];
    if (
      !Array.isArray(inventory.models) ||
      !Array.isArray(inventory.tests) ||
      inventory.models.length + inventory.tests.length > RECORD_LIMIT
    )
      throw invalid();
    const models = new Map<string, DbtGrainModel>();
    for (const model of inventory.models) {
      if (
        !model ||
        !validName(model.unique_id) ||
        !Array.isArray(model.grain_columns) ||
        !model.grain_columns.length ||
        model.grain_columns.some((c: unknown) => !validName(c)) ||
        new Set(model.grain_columns).size !== model.grain_columns.length ||
        models.has(model.unique_id)
      )
        throw invalid();
      models.set(model.unique_id, model);
    }
    const byModel = new Map<string, DbtGrainTestBinding[]>();
    const ids = new Set<string>();
    for (const test of inventory.tests) {
      if (
        !test ||
        !validName(test.test_id) ||
        !validName(test.model_id) ||
        !validName(test.semantics) ||
        !Array.isArray(test.columns) ||
        test.columns.some((c: unknown) => !validName(c)) ||
        typeof test.enabled !== 'boolean' ||
        ids.has(test.test_id)
      )
        throw invalid();
      ids.add(test.test_id);
      if (!test.enabled) continue;
      if (!models.has(test.model_id)) {
        diagnostics.push({
          code: 'unresolved-model',
          side,
          model_id: test.model_id,
          test_id: test.test_id,
        });
        continue;
      }
      if (!['not_null', 'unique', 'unique_combination_of_columns'].includes(test.semantics))
        diagnostics.push({
          code: 'unknown-semantics',
          side,
          model_id: test.model_id,
          test_id: test.test_id,
        });
      const list = byModel.get(test.model_id) ?? [];
      list.push(test);
      byModel.set(test.model_id, list);
    }
    indexes.set(side, models);
    bindings.set(side, byModel);
  }
  const before = indexes.get('before')!;
  const after = indexes.get('after')!;
  const allIds = [...new Set([...before.keys(), ...after.keys()])].sort();
  const regressions: DbtGrainRegression[] = [];
  const modelResults: DbtGrainModelResult[] = [];
  for (const modelId of allIds) {
    const oldModel = before.get(modelId);
    const newModel = after.get(modelId);
    if (!newModel) {
      if (oldModel)
        regressions.push({
          model_id: modelId,
          code: 'model-removed',
          before_test_ids: [],
          after_test_ids: [],
        });
      modelResults.push({ model_id: modelId, status: 'regressed' });
      continue;
    }
    const oldTests = bindings.get('before')!.get(modelId) ?? [];
    const newTests = bindings.get('after')!.get(modelId) ?? [];
    const oldFor = (kind: string, columns: readonly string[]) =>
      oldTests
        .filter((t) => t.semantics === kind && sameColumns(t.columns, columns))
        .map((t) => t.test_id)
        .sort();
    const newFor = (kind: string, columns: readonly string[]) =>
      newTests
        .filter((t) => t.semantics === kind && sameColumns(t.columns, columns))
        .map((t) => t.test_id)
        .sort();
    for (const column of newModel.grain_columns) {
      const oldIds = oldFor('not_null', [column]);
      const nextIds = newFor('not_null', [column]);
      if (oldIds.length && !nextIds.length)
        regressions.push({
          model_id: modelId,
          code: 'missing-not-null',
          column,
          before_test_ids: oldIds,
          after_test_ids: [],
        });
    }
    const oldGrain = oldModel?.grain_columns ?? newModel.grain_columns;
    const oldUnique = oldFor('unique_combination_of_columns', oldGrain);
    const newUnique = newFor('unique_combination_of_columns', newModel.grain_columns);
    if (!newUnique.length)
      regressions.push({
        model_id: modelId,
        code: 'missing-grain-uniqueness',
        before_test_ids: oldUnique,
        after_test_ids: [],
      });
    const unsure = diagnostics.some(
      (d) =>
        d.model_id === modelId && (d.code === 'unknown-semantics' || d.code === 'unresolved-model'),
    );
    const regressed = regressions.some((r) => r.model_id === modelId);
    modelResults.push({
      model_id: modelId,
      status: unsure ? 'inconclusive' : regressed ? 'regressed' : 'covered',
    });
  }
  return {
    validatorVersion: DBT_MODEL_GRAIN_TESTS_VERSION,
    evidenceLevel: 'model_inferred',
    models: modelResults,
    regressions,
    diagnostics,
  };
}

function sameColumns(left: readonly string[], right: readonly string[]): boolean {
  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();
  return (
    sortedLeft.length === sortedRight.length &&
    sortedLeft.every((value, index) => value === sortedRight[index])
  );
}
