/** Bounded offline comparison of caller-decoded dbt accepted_values tests. */
export const DBT_ACCEPTED_VALUES_EXPANSION_VERSION = '1.0.0';

export type DbtAcceptedValuesDiagnostic =
  | { readonly code: 'incomplete-input'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'newly-permitted-values';
      readonly modelId: string;
      readonly column: string;
      readonly addedCount: number;
      readonly evidenceLevel: 'model_inferred';
    };

export interface DbtAcceptedValuesResult {
  readonly validatorVersion: typeof DBT_ACCEPTED_VALUES_EXPANSION_VERSION;
  readonly status: 'complete' | 'incomplete';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly DbtAcceptedValuesDiagnostic[];
}

interface TestRecord {
  readonly modelId: string;
  readonly column: string;
  readonly values: readonly unknown[];
  readonly quote: boolean | null;
  readonly contract: string;
}
const LIMIT = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_TEXT = 512;

function plain(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function bounded(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();
  function visit(item: unknown, depth: number): boolean {
    if (++count > LIMIT || depth > MAX_DEPTH) return false;
    if (typeof item === 'string') return item.length <= MAX_TEXT;
    if (item === null || typeof item === 'boolean') return true;
    if (typeof item === 'number') return Number.isFinite(item);
    if ((!plain(item) && !Array.isArray(item)) || active.has(item)) return false;
    active.add(item);
    const keys = Reflect.ownKeys(item);
    if (
      keys.length > MAX_WIDTH + (Array.isArray(item) ? 1 : 0) ||
      (Array.isArray(item) && (item.length > MAX_WIDTH || keys.length !== item.length + 1))
    )
      return false;
    for (const key of keys) {
      if (Array.isArray(item) && key === 'length') continue;
      if (typeof key !== 'string' || key.length > MAX_TEXT) return false;
      const desc = Object.getOwnPropertyDescriptor(item, key);
      if (
        !desc ||
        !desc.enumerable ||
        !('value' in desc) ||
        (Array.isArray(item) && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= item.length)) ||
        !visit(desc.value, depth + 1)
      )
        return false;
    }
    active.delete(item);
    return true;
  }
  try {
    return visit(value, 0);
  } catch {
    return false;
  }
}

function canonical(value: unknown): string | null {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(['string', value]);
  if (typeof value === 'boolean') return JSON.stringify(['boolean', value]);
  if (typeof value === 'number' && Number.isFinite(value))
    return JSON.stringify(['number', Object.is(value, -0) ? 0 : value]);
  if (
    plain(value) &&
    Object.keys(value).length === 2 &&
    Object.hasOwn(value, 'type') &&
    ['string', 'number', 'boolean', 'null'].includes(String(value.type)) &&
    Object.hasOwn(value, 'value')
  ) {
    const type = value.type;
    const raw = value.value;
    if (
      (type === 'string' && typeof raw === 'string') ||
      (type === 'number' && typeof raw === 'number' && Number.isFinite(raw)) ||
      (type === 'boolean' && typeof raw === 'boolean') ||
      (type === 'null' && raw === null)
    ) {
      return JSON.stringify([type, raw]);
    }
  }
  return null;
}

function parse(input: unknown): TestRecord[] | null {
  if (
    !plain(input) ||
    Object.keys(input).length !== 1 ||
    !Array.isArray(input.tests) ||
    input.tests.length > MAX_WIDTH
  )
    return null;
  const records: TestRecord[] = [];
  for (const test of input.tests) {
    if (
      !plain(test) ||
      !['testId', 'testName', 'modelId', 'column', 'values', 'resolved'].every((k) =>
        Object.hasOwn(test, k),
      ) ||
      Object.keys(test).some(
        (k) =>
          !['testId', 'testName', 'modelId', 'column', 'values', 'quote', 'resolved'].includes(k),
      )
    )
      return null;
    if (
      test.resolved !== true ||
      test.testName !== 'accepted_values' ||
      typeof test.testId !== 'string' ||
      typeof test.modelId !== 'string' ||
      !test.modelId ||
      typeof test.column !== 'string' ||
      !test.column ||
      !Array.isArray(test.values) ||
      test.values.length === 0 ||
      (test.quote !== undefined && typeof test.quote !== 'boolean')
    )
      return null;
    const vals = test.values.map(canonical);
    if (vals.some((v) => v === null)) return null;
    const quote = test.quote === undefined ? null : test.quote;
    // testId is deliberately excluded: dbt generates IDs from revision-dependent arguments.
    const contract = JSON.stringify([test.modelId, test.column, quote]);
    records.push({
      modelId: test.modelId,
      column: test.column,
      values: vals as string[],
      quote,
      contract,
    });
  }
  return records;
}

function incomplete(): DbtAcceptedValuesResult {
  return {
    validatorVersion: DBT_ACCEPTED_VALUES_EXPANSION_VERSION,
    status: 'incomplete',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'incomplete-input', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares retained resolved model/column/test contracts; values are treated as a set. */
export function compareDbtAcceptedValuesExpansions(
  before: unknown,
  after: unknown,
): DbtAcceptedValuesResult {
  if (!bounded(before) || !bounded(after)) return incomplete();
  const oldTests = parse(before);
  const newTests = parse(after);
  if (!oldTests || !newTests) return incomplete();
  const group = (rows: TestRecord[]) => {
    const map = new Map<string, TestRecord[]>();
    for (const row of rows) map.set(row.contract, [...(map.get(row.contract) ?? []), row]);
    return map;
  };
  const oldGroups = group(oldTests);
  const newGroups = group(newTests);
  // Multiple accepted_values tests on the same independently resolved column make effective coverage uncertain.
  for (const rows of [oldTests, newTests]) {
    const counts = new Map<string, number>();
    for (const row of rows)
      counts.set(
        JSON.stringify([row.modelId, row.column]),
        (counts.get(JSON.stringify([row.modelId, row.column])) ?? 0) + 1,
      );
    if ([...counts.values()].some((count) => count > 1)) return incomplete();
  }
  const diagnostics: DbtAcceptedValuesDiagnostic[] = [];
  for (const [key, oldRows] of oldGroups) {
    const next = newGroups.get(key);
    if (!next) continue;
    const oldValues = new Set(oldRows[0]!.values as string[]);
    const additions = new Set(
      (next[0]!.values as string[]).filter((value) => !oldValues.has(value)),
    );
    if (additions.size)
      diagnostics.push({
        code: 'newly-permitted-values',
        modelId: oldRows[0]!.modelId,
        column: oldRows[0]!.column,
        addedCount: additions.size,
        evidenceLevel: 'model_inferred',
      });
  }
  diagnostics.sort(
    (a, b) =>
      a.code.localeCompare(b.code) ||
      ('modelId' in a ? a.modelId : '').localeCompare('modelId' in b ? b.modelId : '') ||
      ('column' in a ? a.column : '').localeCompare('column' in b ? b.column : ''),
  );
  return {
    validatorVersion: DBT_ACCEPTED_VALUES_EXPANSION_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
