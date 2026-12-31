/** Checks explicit normalized combination-test metadata against retained incremental keys. */
export const DBT_INCREMENTAL_KEY_TEST_FIT_VERSION = '1.0.0';

const MODEL_LIMIT = 5000;
const TEST_LIMIT = 5000;
const COLUMN_LIMIT = 100;
const TOTAL_COLUMNS_LIMIT = 20000;
const ID_LIMIT = 512;
const COLUMN_LIMIT_LENGTH = 128;
const MODEL_ID_RE = /^model\.[A-Za-z0-9_][A-Za-z0-9_-]*\.[A-Za-z0-9_][A-Za-z0-9_-]*$/;
const COLUMN_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface DbtIncrementalKeyTestModel {
  readonly unique_id: string;
  readonly materialized: string | null;
  /** null is explicitly absent; undefined is unresolved. */
  readonly unique_key?: string | readonly string[] | null;
  readonly unique_key_resolved?: boolean;
}

export interface DbtIncrementalKeyTestManifest {
  readonly models: readonly DbtIncrementalKeyTestModel[];
}

export interface DbtUniqueCombinationTest {
  readonly test_id: string;
  readonly model_id: string;
  /** Explicit normalized semantics. Individual-column uniqueness is `unique`. */
  readonly kind: 'unique_combination' | 'unique' | 'other';
  /** Null means the normalized test has no filter. */
  readonly filter: null | 'filtered';
  readonly enabled: boolean;
  /** False when column expressions or attachment semantics were not resolved. */
  readonly resolved: boolean;
  readonly columns: readonly string[] | null;
}

export interface DbtUniqueCombinationTestInventory {
  readonly complete: boolean;
  readonly tests: readonly DbtUniqueCombinationTest[];
}

export interface DbtIncrementalKeyTestFitFinding {
  readonly model_id: string;
  readonly base_columns: readonly string[];
  readonly head_columns: readonly string[];
  readonly base_test_ids: readonly string[];
  readonly head_test_ids: readonly string[];
  readonly code: 'key-test-coverage-lost';
  readonly evidenceLevel: 'model_inferred';
}

export type DbtIncrementalKeyTestFitDiagnostic =
  | { readonly code: 'unavailable-key'; readonly model_id: string; readonly side: 'base' | 'head' }
  | {
      readonly code: 'unsupported-key-expression';
      readonly model_id: string;
      readonly side: 'base' | 'head';
    }
  | {
      readonly code: 'unresolved-test';
      readonly model_id: string;
      readonly test_id: string;
      readonly side: 'base' | 'head';
    }
  | { readonly code: 'incomplete-test-inventory'; readonly side: 'base' | 'head' };

type Key =
  | { readonly state: 'columns'; readonly columns: readonly string[] }
  | { readonly state: 'absent' }
  | { readonly state: 'unavailable' | 'expression' };
const invalid = () => new Error('invalid dbt incremental key test-fit input');
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const idOk = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length > 0 &&
  v.length <= ID_LIMIT &&
  /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(v) &&
  v.split('/').every((p) => p && p !== '.' && p !== '..');
const modelIdOk = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= ID_LIMIT && MODEL_ID_RE.test(v);

function normalizeKey(value: unknown, resolved: unknown, count: { n: number }): Key {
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
    if (++count.n > TOTAL_COLUMNS_LIMIT) throw invalid();
    if (column.length > COLUMN_LIMIT_LENGTH || !COLUMN_RE.test(column)) expression = true;
    else columns.add(column);
  }
  return expression
    ? { state: 'expression' }
    : { state: 'columns', columns: [...columns].sort(cmp) };
}

