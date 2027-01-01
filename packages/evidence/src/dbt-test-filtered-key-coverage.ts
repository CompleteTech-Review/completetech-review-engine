/** Compares explicit partition-scoped uniqueness tests for retained incremental model keys. */
export const DBT_TEST_FILTERED_KEY_COVERAGE_VERSION = '1.0.0';

const MODEL_LIMIT = 5000;
const TEST_LIMIT = 5000;
const PARTITION_LIMIT = 1000;
const TOTAL_PARTITIONS_LIMIT = 20000;
const COLUMN_LIMIT = 100;
const TOTAL_COLUMNS_LIMIT = 20000;
const TOTAL_MEMBERSHIPS_LIMIT = 20000;
const ID_LIMIT = 512;
const COLUMN_LIMIT_LENGTH = 128;
const MODEL_ID_RE = /^model\.[A-Za-z0-9_][A-Za-z0-9_-]*\.[A-Za-z0-9_][A-Za-z0-9_-]*$/;
const COLUMN_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface DbtFilteredKeyModel {
  readonly unique_id: string;
  readonly materialized: string | null;
  /** null is explicitly absent; undefined is unresolved. */
  readonly unique_key?: string | readonly string[] | null;
  readonly unique_key_resolved?: boolean;
}

export interface DbtFilteredKeyCoverageManifest {
  readonly models: readonly DbtFilteredKeyModel[];
}

export interface DbtDeclaredPartition {
  readonly modelId: string;
  /** Explicit finite partition identity supplied by the caller. */
  readonly partitionId: string;
}

export interface DbtDeclaredPartitionInventory {
  readonly complete: boolean;
  readonly partitions: readonly DbtDeclaredPartition[];
}

export interface DbtFilteredKeyTest {
  /** Manifest identity, which may change after a rename or file move. */
  readonly testId: string;
  /** Caller-resolved stable logical identity across the two manifests. */
  readonly logicalTestId: string;
  readonly modelId: string;
  /** Explicit normalized semantics. Only unique_combination applies to composite keys. */
  readonly kind: 'unique_combination' | 'unique' | 'other';
  /** Null when columns could not be resolved; only allowed when resolved === false. */
  readonly columns: readonly string[] | null;
  readonly enabled: boolean;
  /** False when columns, attachment, or partition membership were not resolved. */
  readonly resolved: boolean;
  /**
   * Explicit finite partition identities covered by this test, or null when unresolved
   * (only allowed when resolved === false).
   */
  readonly coveredPartitionIds: readonly string[] | null;
  /** Caller-supplied semantic equivalence key for replacement tests. */
  readonly equivalenceKey?: string;
}

export interface DbtFilteredKeyTestInventory {
  readonly complete: boolean;
  readonly tests: readonly DbtFilteredKeyTest[];
}

export interface DbtFilteredKeyCoverageFinding {
  readonly modelId: string;
  readonly baseColumns: readonly string[];
  readonly headColumns: readonly string[];
  readonly partitionId: string;
  readonly baseLogicalTestIds: readonly string[];
  readonly baseTestIds: readonly string[];
  readonly disabledInHeadLogicalTestIds: readonly string[];
  readonly code: 'partition-key-coverage-lost';
  readonly evidenceLevel: 'model_inferred';
}

export type DbtFilteredKeyCoverageDiagnostic =
  | { readonly code: 'unavailable-key'; readonly modelId: string; readonly side: 'base' | 'head' }
  | {
      readonly code: 'unsupported-key-expression';
      readonly modelId: string;
      readonly side: 'base' | 'head';
    }
  | {
      readonly code: 'unresolved-test';
      readonly modelId: string;
      readonly testId: string;
      readonly logicalTestId: string;
      readonly side: 'base' | 'head';
    }
  | {
      readonly code: 'undeclared-partition';
      readonly modelId: string;
      readonly testId: string;
      readonly logicalTestId: string;
      readonly partitionId: string;
      readonly side: 'base' | 'head';
    }
  | { readonly code: 'incomplete-test-inventory'; readonly side: 'base' | 'head' }
  | { readonly code: 'incomplete-partition-inventory'; readonly side: 'base' | 'head' };

export interface DbtFilteredKeyCoverageResult {
  readonly validatorVersion: typeof DBT_TEST_FILTERED_KEY_COVERAGE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtFilteredKeyCoverageFinding[];
  readonly diagnostics: readonly DbtFilteredKeyCoverageDiagnostic[];
  readonly conclusive: boolean;
}

