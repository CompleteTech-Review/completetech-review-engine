export const DBT_CLASSIFIED_COLUMN_TEST_KIND_LOSS_VERSION = '1.0.0';

const MODEL_LIMIT = 5000;
const COLUMN_LIMIT = 20000;
const TEST_LIMIT = 20000;
const CLASSIFICATION_LIMIT = 20000;
const MULTI_COLUMN_MEMBER_LIMIT = 64;
const ID_LIMIT = 512;

export type DbtClassifiedColumnTestScope =
  | { readonly kind: 'column'; readonly columnName: string }
  | { readonly kind: 'multi_column'; readonly columnNames: readonly string[] }
  | { readonly kind: 'model' }
  | { readonly kind: 'unresolved' };

export interface DbtClassifiedColumnTestKindModel {
  readonly modelId: string;
  readonly enabled: boolean;
}

export interface DbtClassifiedColumnTestKindColumn {
  readonly modelId: string;
  readonly columnName: string;
  /** Caller-normalized explicit classification identifiers. Empty means unclassified. */
  readonly classificationIds: readonly string[];
}

export interface DbtClassifiedColumnTestKindTest {
  readonly testId: string;
  readonly modelId: string;
  readonly scope: DbtClassifiedColumnTestScope;
  /** Explicit generic test kind; null when unresolved. Never inferred from testId. */
  readonly testKind: string | null;
  readonly enabled: boolean;
}

export interface DbtClassifiedColumnTestKindInventory {
  readonly complete: boolean;
  readonly models: readonly DbtClassifiedColumnTestKindModel[];
  readonly columns: readonly DbtClassifiedColumnTestKindColumn[];
  readonly tests: readonly DbtClassifiedColumnTestKindTest[];
}

