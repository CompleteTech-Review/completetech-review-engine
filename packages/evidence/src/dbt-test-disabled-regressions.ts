/** Compares normalized dbt test enablement and direct targets without running dbt. */
export const DBT_TEST_DISABLED_REGRESSIONS_VERSION = '1.0.0';
const RECORD_LIMIT = 5000;
const EDGE_LIMIT = 20000;
const NAME_LIMIT = 512;

export interface DbtTestRegressionNode {
  readonly unique_id: string;
  readonly resource_type: string;
  readonly enabled?: boolean;
  readonly depends_on?: { readonly nodes?: readonly string[] };
  readonly column_name?: string;
}

export interface DbtNormalizedDisabledTest {
  readonly unique_id: string;
  readonly resource_type: 'test';
  readonly enabled: false;
  readonly depends_on?: { readonly nodes?: readonly string[] };
  readonly column_name?: string;
}

export interface DbtTestRegressionManifest {
  readonly nodes: readonly DbtTestRegressionNode[];
  readonly sources: readonly { readonly unique_id: string }[];
  /** Explicitly normalized records originating in dbt's disabled manifest section. */
  readonly disabled: readonly DbtNormalizedDisabledTest[];
}

export interface DbtTestDisabledTarget {
  readonly model_id: string;
  readonly column_name?: string;
  readonly disabled_test_ids: readonly string[];
  readonly enabled_test_ids: readonly string[];
  readonly still_covered: boolean;
  readonly model_enabled: boolean | null;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtTestDisabledDiagnostic {
  readonly side: 'before' | 'after';
  readonly code: 'incomplete-enabled-state' | 'incomplete-dependencies' | 'unresolved-model';
  readonly test_id: string;
  readonly model_id?: string;
}

/** Compare tests by stable IDs and their direct model/column targets. */
export function compareDbtTestDisabledRegressions(input: {
  readonly before: DbtTestRegressionManifest;
  readonly after: DbtTestRegressionManifest;
}): {
  readonly validatorVersion: typeof DBT_TEST_DISABLED_REGRESSIONS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly targets: readonly DbtTestDisabledTarget[];
  readonly diagnostics: readonly DbtTestDisabledDiagnostic[];
} {
  const invalid = () => new Error('invalid dbt test-disabled input');
  const idOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= NAME_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  const nameOk = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= NAME_LIMIT;
  if (!input || typeof input !== 'object') throw invalid();
  let totalEdges = 0;
  const index = (manifest: DbtTestRegressionManifest) => {
    if (
      !manifest ||
      typeof manifest !== 'object' ||
      !Array.isArray(manifest.nodes) ||
      !Array.isArray(manifest.disabled) ||
      !Array.isArray(manifest.sources) ||
      manifest.nodes.length + manifest.disabled.length + manifest.sources.length > RECORD_LIMIT
    )
      throw invalid();
    const nodes = new Map<string, DbtTestRegressionNode>();
    const sourceIds = new Set<string>();
    const tests = new Map<string, { node: DbtTestRegressionNode; enabled: boolean | null }>();
    const add = (node: DbtTestRegressionNode, disabled = false) => {
      if (
        !node ||
        typeof node !== 'object' ||
        Array.isArray(node) ||
        !idOk(node.unique_id) ||
        typeof node.resource_type !== 'string' ||
        !node.resource_type ||
        nodes.has(node.unique_id)
      )
        throw invalid();
      if (disabled && (node.resource_type !== 'test' || node.enabled !== false)) throw invalid();
      if (node.enabled !== undefined && typeof node.enabled !== 'boolean') throw invalid();
      if (node.column_name !== undefined && !nameOk(node.column_name)) throw invalid();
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
          totalEdges += node.depends_on.nodes.length;
          if (totalEdges > EDGE_LIMIT) throw invalid();
        }
      }
      nodes.set(node.unique_id, node);
      if (node.resource_type === 'test') {
        const state = disabled
          ? false
          : node.enabled === true
            ? true
            : node.enabled === false
              ? false
              : null;
        tests.set(node.unique_id, { node, enabled: state });
      }
    };
    for (const node of manifest.nodes) add(node);
    for (const node of manifest.disabled) add(node, true);
    for (const source of manifest.sources) {
      if (
        !source ||
        typeof source !== 'object' ||
        Array.isArray(source) ||
        !idOk(source.unique_id) ||
        nodes.has(source.unique_id) ||
        sourceIds.has(source.unique_id)
      )
        throw invalid();
      sourceIds.add(source.unique_id);
    }
    return { nodes, sourceIds, tests };
  };
  const before = index(input.before);
  const after = index(input.after);
  const diagnostics: DbtTestDisabledDiagnostic[] = [];
  const transitions = new Map<string, { before: boolean | null; after: boolean | null }>();
  for (const [id, oldTest] of before.tests) {
    const newTest = after.tests.get(id);
    if (!newTest) continue;
    transitions.set(id, { before: oldTest.enabled, after: newTest.enabled });
    if (oldTest.enabled === null)
      diagnostics.push({ side: 'before', code: 'incomplete-enabled-state', test_id: id });
    if (newTest.enabled === null)
      diagnostics.push({ side: 'after', code: 'incomplete-enabled-state', test_id: id });
  }
  const collect = (side: 'before' | 'after', inventory: typeof before) => {
    const map = new Map<string, Set<string>>();
    for (const [id, test] of inventory.tests) {
      const deps = test.node.depends_on?.nodes;
      if (deps === undefined) {
        diagnostics.push({ side, code: 'incomplete-dependencies', test_id: id });
        continue;
      }
      const modelIds = deps.filter((dep) => inventory.nodes.get(dep)?.resource_type === 'model');
      for (const dep of deps)
        if (!inventory.nodes.has(dep) && !inventory.sourceIds.has(dep))
          diagnostics.push({ side, code: 'unresolved-model', test_id: id, model_id: dep });
      for (const modelId of modelIds) {
        const key = `${modelId}\u0000${test.node.column_name ?? ''}`;
        const ids = map.get(key) ?? new Set<string>();
        ids.add(id);
        map.set(key, ids);
      }
    }
    return map;
  };
  const beforeTargets = collect('before', before);
  const afterTargets = collect('after', after);
  const targets: DbtTestDisabledTarget[] = [];
  for (const [key, oldIds] of beforeTargets) {
    const [modelId, column] = key.split('\u0000') as [string, string];
    if (
      before.nodes.get(modelId)?.resource_type !== 'model' ||
      after.nodes.get(modelId)?.resource_type !== 'model'
    )
      continue;
    const disabled: string[] = [];
    const enabled: string[] = [];
    for (const id of oldIds) {
      const transition = transitions.get(id);
      if (
        transition?.before === true &&
        transition.after === false &&
        afterTargets.get(key)?.has(id)
      )
        disabled.push(id);
    }
    for (const id of afterTargets.get(key) ?? [])
      if (after.tests.get(id)?.enabled === true) enabled.push(id);
    if (!disabled.length) continue;
    targets.push({
      model_id: modelId,
      ...(column ? { column_name: column } : {}),
      disabled_test_ids: disabled.sort(),
      enabled_test_ids: enabled.sort(),
      still_covered: enabled.length > 0,
      model_enabled:
        typeof after.nodes.get(modelId)?.enabled === 'boolean'
          ? after.nodes.get(modelId)!.enabled!
          : null,
      evidenceLevel: 'model_inferred',
    });
  }
  targets.sort(
    (a, b) =>
      a.model_id.localeCompare(b.model_id) ||
      (a.column_name ?? '').localeCompare(b.column_name ?? ''),
  );
  const uniqueDiagnostics = new Map<string, DbtTestDisabledDiagnostic>();
  for (const diagnostic of diagnostics)
    uniqueDiagnostics.set(JSON.stringify(diagnostic), diagnostic);
  return {
    validatorVersion: DBT_TEST_DISABLED_REGRESSIONS_VERSION,
    evidenceLevel: 'model_inferred',
    targets,
    diagnostics: [...uniqueDiagnostics.values()].sort(
      (a, b) =>
        a.side.localeCompare(b.side) ||
        a.test_id.localeCompare(b.test_id) ||
        a.code.localeCompare(b.code) ||
        (a.model_id ?? '').localeCompare(b.model_id ?? ''),
    ),
  };
}
