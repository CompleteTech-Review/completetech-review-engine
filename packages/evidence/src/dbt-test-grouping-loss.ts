/** Compare caller-confirmed normalized dbt test grouping without running dbt or SQL. */
export const DBT_TEST_GROUPING_LOSS_VERSION = '1.0.0';

const ITEM_LIMIT = 5000;
const TEXT_LIMIT = 512;

export type DbtTestGrouping =
  | { readonly state: 'columns'; readonly groupByColumns: readonly string[] }
  | { readonly state: 'omitted' }
  | { readonly state: 'unsupported' };

export interface DbtTestGroupingRecord {
  /** Stable caller-assigned logical identity, independent of generated dbt unique_id. */
  readonly testId: string;
  /** Stable dbt model identity. */
  readonly modelId: string;
  readonly kind: string;
  /** Null means the caller established this is a model-level test. */
  readonly testedColumn: string | null;
  readonly grouping: DbtTestGrouping;
  /** True only when the caller has confirmed the grouping interpretation. */
  readonly groupingSemanticsConfirmed: boolean;
  readonly location: { readonly file: string; readonly line: number };
}

export interface DbtTestGroupingInventory {
  readonly complete: boolean;
  readonly tests: readonly DbtTestGroupingRecord[];
}

export interface DbtTestGroupingLoss {
  readonly modelId: string;
  readonly testId: string;
  readonly kind: string;
  readonly testedColumn: string | null;
  readonly lostDimensions: readonly string[];
  readonly testLocation: { readonly file: string; readonly line: number };
  readonly evidenceLevel: 'model_inferred';
}

export type DbtTestGroupingUncomparable =
  | { readonly reason: 'incomplete-base-inventory' }
  | { readonly reason: 'incomplete-head-inventory' }
  | { readonly modelId: string; readonly testId: string; readonly reason: 'unsupported-arguments' }
  | {
      readonly modelId: string;
      readonly testId: string;
      readonly reason: 'unconfirmed-grouping-semantics';
    };

const invalid = () => new Error('invalid dbt test grouping inventory');
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= TEXT_LIMIT;
const id = (value: unknown): value is string =>
  text(value) &&
  /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(value) &&
  value.split('/').every((part) => part && part !== '.' && part !== '..');
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function indexInventory(value: unknown): Map<string, DbtTestGroupingRecord> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const inventory = value as DbtTestGroupingInventory;
  if (
    typeof inventory.complete !== 'boolean' ||
    !Array.isArray(inventory.tests) ||
    inventory.tests.length > ITEM_LIMIT
  )
    throw invalid();
  const indexed = new Map<string, DbtTestGroupingRecord>();
  for (const test of inventory.tests) {
    if (
      !test ||
      typeof test !== 'object' ||
      Array.isArray(test) ||
      !id(test.testId) ||
      !id(test.modelId) ||
      !text(test.kind) ||
      (test.testedColumn !== null && !text(test.testedColumn)) ||
      typeof test.groupingSemanticsConfirmed !== 'boolean' ||
      !test.location ||
      typeof test.location !== 'object' ||
      !text(test.location.file) ||
      !Number.isSafeInteger(test.location.line) ||
      test.location.line < 1 ||
      indexed.has(test.testId)
    )
      throw invalid();
    const grouping = test.grouping;
    if (!grouping || typeof grouping !== 'object' || Array.isArray(grouping)) throw invalid();
    if (grouping.state === 'columns') {
      if (
        !Array.isArray(grouping.groupByColumns) ||
        grouping.groupByColumns.length > 1000 ||
        grouping.groupByColumns.some((column: unknown) => !text(column)) ||
        new Set(grouping.groupByColumns).size !== grouping.groupByColumns.length
      )
        throw invalid();
    } else if (grouping.state !== 'omitted' && grouping.state !== 'unsupported') throw invalid();
    indexed.set(test.testId, test);
  }
  return indexed;
}

export function compareDbtTestGroupingLoss(input: {
  readonly base: DbtTestGroupingInventory;
  readonly head: DbtTestGroupingInventory;
}): {
  readonly validatorVersion: typeof DBT_TEST_GROUPING_LOSS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly losses: readonly DbtTestGroupingLoss[];
  readonly uncomparable: readonly DbtTestGroupingUncomparable[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const base = indexInventory(input.base);
  const head = indexInventory(input.head);
  const uncomparable: DbtTestGroupingUncomparable[] = [];
  if (!input.base.complete) uncomparable.push({ reason: 'incomplete-base-inventory' });
  if (!input.head.complete) uncomparable.push({ reason: 'incomplete-head-inventory' });
  if (!input.base.complete || !input.head.complete)
    return {
      validatorVersion: DBT_TEST_GROUPING_LOSS_VERSION,
      evidenceLevel: 'model_inferred',
      losses: [],
      uncomparable,
    };

  const losses: DbtTestGroupingLoss[] = [];
  for (const before of [...base.values()].sort((a, b) => compare(a.testId, b.testId))) {
    const after = head.get(before.testId);
    // A complete inventory confirms removal; only retained tests qualify.
    if (
      !after ||
      before.modelId !== after.modelId ||
      before.kind !== after.kind ||
      before.testedColumn !== after.testedColumn
    )
      continue;
    if (!before.groupingSemanticsConfirmed || !after.groupingSemanticsConfirmed) {
      uncomparable.push({
        modelId: before.modelId,
        testId: before.testId,
        reason: 'unconfirmed-grouping-semantics',
      });
      continue;
    }
    if (before.grouping.state === 'unsupported' || after.grouping.state === 'unsupported') {
      uncomparable.push({
        modelId: before.modelId,
        testId: before.testId,
        reason: 'unsupported-arguments',
      });
      continue;
    }
    const oldColumns = before.grouping.state === 'columns' ? before.grouping.groupByColumns : [];
    const newColumns =
      after.grouping.state === 'columns'
        ? new Set(after.grouping.groupByColumns)
        : new Set<string>();
    const lostDimensions = [...oldColumns]
      .filter((column) => !newColumns.has(column))
      .sort(compare);
    if (lostDimensions.length)
      losses.push({
        modelId: before.modelId,
        testId: before.testId,
        kind: before.kind,
        testedColumn: before.testedColumn,
        lostDimensions,
        testLocation: { ...after.location },
        evidenceLevel: 'model_inferred',
      });
  }
  return {
    validatorVersion: DBT_TEST_GROUPING_LOSS_VERSION,
    evidenceLevel: 'model_inferred',
    losses,
    uncomparable,
  };
}
