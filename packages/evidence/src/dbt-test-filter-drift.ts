/** Compares caller-decoded dbt test filter metadata without evaluating SQL. */
export const DBT_TEST_FILTER_DRIFT_VERSION = '1.0.0';

const ITEM_LIMIT = 5000;
const ID_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./-]{0,511}$/;
const NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,511}$/;

export interface DbtTestFilterNode {
  readonly unique_id: string;
  readonly resource_type: string;
  readonly depends_on?: { readonly nodes?: readonly string[] };
  readonly model_id?: string;
  readonly column_name?: string;
  readonly enabled?: boolean;
  readonly config?: { readonly where?: string };
}

export interface DbtTestFilterInventory {
  readonly complete: boolean;
  readonly nodes: readonly DbtTestFilterNode[];
}

export type DbtTestFilterDriftStatus =
  | 'unchanged-unfiltered'
  | 'unchanged-filter'
  | 'filter-introduced'
  | 'filter-removed'
  | 'filter-changed-opaque'
  | 'retargeted'
  | 'unknown-incomplete-inventory'
  | 'unknown-incomplete-dependencies'
  | 'unknown-missing-configuration';

export interface DbtTestFilterDriftComparison {
  readonly test_id: string;
  readonly model_id: string;
  readonly column_name: string;
  readonly status: DbtTestFilterDriftStatus;
  readonly evidenceLevel: 'model_inferred';
}

/** Compare matched enabled data tests by dbt unique_id; where strings remain opaque. */
export function compareDbtTestFilterDrift(input: {
  readonly before: DbtTestFilterInventory;
  readonly after: DbtTestFilterInventory;
}): {
  readonly validatorVersion: typeof DBT_TEST_FILTER_DRIFT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly comparisons: readonly DbtTestFilterDriftComparison[];
} {
  const invalid = () => new Error('invalid dbt test filter drift input');
  const validId = (value: unknown): value is string =>
    typeof value === 'string' &&
    ID_PATTERN.test(value) &&
    !value.split('/').some((part) => !part || part === '.' || part === '..');
  const validate = (inventory: DbtTestFilterInventory) => {
    if (
      !record(inventory) ||
      typeof inventory.complete !== 'boolean' ||
      !dense(inventory.nodes) ||
      inventory.nodes.length > ITEM_LIMIT
    )
      throw invalid();
    const nodes = new Map<string, DbtTestFilterNode>();
    for (const node of inventory.nodes) {
      if (
        !record(node) ||
        !validId(node.unique_id) ||
        typeof node.resource_type !== 'string' ||
        !node.resource_type ||
        nodes.has(node.unique_id)
      )
        throw invalid();
      if (node.depends_on !== undefined) {
        if (!record(node.depends_on)) throw invalid();
        if (
          node.depends_on.nodes !== undefined &&
          (!dense(node.depends_on.nodes) ||
            node.depends_on.nodes.some((id) => !validId(id)) ||
            new Set(node.depends_on.nodes).size !== node.depends_on.nodes.length)
        )
          throw invalid();
      }
      if (node.resource_type === 'test') {
        if (node.enabled !== undefined && typeof node.enabled !== 'boolean') throw invalid();
        if (node.model_id !== undefined && !validId(node.model_id)) throw invalid();
        if (
          node.column_name !== undefined &&
          (typeof node.column_name !== 'string' || !NAME_PATTERN.test(node.column_name))
        )
          throw invalid();
        if (node.config !== undefined) {
          if (
            !record(node.config) ||
            (node.config.where !== undefined &&
              (typeof node.config.where !== 'string' || node.config.where.length > 4096))
          )
            throw invalid();
        }
      }
      nodes.set(node.unique_id, node);
    }
    return nodes;
  };
  if (!record(input)) throw invalid();
  const before = validate(input.before);
  const after = validate(input.after);
  const comparisons: DbtTestFilterDriftComparison[] = [];
  for (const [testId, left] of before) {
    const right = after.get(testId);
    if (left.resource_type !== 'test') continue;
    if (!right) {
      if (
        (!input.before.complete || !input.after.complete) &&
        left.enabled !== false &&
        left.model_id &&
        left.column_name
      ) {
        comparisons.push({
          test_id: testId,
          model_id: left.model_id,
          column_name: left.column_name,
          status: 'unknown-incomplete-inventory',
          evidenceLevel: 'model_inferred',
        });
      }
      continue;
    }
    if (right.resource_type !== 'test' || left.enabled === false || right.enabled === false)
      continue;

    const modelId = left.model_id;
    const columnName = left.column_name;
    if (!modelId || !columnName) continue;
    let status: DbtTestFilterDriftStatus;
    if (right.model_id !== modelId || right.column_name !== columnName) status = 'retargeted';
    else if (!input.before.complete || !input.after.complete)
      status = 'unknown-incomplete-inventory';
    else if (!referencesModel(left, modelId) || !referencesModel(right, modelId))
      status = 'unknown-incomplete-dependencies';
    else if (
      !before.has(modelId) ||
      !after.has(modelId) ||
      before.get(modelId)?.resource_type !== 'model' ||
      after.get(modelId)?.resource_type !== 'model'
    )
      status = 'unknown-incomplete-dependencies';
    else if (left.config === undefined || right.config === undefined)
      status = 'unknown-missing-configuration';
    else {
      const leftWhere = left.config.where;
      const rightWhere = right.config.where;
      if (leftWhere === undefined && rightWhere === undefined) status = 'unchanged-unfiltered';
      else if (leftWhere === undefined) status = 'filter-introduced';
      else if (rightWhere === undefined) status = 'filter-removed';
      else if (leftWhere === rightWhere) status = 'unchanged-filter';
      else status = 'filter-changed-opaque';
    }
    comparisons.push({
      test_id: testId,
      model_id: modelId,
      column_name: columnName,
      status,
      evidenceLevel: 'model_inferred',
    });
  }
  comparisons.sort((a, b) => compareText(a.test_id, b.test_id));
  return {
    validatorVersion: DBT_TEST_FILTER_DRIFT_VERSION,
    evidenceLevel: 'model_inferred',
    comparisons,
  };
}

function referencesModel(node: DbtTestFilterNode, modelId: string): boolean | undefined {
  const dependencies = node.depends_on?.nodes;
  return dependencies === undefined ? undefined : dependencies.includes(modelId);
}

function dense(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index++) if (!(index in value)) return false;
  return true;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
