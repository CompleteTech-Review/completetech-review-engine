import type { DbtTestColumnAttachment, DbtTestColumnScope } from './dbt-test-column-scope.js';
import type { CoverageStatus, RetentionAssetIdentity } from './retention-path-coverage.js';

export interface DbtFailureStorageAttachment extends DbtTestColumnAttachment {
  /** Caller-resolved persistence after overrides. Null means inheritance is unresolved. */
  readonly effectiveStoreFailures: boolean | null;
  readonly resultRelation: string | null;
}

interface ClassifiedModel {
  readonly modelId: string;
  readonly sourceRelation: string;
  readonly requiresRetentionPath: boolean;
}

export interface DbtFailureStorageInventory {
  readonly repository: string;
  readonly revision: string;
  readonly complete: boolean;
  readonly classifiedModels: readonly ClassifiedModel[];
  readonly attachments: readonly DbtFailureStorageAttachment[];
  /** Exact relation assets with caller-assessed coverage of the required path. */
  readonly coverage: readonly (RetentionAssetIdentity & { readonly status: CoverageStatus })[];
}

export interface DbtFailureRetentionGap {
  readonly baseTestId: string;
  readonly testId: string;
  readonly sourceRelation: string;
  readonly previousResultRelation: string | null;
  readonly resultRelation: string;
  readonly evidenceLevel: 'model_inferred';
}

const invalid = () => new Error('invalid dbt failure storage inventory');
const isRecord = (value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const validId = (value: unknown) =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(value) &&
  value.split('/').every((part) => part && part !== '.' && part !== '..');
// One normalized database.schema.identifier key, without quoting or implicit namespaces.
const validRelation = (value: unknown) =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);

function validScope(scope: DbtTestColumnScope | null, resolved: boolean) {
  if (scope === null) return !resolved;
  return (
    isRecord(scope) &&
    (scope.kind === 'model' ||
      (scope.kind === 'column' &&
        typeof scope.columnName === 'string' &&
        scope.columnName.length > 0 &&
        scope.columnName.length <= 512))
  );
}

function index(inventory: DbtFailureStorageInventory) {
  if (
    !isRecord(inventory) ||
    !validId(inventory.repository) ||
    !validId(inventory.revision) ||
    typeof inventory.complete !== 'boolean' ||
    !Array.isArray(inventory.attachments) ||
    inventory.attachments.length > 5000 ||
    !Array.isArray(inventory.classifiedModels) ||
    inventory.classifiedModels.length > 5000 ||
    !Array.isArray(inventory.coverage) ||
    inventory.coverage.length > 10000
  )
    throw invalid();

  const models = new Map<string, ClassifiedModel>();
  for (const model of inventory.classifiedModels) {
    if (
      !isRecord(model) ||
      !validId(model.modelId) ||
      models.has(model.modelId) ||
      !validRelation(model.sourceRelation) ||
      typeof model.requiresRetentionPath !== 'boolean'
    )
      throw invalid();
    models.set(model.modelId, model);
  }

  const tests = new Map<string, DbtFailureStorageAttachment>();
  const testIds = new Set<string>();
  for (const test of inventory.attachments) {
    if (
      !isRecord(test) ||
      !validId(test.logicalTestId) ||
      tests.has(test.logicalTestId) ||
      !validId(test.testId) ||
      testIds.has(test.testId) ||
      !validId(test.modelId) ||
      typeof test.enabled !== 'boolean' ||
      typeof test.resolved !== 'boolean' ||
      !validScope(test.scope, test.resolved) ||
      (test.effectiveStoreFailures !== null && typeof test.effectiveStoreFailures !== 'boolean') ||
      (test.resultRelation !== null && !validRelation(test.resultRelation))
    )
      throw invalid();
    tests.set(test.logicalTestId, test);
    testIds.add(test.testId);
  }

  const paths = new Map<string, CoverageStatus>();
  for (const row of inventory.coverage) {
    if (
      !isRecord(row) ||
      row.repository !== inventory.repository ||
      row.revision !== inventory.revision ||
      !validRelation(row.asset) ||
      paths.has(row.asset) ||
      (row.status !== 'observed' && row.status !== 'missing' && row.status !== 'unknown')
    )
      throw invalid();
    paths.set(row.asset, row.status);
  }
  return { models, tests, paths };
}

// A declared target alone says nothing about whether storage is effective.
function storedOutput(
  test: DbtFailureStorageAttachment,
  paths: ReadonlyMap<string, CoverageStatus>,
) {
  if (test.effectiveStoreFailures === false) return { status: 'off', relation: null } as const;
  if (test.effectiveStoreFailures === null || test.resultRelation === null)
    return { status: 'unknown', relation: null } as const;
  return {
    status: paths.get(test.resultRelation) ?? 'unknown',
    relation: test.resultRelation,
  } as const;
}

/** Compare normalized declarations only. A missing coverage record is always unknown. */
export function compareDbtTestStoreFailureRetention(input: {
  readonly base: DbtFailureStorageInventory;
  readonly head: DbtFailureStorageInventory;
}): {
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtFailureRetentionGap[];
  readonly uncomparableTestIds: readonly string[];
} {
  if (!isRecord(input)) throw invalid();
  const base = index(input.base);
  const head = index(input.head);
  if (
    input.base.repository !== input.head.repository ||
    input.base.revision === input.head.revision
  )
    throw invalid();

  const findings: DbtFailureRetentionGap[] = [];
  const uncomparableTestIds: string[] = [];
  for (const logicalId of [...head.tests.keys()].sort()) {
    const before = base.tests.get(logicalId);
    const after = head.tests.get(logicalId)!;
    if (
      !before?.enabled ||
      !after.enabled ||
      before.modelId !== after.modelId ||
      after.effectiveStoreFailures === false
    )
      continue;
    const oldModel = base.models.get(before.modelId);
    const model = head.models.get(after.modelId);
    if (!oldModel?.requiresRetentionPath || !model?.requiresRetentionPath) continue;
    if (
      !input.base.complete ||
      !input.head.complete ||
      !before.resolved ||
      !after.resolved ||
      !before.scope ||
      !after.scope
    ) {
      uncomparableTestIds.push(after.testId);
      continue;
    }
    if (
      before.scope.kind !== after.scope.kind ||
      (before.scope.kind === 'column' &&
        after.scope.kind === 'column' &&
        before.scope.columnName !== after.scope.columnName)
    )
      continue;

    const previousSource = base.paths.get(oldModel.sourceRelation) ?? 'unknown';
    const source = head.paths.get(model.sourceRelation) ?? 'unknown';
    if (previousSource === 'missing' || source === 'missing') continue;

    const previous = storedOutput(before, base.paths);
    const current = storedOutput(after, head.paths);
    if (
      previousSource === 'unknown' ||
      source === 'unknown' ||
      previous.status === 'unknown' ||
      current.status === 'unknown'
    ) {
      uncomparableTestIds.push(after.testId);
    } else if (
      current.status === 'missing' &&
      (previous.status === 'observed' || previous.status === 'off')
    ) {
      findings.push({
        baseTestId: before.testId,
        testId: after.testId,
        sourceRelation: model.sourceRelation,
        previousResultRelation: previous.relation,
        resultRelation: current.relation,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return { evidenceLevel: 'model_inferred', findings, uncomparableTestIds };
}