function indexModels(
  value: unknown,
  count: { n: number },
): Map<string, Key | { readonly state: 'non-incremental' }> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !Array.isArray((value as DbtIncrementalKeyTestManifest).models)
  )
    throw invalid();
  const records = (value as DbtIncrementalKeyTestManifest).models;
  if (records.length > MODEL_LIMIT) throw invalid();
  const result = new Map<string, Key | { readonly state: 'non-incremental' }>();
  for (const record of records) {
    if (
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      !modelIdOk(record.unique_id)
    )
      throw invalid();
    if (result.has(record.unique_id)) throw invalid();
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

function indexTests(value: unknown, count: { n: number }): Map<string, DbtUniqueCombinationTest[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const inventory = value as DbtUniqueCombinationTestInventory;
  if (
    typeof inventory.complete !== 'boolean' ||
    !Array.isArray(inventory.tests) ||
    inventory.tests.length > TEST_LIMIT
  )
    throw invalid();
  const seen = new Set<string>();
  const result = new Map<string, DbtUniqueCombinationTest[]>();
  for (const test of inventory.tests) {
    if (
      !test ||
      typeof test !== 'object' ||
      Array.isArray(test) ||
      !idOk(test.test_id) ||
      !modelIdOk(test.model_id) ||
      seen.has(test.test_id) ||
      !['unique_combination', 'unique', 'other'].includes(test.kind) ||
      (test.filter !== null && test.filter !== 'filtered') ||
      typeof test.enabled !== 'boolean' ||
      typeof test.resolved !== 'boolean' ||
      (test.columns !== null && !Array.isArray(test.columns))
    )
      throw invalid();
    seen.add(test.test_id);
    if (test.columns !== null) {
      if (test.columns.length === 0 || test.columns.length > COLUMN_LIMIT) throw invalid();
      for (const name of test.columns) {
        if (
          typeof name !== 'string' ||
          name.length === 0 ||
          name.length > COLUMN_LIMIT_LENGTH ||
          !COLUMN_RE.test(name)
        )
          throw invalid();
        if (++count.n > TOTAL_COLUMNS_LIMIT) throw invalid();
      }
    }
    const bucket = result.get(test.model_id) ?? [];
    bucket.push(test);
    result.set(test.model_id, bucket);
  }
  return result;
}

function matches(
  tests: readonly DbtUniqueCombinationTest[] | undefined,
  columns: readonly string[],
): string[] {
  const target = [...new Set(columns)].sort(cmp);
  return (tests ?? [])
    .filter(
      (test) =>
        test.enabled &&
        test.resolved &&
        test.kind === 'unique_combination' &&
        test.filter === null &&
        test.columns !== null &&
        sameSet(test.columns, target),
    )
    .map((test) => test.test_id)
    .sort(cmp);
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const left = [...new Set(a)].sort(cmp);
  const right = [...new Set(b)].sort(cmp);
  return left.length === right.length && left.every((column, i) => column === right[i]);
}

/** Compare caller-normalized metadata only; does not parse dbt or inspect warehouse data. */
export function compareDbtIncrementalKeyTestFit(input: {
  readonly base: DbtIncrementalKeyTestManifest;
  readonly head: DbtIncrementalKeyTestManifest;
  readonly baseTests: DbtUniqueCombinationTestInventory;
  readonly headTests: DbtUniqueCombinationTestInventory;
}): {
  readonly validatorVersion: typeof DBT_INCREMENTAL_KEY_TEST_FIT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtIncrementalKeyTestFitFinding[];
  readonly diagnostics: readonly DbtIncrementalKeyTestFitDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const count = { n: 0 };
  const base = indexModels(input.base, count);
  const head = indexModels(input.head, count);
  const baseTests = indexTests(input.baseTests, count);
  const headTests = indexTests(input.headTests, count);
  const findings: DbtIncrementalKeyTestFitFinding[] = [];
  const diagnostics: DbtIncrementalKeyTestFitDiagnostic[] = [];
  for (const side of ['base', 'head'] as const) {
    const inventory = side === 'base' ? input.baseTests : input.headTests;
    if (!inventory.complete) diagnostics.push({ code: 'incomplete-test-inventory', side });
  }
  for (const modelId of [...new Set([...base.keys(), ...head.keys()])].sort(cmp)) {
    const before = base.get(modelId);
    const after = head.get(modelId);
    if (
      !before ||
      !after ||
      before.state === 'non-incremental' ||
      after.state === 'non-incremental'
    )
      continue;
    for (const [side, key] of [
      ['base', before],
      ['head', after],
    ] as const) {
      if (key.state === 'unavailable')
        diagnostics.push({ code: 'unavailable-key', model_id: modelId, side });
      if (key.state === 'expression')
        diagnostics.push({ code: 'unsupported-key-expression', model_id: modelId, side });
    }
    if (
      before.state !== 'columns' ||
      after.state !== 'columns' ||
      sameSet(before.columns, after.columns)
    )
      continue;
    const oldFit = matches(baseTests.get(modelId), before.columns);
    const newFit = matches(headTests.get(modelId), after.columns);
    for (const side of ['base', 'head'] as const) {
      const tests = (side === 'base' ? baseTests : headTests).get(modelId) ?? [];
      for (const test of tests)
        if (test.enabled && !test.resolved && test.kind === 'unique_combination')
          diagnostics.push({
            code: 'unresolved-test',
            model_id: modelId,
            test_id: test.test_id,
            side,
          });
    }
    if (
      oldFit.length > 0 &&
      newFit.length === 0 &&
      input.baseTests.complete &&
      input.headTests.complete
    ) {
      findings.push({
        model_id: modelId,
        base_columns: [...before.columns],
        head_columns: [...after.columns],
        base_test_ids: oldFit,
        head_test_ids: [],
        code: 'key-test-coverage-lost',
        evidenceLevel: 'model_inferred',
      });
    }
  }
  diagnostics.sort(
    (a, b) =>
      cmp('model_id' in a ? a.model_id : '', 'model_id' in b ? b.model_id : '') ||
      cmp(a.side, b.side) ||
      cmp(a.code, b.code) ||
      cmp('test_id' in a ? a.test_id : '', 'test_id' in b ? b.test_id : ''),
  );
  return {
    validatorVersion: DBT_INCREMENTAL_KEY_TEST_FIT_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}
