/** Detects loss of explicit contracts in caller-decoded dbt inventories. */
export const DBT_CONTRACT_ENFORCEMENT_VERSION = '1.0.0';
const RECORD_LIMIT = 5000;
const COLUMN_LIMIT = 1000;
const TOTAL_COLUMN_LIMIT = 20000;

export interface DbtContractColumn {
  readonly name: string;
  readonly data_type?: string;
}

export interface DbtContractModel {
  readonly unique_id: string;
  readonly resource_type: string;
  readonly enabled: boolean;
  /** Caller-resolved effective setting; absent means inherited configuration is unavailable. */
  readonly contract?: { readonly enforced?: boolean };
  readonly columns?: readonly DbtContractColumn[];
}

export interface DbtContractInventory {
  readonly project_id: string;
  readonly target_id: string;
  readonly complete: boolean;
  readonly nodes: readonly DbtContractModel[];
}

export type DbtContractRegression =
  | {
      readonly model_id: string;
      readonly kind: 'enforcement-lost';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly model_id: string;
      readonly kind: 'column-type-coverage-lost';
      readonly column_name: string;
      readonly evidenceLevel: 'model_inferred';
    };

/** Compares resolved manifest facts only; does not execute dbt or inspect SQL or warehouse data. */
export function compareDbtContractEnforcement(input: {
  readonly base: DbtContractInventory;
  readonly head: DbtContractInventory;
}): {
  readonly validatorVersion: typeof DBT_CONTRACT_ENFORCEMENT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly regressions: readonly DbtContractRegression[];
  readonly disabledModelIds: readonly string[];
  readonly unavailableModelIds: readonly string[];
  readonly incompleteModelIds: readonly string[];
  readonly diagnostics: readonly { readonly code: 'incomplete-inventory' }[];
} {
  const invalid = () => new Error('invalid dbt contract-enforcement input');
  const idOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  const validInventory = (value: DbtContractInventory) =>
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    idOk(value.project_id) &&
    idOk(value.target_id) &&
    typeof value.complete === 'boolean' &&
    Array.isArray(value.nodes) &&
    value.nodes.length <= RECORD_LIMIT;
  if (
    !input ||
    typeof input !== 'object' ||
    !validInventory(input.base) ||
    !validInventory(input.head)
  )
    throw invalid();
  if (
    input.base.project_id !== input.head.project_id ||
    input.base.target_id !== input.head.target_id
  )
    throw new Error('dbt inventories must share project and target context');

  let totalColumns = 0;
  const index = (inventory: DbtContractInventory) => {
    const models = new Map<
      string,
      { node: DbtContractModel; columns?: Map<string, string | undefined> }
    >();
    for (const node of inventory.nodes) {
      if (
        !node ||
        typeof node !== 'object' ||
        Array.isArray(node) ||
        !idOk(node.unique_id) ||
        typeof node.resource_type !== 'string' ||
        !node.resource_type ||
        typeof node.enabled !== 'boolean' ||
        models.has(node.unique_id)
      )
        throw invalid();
      if (
        node.contract !== undefined &&
        (!node.contract ||
          typeof node.contract !== 'object' ||
          Array.isArray(node.contract) ||
          (node.contract.enforced !== undefined && typeof node.contract.enforced !== 'boolean'))
      )
        throw invalid();
      let columns: Map<string, string | undefined> | undefined;
      if (node.columns !== undefined) {
        if (!Array.isArray(node.columns) || node.columns.length > COLUMN_LIMIT) throw invalid();
        totalColumns += node.columns.length;
        if (totalColumns > TOTAL_COLUMN_LIMIT) throw invalid();
        columns = new Map();
        for (const column of node.columns) {
          if (
            !column ||
            typeof column !== 'object' ||
            Array.isArray(column) ||
            typeof column.name !== 'string' ||
            column.name.trim().length === 0 ||
            column.name.length > 256 ||
            (column.data_type !== undefined && typeof column.data_type !== 'string')
          )
            throw invalid();
          const name = column.name.trim().toLocaleLowerCase('en-US');
          const type = column.data_type?.trim().toLocaleLowerCase('en-US').replace(/\s+/g, ' ');
          if (columns.has(name)) throw invalid();
          columns.set(name, type || undefined);
        }
      }
      models.set(node.unique_id, { node, ...(columns === undefined ? {} : { columns }) });
    }
    return models;
  };
  const base = index(input.base);
  const head = index(input.head);
  for (const [id, before] of base) {
    const after = head.get(id);
    if (after && before.node.resource_type !== after.node.resource_type) throw invalid();
  }

  const regressions: DbtContractRegression[] = [];
  const disabledModelIds: string[] = [];
  const unavailableModelIds: string[] = [];
  const incompleteModelIds: string[] = [];
  for (const [modelId, before] of base) {
    if (before.node.resource_type !== 'model') continue;
    const after = head.get(modelId);
    if (!after || after.node.resource_type !== 'model') continue;
    if (!before.node.enabled || !after.node.enabled) {
      disabledModelIds.push(modelId);
      continue;
    }
    const beforeEnforced = before.node.contract?.enforced;
    const afterEnforced = after.node.contract?.enforced;
    if (beforeEnforced === undefined || afterEnforced === undefined) {
      unavailableModelIds.push(modelId);
      continue;
    }
    if (!beforeEnforced || afterEnforced) continue;
    regressions.push({
      model_id: modelId,
      kind: 'enforcement-lost',
      evidenceLevel: 'model_inferred',
    });
    if (before.columns === undefined || after.columns === undefined)
      incompleteModelIds.push(modelId);
  }
  for (const [modelId, before] of base) {
    if (before.node.resource_type !== 'model') continue;
    const after = head.get(modelId);
    if (
      !after ||
      after.node.resource_type !== 'model' ||
      !before.node.enabled ||
      !after.node.enabled ||
      before.node.contract?.enforced !== true ||
      after.node.contract?.enforced !== true
    )
      continue;
    if (before.columns === undefined || after.columns === undefined) {
      incompleteModelIds.push(modelId);
      continue;
    }
    for (const [columnName, beforeType] of before.columns) {
      if (beforeType && after.columns.has(columnName) && !after.columns.get(columnName)) {
        regressions.push({
          model_id: modelId,
          kind: 'column-type-coverage-lost',
          column_name: columnName,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  const uniqueSorted = (items: readonly string[]) => [...new Set(items)].sort();
  return {
    validatorVersion: DBT_CONTRACT_ENFORCEMENT_VERSION,
    evidenceLevel: 'model_inferred',
    regressions: regressions.sort(
      (a, b) =>
        a.model_id.localeCompare(b.model_id) ||
        a.kind.localeCompare(b.kind) ||
        ('column_name' in a
          ? a.column_name.localeCompare('column_name' in b ? b.column_name : '')
          : 0),
    ),
    disabledModelIds: uniqueSorted(disabledModelIds),
    unavailableModelIds: uniqueSorted(unavailableModelIds),
    incompleteModelIds: uniqueSorted(incompleteModelIds),
    diagnostics:
      input.base.complete && input.head.complete ? [] : [{ code: 'incomplete-inventory' }],
  };
}