export interface DbtClassifiedColumnTestKindLoss {
  readonly modelId: string;
  readonly columnName: string;
  readonly classificationIds: readonly string[];
  readonly lostTestKind: string;
  readonly formerCoveringTestIds: readonly string[];
  readonly remainingTestKinds: readonly string[];
  readonly remainingTestIds: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export type DbtClassifiedColumnTestKindInconclusive =
  | { readonly side: 'before' | 'after'; readonly reason: 'incomplete-inventory' }
  | {
      readonly side: 'before' | 'after';
      readonly reason: 'unresolved-model';
      readonly modelId: string;
      readonly testId?: string;
      readonly columnName?: string;
    }
  | {
      readonly side: 'before' | 'after';
      readonly reason: 'unresolved-column';
      readonly modelId: string;
      readonly columnName: string;
      readonly testId: string;
    }
  | {
      readonly side: 'before' | 'after';
      readonly reason: 'unresolved-test-scope';
      readonly modelId: string;
      readonly testId: string;
    }
  | {
      readonly side: 'before' | 'after';
      readonly reason: 'unresolved-test-kind';
      readonly modelId: string;
      readonly columnName: string;
      readonly testId: string;
    }
  | {
      readonly side: 'before' | 'after';
      readonly reason: 'ambiguous-multi-column-test';
      readonly modelId: string;
      readonly columnName: string;
      readonly testId: string;
    };

export interface DbtClassifiedColumnTestKindLossReport {
  readonly validatorVersion: typeof DBT_CLASSIFIED_COLUMN_TEST_KIND_LOSS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly losses: readonly DbtClassifiedColumnTestKindLoss[];
  readonly inconclusive: readonly DbtClassifiedColumnTestKindInconclusive[];
}

interface IndexedInventory {
  readonly models: ReadonlyMap<string, DbtClassifiedColumnTestKindModel>;
  readonly columns: ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>;
  readonly tests: readonly DbtClassifiedColumnTestKindTest[];
}

function invalid(): never {
  throw new Error('invalid dbt classified column test kind inventory');
}

function compareId(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function idOk(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= ID_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}

function nameOk(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= ID_LIMIT;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function indexInventory(inventory: DbtClassifiedColumnTestKindInventory): IndexedInventory {
  if (
    !isPlainObject(inventory) ||
    typeof inventory.complete !== 'boolean' ||
    !Array.isArray(inventory.models) ||
    !Array.isArray(inventory.columns) ||
    !Array.isArray(inventory.tests) ||
    inventory.models.length > MODEL_LIMIT ||
    inventory.columns.length > COLUMN_LIMIT ||
    inventory.tests.length > TEST_LIMIT
  ) {
    invalid();
  }

  const models = new Map<string, DbtClassifiedColumnTestKindModel>();
  for (const model of inventory.models) {
    if (
      !isPlainObject(model) ||
      !idOk(model.modelId) ||
      typeof model.enabled !== 'boolean' ||
      models.has(model.modelId)
    ) {
      invalid();
    }
    models.set(model.modelId, { modelId: model.modelId, enabled: model.enabled });
  }

  let classificationCount = 0;
  const columns = new Map<string, Map<string, readonly string[]>>();
  for (const column of inventory.columns) {
    if (
      !isPlainObject(column) ||
      !idOk(column.modelId) ||
      !nameOk(column.columnName) ||
      !Array.isArray(column.classificationIds)
    ) {
      invalid();
    }
    let modelColumns = columns.get(column.modelId);
    if (!modelColumns) {
      modelColumns = new Map<string, readonly string[]>();
      columns.set(column.modelId, modelColumns);
    }
    if (modelColumns.has(column.columnName)) invalid();
    const ids = new Set<string>();
    for (const classificationId of column.classificationIds) {
      if (!idOk(classificationId)) invalid();
      if (++classificationCount > CLASSIFICATION_LIMIT) invalid();
      ids.add(classificationId);
    }
    modelColumns.set(column.columnName, [...ids].sort(compareId));
  }

  const seenTestIds = new Set<string>();
  const tests: DbtClassifiedColumnTestKindTest[] = [];
  for (const test of inventory.tests) {
    if (
      !isPlainObject(test) ||
      !idOk(test.testId) ||
      seenTestIds.has(test.testId) ||
      !idOk(test.modelId) ||
      typeof test.enabled !== 'boolean' ||
      (test.testKind !== null && !idOk(test.testKind)) ||
      !isPlainObject(test.scope)
    ) {
      invalid();
    }
    seenTestIds.add(test.testId);

    const scopeKind = test.scope.kind;
    let normalizedScope: DbtClassifiedColumnTestScope;
    if (scopeKind === 'column') {
      if (!nameOk(test.scope.columnName)) invalid();
      normalizedScope = { kind: 'column', columnName: test.scope.columnName };
    } else if (scopeKind === 'multi_column') {
      const names = test.scope.columnNames;
      if (!Array.isArray(names) || names.length < 2 || names.length > MULTI_COLUMN_MEMBER_LIMIT) {
        invalid();
      }
      const uniqueNames = new Set<string>();
      for (const name of names) {
        if (!nameOk(name) || uniqueNames.has(name)) invalid();
        uniqueNames.add(name);
      }
      normalizedScope = { kind: 'multi_column', columnNames: [...uniqueNames].sort(compareId) };
    } else if (scopeKind === 'model') {
      normalizedScope = { kind: 'model' };
    } else if (scopeKind === 'unresolved') {
      normalizedScope = { kind: 'unresolved' };
    } else {
      invalid();
    }

    tests.push({
      testId: test.testId,
      modelId: test.modelId,
      scope: normalizedScope,
      testKind: test.testKind,
      enabled: test.enabled,
    });
  }

  return { models, columns, tests };
}

function getColumnMap<T>(outer: Map<string, Map<string, T>>, modelId: string): Map<string, T> {
  let inner = outer.get(modelId);
  if (!inner) {
    inner = new Map<string, T>();
    outer.set(modelId, inner);
  }
  return inner;
}

function hasColumn(
  columns: ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>,
  modelId: string,
  columnName: string,
): boolean {
  return columns.get(modelId)?.has(columnName) ?? false;
}

function sortInconclusive(
  items: readonly DbtClassifiedColumnTestKindInconclusive[],
): DbtClassifiedColumnTestKindInconclusive[] {
  const unique = new Map<string, DbtClassifiedColumnTestKindInconclusive>();
  for (const item of items) {
    unique.set(JSON.stringify(item), item);
  }
  return [...unique.values()].sort((left, right) => {
    const leftModel = 'modelId' in left ? left.modelId : '';
    const rightModel = 'modelId' in right ? right.modelId : '';
    const leftCol = 'columnName' in left ? (left.columnName ?? '') : '';
    const rightCol = 'columnName' in right ? (right.columnName ?? '') : '';
    const leftTest = 'testId' in left ? (left.testId ?? '') : '';
    const rightTest = 'testId' in right ? (right.testId ?? '') : '';
    return (
      compareId(left.side, right.side) ||
      compareId(left.reason, right.reason) ||
      compareId(leftModel, rightModel) ||
      compareId(leftCol, rightCol) ||
      compareId(leftTest, rightTest)
    );
  });
}

/**
 * Evaluate whether retained classified columns lose any direct generic dbt test kind
 * between two complete normalized inventories. Never executes dbt or infers semantics
 * from test names.
 */
export function compareDbtClassifiedColumnTestKindLoss(input: {
  readonly before: DbtClassifiedColumnTestKindInventory;
  readonly after: DbtClassifiedColumnTestKindInventory;
}): DbtClassifiedColumnTestKindLossReport {
  if (!isPlainObject(input)) invalid();
  const before = indexInventory(input.before);
  const after = indexInventory(input.after);

  if (!input.before.complete) {
    return {
      validatorVersion: DBT_CLASSIFIED_COLUMN_TEST_KIND_LOSS_VERSION,
      evidenceLevel: 'model_inferred',
      losses: [],
      inconclusive: [{ side: 'before', reason: 'incomplete-inventory' }],
    };
  }
  if (!input.after.complete) {
    return {
      validatorVersion: DBT_CLASSIFIED_COLUMN_TEST_KIND_LOSS_VERSION,
      evidenceLevel: 'model_inferred',
      losses: [],
      inconclusive: [{ side: 'after', reason: 'incomplete-inventory' }],
    };
  }

  const retainedClassified = new Map<string, Map<string, readonly string[]>>();
  for (const [modelId, beforeModel] of before.models) {
    if (!beforeModel.enabled) continue;
    const afterModel = after.models.get(modelId);
    if (!afterModel?.enabled) continue;
    const beforeColumns = before.columns.get(modelId);
    const afterColumns = after.columns.get(modelId);
    if (!beforeColumns || !afterColumns) continue;
    for (const [columnName, classificationIds] of beforeColumns) {
      if (classificationIds.length === 0) continue;
      if (!afterColumns.has(columnName)) continue;
      getColumnMap(retainedClassified, modelId).set(columnName, classificationIds);
    }
  }

  const inconclusive: DbtClassifiedColumnTestKindInconclusive[] = [];
  const inconclusiveModels = new Set<string>();
  const inconclusiveColumns = new Map<string, Set<string>>();
  const markColumnInconclusive = (modelId: string, columnName: string) => {
    let set = inconclusiveColumns.get(modelId);
    if (!set) {
      set = new Set<string>();
      inconclusiveColumns.set(modelId, set);
    }
    set.add(columnName);
  };

  const collectSide = (side: 'before' | 'after', snapshot: IndexedInventory) => {
    const byKind = new Map<string, Map<string, Map<string, string[]>>>();
    const allTestIds = new Map<string, Map<string, string[]>>();

    for (const [modelId, modelColumns] of snapshot.columns) {
      if (!snapshot.models.has(modelId)) {
        for (const columnName of modelColumns.keys()) {
          inconclusive.push({ side, reason: 'unresolved-model', modelId, columnName });
        }
      }
    }

    for (const test of snapshot.tests) {
      if (!test.enabled) continue;
      const model = snapshot.models.get(test.modelId);
      if (!model) {
        inconclusive.push({
          side,
          reason: 'unresolved-model',
          modelId: test.modelId,
          testId: test.testId,
        });
        continue;
      }
      if (!model.enabled) continue;

      const classifiedOnModel = retainedClassified.get(test.modelId);
      if (test.scope.kind === 'unresolved') {
        if (classifiedOnModel && classifiedOnModel.size > 0) {
          inconclusiveModels.add(test.modelId);
          inconclusive.push({
            side,
            reason: 'unresolved-test-scope',
            modelId: test.modelId,
            testId: test.testId,
          });
        }
        continue;
      }

      if (test.scope.kind === 'multi_column') {
        for (const memberColumn of test.scope.columnNames) {
          if (!hasColumn(snapshot.columns, test.modelId, memberColumn)) {
            inconclusive.push({
              side,
              reason: 'unresolved-column',
              modelId: test.modelId,
              columnName: memberColumn,
              testId: test.testId,
            });
            continue;
          }
          if (classifiedOnModel?.has(memberColumn)) {
            markColumnInconclusive(test.modelId, memberColumn);
            inconclusive.push({
              side,
              reason: 'ambiguous-multi-column-test',
              modelId: test.modelId,
              columnName: memberColumn,
              testId: test.testId,
            });
          }
        }
        continue;
      }

      if (test.scope.kind === 'model') continue;

      const { columnName } = test.scope;
      if (!hasColumn(snapshot.columns, test.modelId, columnName)) {
        inconclusive.push({
          side,
          reason: 'unresolved-column',
          modelId: test.modelId,
          columnName,
          testId: test.testId,
        });
        continue;
      }

      if (!classifiedOnModel?.has(columnName)) continue;

      if (test.testKind === null) {
        markColumnInconclusive(test.modelId, columnName);
        inconclusive.push({
          side,
          reason: 'unresolved-test-kind',
          modelId: test.modelId,
          columnName,
          testId: test.testId,
        });
        continue;
      }

      const kindsForCol = getColumnMap(byKind, test.modelId).get(columnName) ?? new Map();
      const idsForKind = kindsForCol.get(test.testKind) ?? [];
      idsForKind.push(test.testId);
      kindsForCol.set(test.testKind, idsForKind);
      getColumnMap(byKind, test.modelId).set(columnName, kindsForCol);

      const idsForCol = getColumnMap(allTestIds, test.modelId).get(columnName) ?? [];
      idsForCol.push(test.testId);
      getColumnMap(allTestIds, test.modelId).set(columnName, idsForCol);
    }

    return { byKind, allTestIds };
  };

  const beforeCoverage = collectSide('before', before);
  const afterCoverage = collectSide('after', after);

  const losses: DbtClassifiedColumnTestKindLoss[] = [];
  for (const modelId of [...retainedClassified.keys()].sort(compareId)) {
    if (inconclusiveModels.has(modelId)) continue;
    const columns = retainedClassified.get(modelId)!;
    const blockedColumns = inconclusiveColumns.get(modelId);
    for (const columnName of [...columns.keys()].sort(compareId)) {
      if (blockedColumns?.has(columnName)) continue;
      const beforeKinds = beforeCoverage.byKind.get(modelId)?.get(columnName);
      if (!beforeKinds) continue;
      const afterKinds = afterCoverage.byKind.get(modelId)?.get(columnName);
      const remainingTestKinds = afterKinds ? [...afterKinds.keys()].sort(compareId) : [];
      const remainingTestIds = [
        ...(afterCoverage.allTestIds.get(modelId)?.get(columnName) ?? []),
      ].sort(compareId);
      const classificationIds = columns.get(columnName)!;

      for (const testKind of [...beforeKinds.keys()].sort(compareId)) {
        if (afterKinds?.has(testKind)) continue;
        losses.push({
          modelId,
          columnName,
          classificationIds,
          lostTestKind: testKind,
          formerCoveringTestIds: [...beforeKinds.get(testKind)!].sort(compareId),
          remainingTestKinds,
          remainingTestIds,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  return {
    validatorVersion: DBT_CLASSIFIED_COLUMN_TEST_KIND_LOSS_VERSION,
    evidenceLevel: 'model_inferred',
    losses,
    inconclusive: sortInconclusive(inconclusive),
  };
}
