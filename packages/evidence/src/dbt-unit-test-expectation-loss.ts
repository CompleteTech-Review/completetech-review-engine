const MODEL_LIMIT = 5_000;
const TEST_LIMIT = 20_000;
const FIELD_LIMIT = 20_000;
const NAME_LIMIT = 512;

export const DBT_UNIT_TEST_EXPECTATION_LOSS_VERSION = '1.0.0';

export interface DbtUnitTestFixture {
  readonly testId: string;
  /** Explicit field names in expected rows; values are intentionally not accepted. */
  readonly expectedFields: readonly string[];
  /** True when expected rows are decoded and complete for this test. */
  readonly complete: boolean;
  /** SQL-generated expectations cannot be compared as decoded field inventories. */
  readonly sqlGenerated?: boolean;
}

export interface DbtUnitTestModel {
  readonly modelId: string;
  readonly classifiedColumns: readonly string[];
  readonly tests: readonly DbtUnitTestFixture[];
}

export interface DbtUnitTestInventory {
  readonly sourceId: string;
  readonly complete: boolean;
  readonly models: readonly DbtUnitTestModel[];
}

export interface DbtUnitTestExpectationChange {
  readonly modelId: string;
  readonly columnName: string;
  readonly testId: string;
  readonly sourceId: string;
  readonly evidenceLevel: 'model_inferred';
}

export type DbtUnitTestExpectationUnresolved =
  | {
      readonly modelId: string;
      readonly testId: string;
      readonly sourceId: string;
      readonly reason: 'incomplete-inventory' | 'incomplete-fixture' | 'sql-generated-fixture';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly reason: 'incomplete-before-inventory' | 'incomplete-after-inventory';
      readonly evidenceLevel: 'model_inferred';
    };