type Key =
  | { readonly state: 'columns'; readonly columns: readonly string[] }
  | { readonly state: 'absent' }
  | { readonly state: 'unavailable' | 'expression' };

const invalid = () => new Error('invalid dbt filtered key coverage input');
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const idOk = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length > 0 &&
  v.length <= ID_LIMIT &&
  /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(v) &&
  v.split('/').every((p) => p && p !== '.' && p !== '..');
const modelIdOk = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= ID_LIMIT && MODEL_ID_RE.test(v);

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const left = [...new Set(a)].sort(cmp);
  const right = [...new Set(b)].sort(cmp);
  return left.length === right.length && left.every((column, i) => column === right[i]);
}

function normalizeKey(value: unknown, resolved: unknown, count: { columns: number }): Key {
  if (resolved !== undefined && typeof resolved !== 'boolean') throw invalid();
  if (resolved === false || value === undefined) return { state: 'unavailable' };
  if (value === null) return { state: 'absent' };
  const entries = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(entries) || entries.length === 0 || entries.length > COLUMN_LIMIT)
    throw invalid();
  const columns = new Set<string>();
  let expression = false;
  for (const column of entries) {
    if (typeof column !== 'string' || column.trim().length === 0) throw invalid();
    if (++count.columns > TOTAL_COLUMNS_LIMIT) throw invalid();
    if (column.length > COLUMN_LIMIT_LENGTH || !COLUMN_RE.test(column)) expression = true;
    else columns.add(column);
  }
  return expression
    ? { state: 'expression' }
    : { state: 'columns', columns: [...columns].sort(cmp) };
}

function indexModels(
  value: unknown,
  count: { columns: number },
): Map<string, Key | { readonly state: 'non-incremental' }> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !Array.isArray((value as DbtFilteredKeyCoverageManifest).models)
  )
    throw invalid();
  const records = (value as DbtFilteredKeyCoverageManifest).models;
  if (records.length > MODEL_LIMIT) throw invalid();
  const result = new Map<string, Key | { readonly state: 'non-incremental' }>();
  for (const record of records) {
    if (
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      !modelIdOk(record.unique_id) ||
      (record.materialized !== null && typeof record.materialized !== 'string') ||
      result.has(record.unique_id)
    )
      throw invalid();
    if (record.materialized !== 'incremental')
      result.set(record.unique_id, { state: 'non-incremental' });
    else
      result.set(
        record.unique_id,
        normalizeKey(record.unique_key, record.unique_key_resolved, count),
      );
  }
  return result;
}

function indexPartitions(
  value: unknown,
  count: { partitions: number },
): { readonly complete: boolean; readonly byModel: Map<string, Set<string>> } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const inventory = value as DbtDeclaredPartitionInventory;
  if (typeof inventory.complete !== 'boolean' || !Array.isArray(inventory.partitions))
    throw invalid();
  if (inventory.partitions.length > TOTAL_PARTITIONS_LIMIT) throw invalid();
  const byModel = new Map<string, Set<string>>();
  for (const entry of inventory.partitions) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      !modelIdOk(entry.modelId) ||
      !idOk(entry.partitionId)
    )
      throw invalid();
    if (++count.partitions > TOTAL_PARTITIONS_LIMIT) throw invalid();
    const bucket = byModel.get(entry.modelId) ?? new Set<string>();
    if (bucket.has(entry.partitionId) || bucket.size >= PARTITION_LIMIT) throw invalid();
    bucket.add(entry.partitionId);
    byModel.set(entry.modelId, bucket);
  }
  return { complete: inventory.complete, byModel };
}

