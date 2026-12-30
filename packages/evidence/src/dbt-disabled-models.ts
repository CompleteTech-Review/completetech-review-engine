/** Detects explicit enabled-to-disabled changes in resolved dbt inventories. */
export const DBT_DISABLED_MODELS_VERSION = '1.0.0';
const RECORD_LIMIT = 5000;
const EDGE_LIMIT = 20000;

export interface DbtDisabledModelNode {
  readonly unique_id: string;
  readonly resource_type: string;
  /** Resolved dbt configuration. Missing values are invalid, not inferred. */
  readonly enabled: boolean;
  readonly depends_on?: { readonly nodes?: readonly string[] };
}

export interface DbtDisabledModelInventory {
  readonly project_id: string;
  readonly target_id: string;
  readonly nodes: readonly DbtDisabledModelNode[];
}

export interface DbtDisabledModelChange {
  readonly model_id: string;
  readonly dependent_model_ids: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export function compareDbtDisabledModels(input: {
  readonly base: DbtDisabledModelInventory;
  readonly head: DbtDisabledModelInventory;
}): {
  readonly validatorVersion: typeof DBT_DISABLED_MODELS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly disabledModels: readonly DbtDisabledModelChange[];
  readonly missingModelIds: readonly string[];
  readonly diagnostics: readonly { readonly code: 'incomplete-dependency-data' }[];
} {
  const invalid = () => new Error('invalid dbt disabled-model input');
  const idOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  const validInventory = (value: DbtDisabledModelInventory) =>
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    idOk(value.project_id) &&
    idOk(value.target_id) &&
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

  const index = (inventory: DbtDisabledModelInventory) => {
    const nodes = new Map<string, DbtDisabledModelNode>();
    let edges = 0;
    for (const node of inventory.nodes) {
      if (
        !node ||
        typeof node !== 'object' ||
        Array.isArray(node) ||
        !idOk(node.unique_id) ||
        typeof node.resource_type !== 'string' ||
        !node.resource_type ||
        typeof node.enabled !== 'boolean' ||
        nodes.has(node.unique_id)
      )
        throw invalid();
      if (node.depends_on !== undefined) {
        if (
          !node.depends_on ||
          typeof node.depends_on !== 'object' ||
          Array.isArray(node.depends_on)
        )
          throw invalid();
        if (node.depends_on.nodes !== undefined) {
          if (
            !Array.isArray(node.depends_on.nodes) ||
            node.depends_on.nodes.some((id: unknown) => !idOk(id)) ||
            new Set(node.depends_on.nodes).size !== node.depends_on.nodes.length
          )
            throw invalid();
          edges += node.depends_on.nodes.length;
          if (edges > EDGE_LIMIT) throw invalid();
        }
      }
      nodes.set(node.unique_id, node);
    }
    return nodes;
  };
  const base = index(input.base);
  const head = index(input.head);
  for (const [id, before] of base) {
    const after = head.get(id);
    if (after && before.resource_type !== after.resource_type) throw invalid();
  }
  const missingModelIds = [...base.values()]
    .filter((node) => node.resource_type === 'model' && !head.has(node.unique_id))
    .map((node) => node.unique_id)
    .sort();
  const disabled = [...base.values()]
    .filter((before) => {
      const after = head.get(before.unique_id);
      return (
        before.resource_type === 'model' &&
        before.enabled &&
        after?.resource_type === 'model' &&
        !after.enabled
      );
    })
    .map((node) => node.unique_id)
    .sort();
  const dependencyDataComplete = [...head.values()]
    .filter((node) => node.resource_type === 'model')
    .every((node) => node.depends_on?.nodes !== undefined);
  const disabledModels = disabled.map((modelId) => ({
    model_id: modelId,
    dependent_model_ids: dependencyDataComplete
      ? [...head.values()]
          .filter(
            (node) =>
              node.resource_type === 'model' &&
              node.enabled &&
              node.depends_on!.nodes!.includes(modelId),
          )
          .map((node) => node.unique_id)
          .sort()
      : [],
    evidenceLevel: 'model_inferred' as const,
  }));
  return {
    validatorVersion: DBT_DISABLED_MODELS_VERSION,
    evidenceLevel: 'model_inferred',
    disabledModels,
    missingModelIds,
    diagnostics: dependencyDataComplete ? [] : [{ code: 'incomplete-dependency-data' }],
  };
}