/** Compare decoded expected field presence; fixture values and dbt execution are outside this contract. */
export function compareDbtUnitTestExpectationLoss(input: {
  readonly before: DbtUnitTestInventory;
  readonly after: DbtUnitTestInventory;
}): {
  readonly validatorVersion: typeof DBT_UNIT_TEST_EXPECTATION_LOSS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly removedAssertions: readonly DbtUnitTestExpectationChange[];
  readonly lostCoverage: readonly Omit<DbtUnitTestExpectationChange, 'testId'>[];
  readonly removedModels: readonly {
    readonly modelId: string;
    readonly sourceId: string;
    readonly evidenceLevel: 'model_inferred';
  }[];
  readonly unresolved: readonly DbtUnitTestExpectationUnresolved[];
} {
  const invalid = () => new Error('invalid dbt unit test expectation inventory');
  const idOk = (v: unknown): v is string =>
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= NAME_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(v) &&
    v.split('/').every((p) => p && p !== '.' && p !== '..');
  const nameOk = (v: unknown): v is string =>
    typeof v === 'string' && v.length > 0 && v.length <= NAME_LIMIT;
  if (!input || typeof input !== 'object') throw invalid();
  let fixtures = 0;
  let fields = 0;
  const normalize = (inventory: DbtUnitTestInventory) => {
    if (
      !inventory ||
      typeof inventory !== 'object' ||
      !idOk(inventory.sourceId) ||
      typeof inventory.complete !== 'boolean' ||
      !Array.isArray(inventory.models) ||
      inventory.models.length > MODEL_LIMIT
    )
      throw invalid();
    const models = new Map<string, DbtUnitTestModel>();
    for (const model of inventory.models) {
      if (
        !model ||
        typeof model !== 'object' ||
        !idOk(model.modelId) ||
        models.has(model.modelId) ||
        !Array.isArray(model.classifiedColumns) ||
        !Array.isArray(model.tests)
      )
        throw invalid();
      const columns = new Set<string>();
      for (const column of model.classifiedColumns) {
        if (!nameOk(column) || columns.has(column)) throw invalid();
        columns.add(column);
        if (++fields > FIELD_LIMIT) throw invalid();
      }
      const tests = new Set<string>();
      for (const test of model.tests) {
        if (
          !test ||
          typeof test !== 'object' ||
          !idOk(test.testId) ||
          tests.has(test.testId) ||
          typeof test.complete !== 'boolean' ||
          (test.sqlGenerated !== undefined && typeof test.sqlGenerated !== 'boolean') ||
          !Array.isArray(test.expectedFields)
        )
          throw invalid();
        tests.add(test.testId);
        if (++fixtures > TEST_LIMIT) throw invalid();
        const expected = new Set<string>();
        for (const field of test.expectedFields) {
          if (!nameOk(field) || expected.has(field)) throw invalid();
          expected.add(field);
          if (++fields > FIELD_LIMIT) throw invalid();
        }
      }
      models.set(model.modelId, model);
    }
    return models;
  };
  const before = normalize(input.before);
  const after = normalize(input.after);
  const unresolved: DbtUnitTestExpectationUnresolved[] = [];
  if (!input.before.complete)
    unresolved.push({ reason: 'incomplete-before-inventory', evidenceLevel: 'model_inferred' });
  if (!input.after.complete)
    unresolved.push({ reason: 'incomplete-after-inventory', evidenceLevel: 'model_inferred' });
  const removedAssertions: DbtUnitTestExpectationChange[] = [];
  const lostCoverage: Omit<DbtUnitTestExpectationChange, 'testId'>[] = [];
  const removedModels: { modelId: string; sourceId: string; evidenceLevel: 'model_inferred' }[] =
    [];
  if (input.before.complete && input.after.complete) {
    for (const modelId of [...before.keys()].sort()) {
      const oldModel = before.get(modelId)!;
      const newModel = after.get(modelId);
      if (!newModel) {
        removedModels.push({
          modelId,
          sourceId: input.before.sourceId,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      const newTests = new Map(newModel.tests.map((t) => [t.testId, t]));
      for (const test of oldModel.tests)
        if (!test.complete || test.sqlGenerated)
          unresolved.push({
            modelId,
            testId: test.testId,
            sourceId: input.before.sourceId,
            reason: test.sqlGenerated ? 'sql-generated-fixture' : 'incomplete-fixture',
            evidenceLevel: 'model_inferred',
          });
      for (const test of newModel.tests)
        if (!test.complete || test.sqlGenerated)
          unresolved.push({
            modelId,
            testId: test.testId,
            sourceId: input.after.sourceId,
            reason: test.sqlGenerated ? 'sql-generated-fixture' : 'incomplete-fixture',
            evidenceLevel: 'model_inferred',
          });
      const oldColumns = [...new Set(oldModel.classifiedColumns)].sort();
      for (const columnName of oldColumns) {
        const covering = oldModel.tests.filter(
          (t) => t.complete && !t.sqlGenerated && t.expectedFields.includes(columnName),
        );
        if (!covering.length) continue;
        const remaining = covering.filter(
          (t) =>
            newTests.get(t.testId)?.complete &&
            !newTests.get(t.testId)?.sqlGenerated &&
            newTests.get(t.testId)!.expectedFields.includes(columnName),
        );
        for (const test of covering)
          if (!remaining.some((t) => t.testId === test.testId))
            removedAssertions.push({
              modelId,
              columnName,
              testId: test.testId,
              sourceId: input.after.sourceId,
              evidenceLevel: 'model_inferred',
            });
        const afterHasCoverage = newModel.tests.some(
          (t) => t.complete && !t.sqlGenerated && t.expectedFields.includes(columnName),
        );
        const afterHasUnknownFixture = newModel.tests.some((t) => !t.complete || t.sqlGenerated);
        if (!afterHasCoverage && !afterHasUnknownFixture)
          lostCoverage.push({
            modelId,
            columnName,
            sourceId: input.after.sourceId,
            evidenceLevel: 'model_inferred',
          });
      }
    }
  }
  const sort = <T extends Record<string, string>>(a: T, b: T) =>
    JSON.stringify(a).localeCompare(JSON.stringify(b));
  const unique = <T>(items: T[]) =>
    [...new Map(items.map((x) => [JSON.stringify(x), x])).values()].sort(
      sort as (a: T, b: T) => number,
    );
  return {
    validatorVersion: DBT_UNIT_TEST_EXPECTATION_LOSS_VERSION,
    evidenceLevel: 'model_inferred',
    removedAssertions: unique(removedAssertions),
    lostCoverage: unique(lostCoverage),
    removedModels: unique(removedModels),
    unresolved: unique(unresolved),
  };
}