function indexTests(
  value: unknown,
  count: { columns: number; memberships: number },
): {
  readonly complete: boolean;
  readonly byModel: Map<string, DbtFilteredKeyTest[]>;
  readonly byLogicalId: Map<string, DbtFilteredKeyTest>;
} {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const inventory = value as DbtFilteredKeyTestInventory;
  if (
    typeof inventory.complete !== 'boolean' ||
    !Array.isArray(inventory.tests) ||
    inventory.tests.length > TEST_LIMIT
  )
    throw invalid();
  const testIds = new Set<string>();
  const byLogicalId = new Map<string, DbtFilteredKeyTest>();
  const byModel = new Map<string, DbtFilteredKeyTest[]>();
  for (const test of inventory.tests) {
    if (
      !test ||
      typeof test !== 'object' ||
      Array.isArray(test) ||
      !idOk(test.testId) ||
      !idOk(test.logicalTestId) ||
      !modelIdOk(test.modelId) ||
      testIds.has(test.testId) ||
      byLogicalId.has(test.logicalTestId) ||
      !['unique_combination', 'unique', 'other'].includes(test.kind) ||
      typeof test.enabled !== 'boolean' ||
      typeof test.resolved !== 'boolean' ||
      (test.equivalenceKey !== undefined && !idOk(test.equivalenceKey))
    )
      throw invalid();
    if (test.columns === null) {
      if (test.resolved) throw invalid();
    } else {
      if (
        !Array.isArray(test.columns) ||
        test.columns.length === 0 ||
        test.columns.length > COLUMN_LIMIT
      )
        throw invalid();
      for (const name of test.columns) {
        if (
          typeof name !== 'string' ||
          name.length === 0 ||
          name.length > COLUMN_LIMIT_LENGTH ||
          !COLUMN_RE.test(name)
        )
          throw invalid();
        if (++count.columns > TOTAL_COLUMNS_LIMIT) throw invalid();
      }
    }
    if (test.coveredPartitionIds === null) {
      if (test.resolved) throw invalid();
    } else {
      if (
        !Array.isArray(test.coveredPartitionIds) ||
        test.coveredPartitionIds.length > PARTITION_LIMIT
      )
        throw invalid();
      const seenPartitions = new Set<string>();
      for (const partitionId of test.coveredPartitionIds) {
        if (!idOk(partitionId) || seenPartitions.has(partitionId)) throw invalid();
        seenPartitions.add(partitionId);
        if (++count.memberships > TOTAL_MEMBERSHIPS_LIMIT) throw invalid();
      }
    }
    testIds.add(test.testId);
    byLogicalId.set(test.logicalTestId, test);
    const bucket = byModel.get(test.modelId) ?? [];
    bucket.push(test);
    byModel.set(test.modelId, bucket);
  }
  return { complete: inventory.complete, byModel, byLogicalId };
}

function applicableTests(
  tests: readonly DbtFilteredKeyTest[] | undefined,
  columns: readonly string[],
  partitionId: string,
): DbtFilteredKeyTest[] {
  return (tests ?? []).filter(
    (test) =>
      test.enabled &&
      test.resolved &&
      test.kind === 'unique_combination' &&
      test.columns !== null &&
      sameSet(test.columns, columns) &&
      test.coveredPartitionIds !== null &&
      test.coveredPartitionIds.includes(partitionId),
  );
}

/**
 * Compare explicit, caller-resolved partition-scoped combination tests for retained
 * incremental model keys. Does not parse SQL predicates, run dbt, or inspect data.
 */
export function compareDbtFilteredKeyCoverage(input: {
  readonly base: DbtFilteredKeyCoverageManifest;
  readonly head: DbtFilteredKeyCoverageManifest;
  readonly basePartitions: DbtDeclaredPartitionInventory;
  readonly headPartitions: DbtDeclaredPartitionInventory;
  readonly baseTests: DbtFilteredKeyTestInventory;
  readonly headTests: DbtFilteredKeyTestInventory;
}): DbtFilteredKeyCoverageResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const count = { columns: 0, partitions: 0, memberships: 0 };
  const baseModels = indexModels(input.base, count);
  const headModels = indexModels(input.head, count);
  const basePartitions = indexPartitions(input.basePartitions, count);
  const headPartitions = indexPartitions(input.headPartitions, count);
  const baseTests = indexTests(input.baseTests, count);
  const headTests = indexTests(input.headTests, count);

  const findings: DbtFilteredKeyCoverageFinding[] = [];
  const diagnostics: DbtFilteredKeyCoverageDiagnostic[] = [];
  const allInventoriesComplete =
    basePartitions.complete && headPartitions.complete && baseTests.complete && headTests.complete;

  for (const side of ['base', 'head'] as const) {
    const partitions = side === 'base' ? basePartitions : headPartitions;
    const tests = side === 'base' ? baseTests : headTests;
    if (!partitions.complete) diagnostics.push({ code: 'incomplete-partition-inventory', side });
    if (!tests.complete) diagnostics.push({ code: 'incomplete-test-inventory', side });
  }

  for (const modelId of [...new Set([...baseModels.keys(), ...headModels.keys()])].sort(cmp)) {
    const beforeKey = baseModels.get(modelId);
    const afterKey = headModels.get(modelId);
    if (
      !beforeKey ||
      !afterKey ||
      beforeKey.state === 'non-incremental' ||
      afterKey.state === 'non-incremental'
    )
      continue;

    for (const [side, key] of [
      ['base', beforeKey],
      ['head', afterKey],
    ] as const) {
      if (key.state === 'unavailable') diagnostics.push({ code: 'unavailable-key', modelId, side });
      if (key.state === 'expression')
        diagnostics.push({ code: 'unsupported-key-expression', modelId, side });
    }

    let headHasUnresolved = false;
    for (const side of ['base', 'head'] as const) {
      const sideTests = (side === 'base' ? baseTests : headTests).byModel.get(modelId) ?? [];
      const sidePartitions = (side === 'base' ? basePartitions : headPartitions).byModel.get(
        modelId,
      );
      const sidePartitionsComplete =
        side === 'base' ? basePartitions.complete : headPartitions.complete;
      for (const test of sideTests) {
        if (test.enabled && !test.resolved && test.kind === 'unique_combination') {
          diagnostics.push({
            code: 'unresolved-test',
            modelId,
            testId: test.testId,
            logicalTestId: test.logicalTestId,
            side,
          });
          if (side === 'head') headHasUnresolved = true;
        }
        if (sidePartitionsComplete && test.coveredPartitionIds !== null) {
          for (const partitionId of test.coveredPartitionIds) {
            if (!sidePartitions?.has(partitionId)) {
              diagnostics.push({
                code: 'undeclared-partition',
                modelId,
                testId: test.testId,
                logicalTestId: test.logicalTestId,
                partitionId,
                side,
              });
            }
          }
        }
      }
    }

    if (beforeKey.state !== 'columns' || afterKey.state !== 'columns') continue;

    const beforePartitionSet = basePartitions.byModel.get(modelId);
    const afterPartitionSet = headPartitions.byModel.get(modelId);
    if (!beforePartitionSet || !afterPartitionSet) continue;

    const sharedPartitions = [...beforePartitionSet]
      .filter((partitionId) => afterPartitionSet.has(partitionId))
      .sort(cmp);

    for (const partitionId of sharedPartitions) {
      const beforeFit = applicableTests(
        baseTests.byModel.get(modelId),
        beforeKey.columns,
        partitionId,
      );
      const afterFit = applicableTests(
        headTests.byModel.get(modelId),
        afterKey.columns,
        partitionId,
      );
      if (
        beforeFit.length > 0 &&
        afterFit.length === 0 &&
        allInventoriesComplete &&
        !headHasUnresolved
      ) {
        const disabledInHeadLogicalTestIds = beforeFit
          .filter((beforeTest) => {
            const afterTest = headTests.byLogicalId.get(beforeTest.logicalTestId);
            return afterTest !== undefined && afterTest.modelId === modelId && !afterTest.enabled;
          })
          .map((test) => test.logicalTestId)
          .sort(cmp);
        findings.push({
          modelId,
          baseColumns: [...beforeKey.columns],
          headColumns: [...afterKey.columns],
          partitionId,
          baseLogicalTestIds: beforeFit.map((test) => test.logicalTestId).sort(cmp),
          baseTestIds: beforeFit.map((test) => test.testId).sort(cmp),
          disabledInHeadLogicalTestIds,
          code: 'partition-key-coverage-lost',
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  findings.sort((a, b) => cmp(a.modelId, b.modelId) || cmp(a.partitionId, b.partitionId));
  diagnostics.sort(
    (a, b) =>
      cmp('modelId' in a ? a.modelId : '', 'modelId' in b ? b.modelId : '') ||
      cmp(a.side, b.side) ||
      cmp(a.code, b.code) ||
      cmp(
        'logicalTestId' in a ? a.logicalTestId : '',
        'logicalTestId' in b ? b.logicalTestId : '',
      ) ||
      cmp('testId' in a ? a.testId : '', 'testId' in b ? b.testId : '') ||
      cmp('partitionId' in a ? a.partitionId : '', 'partitionId' in b ? b.partitionId : ''),
  );

  const conclusive =
    allInventoriesComplete &&
    diagnostics.every(
      (diagnostic) =>
        diagnostic.code !== 'unresolved-test' &&
        diagnostic.code !== 'unavailable-key' &&
        diagnostic.code !== 'unsupported-key-expression',
    );

  return {
    validatorVersion: DBT_TEST_FILTERED_KEY_COVERAGE_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
    conclusive,
  };
}
