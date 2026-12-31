import {
  projectDbtModelLineage,
  type DbtManifestNode,
  type DbtManifestSource,
} from './dbt-model-lineage.js';

export const DBT_TEST_DEPENDENCY_REMOVAL_VERSION = '1.0.0';

export interface DbtTestDependencyManifest {
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
}

export interface DbtTestDependencyRemoval {
  readonly test_id: string;
  readonly model_id: string;
  readonly remaining_dependency_ids: readonly string[];
  readonly remaining_test_ids: readonly string[];
}

export interface DbtTestDependencyRemovalDiagnostic {
  readonly side: 'before' | 'after';
  readonly code: 'incomplete-input';
  readonly test_id: string;
  readonly model_id: string;
}

/** Finds removed direct test-to-model edges in caller-supplied dbt inventories. */
export function compareDbtTestDependencyRemoval(input: {
  readonly before: DbtTestDependencyManifest;
  readonly after: DbtTestDependencyManifest;
}): {
  readonly validatorVersion: typeof DBT_TEST_DEPENDENCY_REMOVAL_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly removals: readonly DbtTestDependencyRemoval[];
  readonly diagnostics: readonly DbtTestDependencyRemovalDiagnostic[];
} {
  if (!input || typeof input !== 'object' || !input.before || !input.after)
    throw new Error('invalid dbt manifest input');

  // The lineage validator owns the shared dbt identity, shape and graph-size bounds.
  projectDbtModelLineage({
    nodes: input.before.nodes,
    sources: input.before.sources,
    changedModelIds: [],
  });
  projectDbtModelLineage({
    nodes: input.after.nodes,
    sources: input.after.sources,
    changedModelIds: [],
  });

  const before = new Map(input.before.nodes.map((node) => [node.unique_id, node]));
  const after = new Map(input.after.nodes.map((node) => [node.unique_id, node]));
  const diagnostics: DbtTestDependencyRemovalDiagnostic[] = [];
  const removals: DbtTestDependencyRemoval[] = [];

  const retainedModelIds = [...before.values()]
    .filter(
      (node) =>
        node.resource_type === 'model' && after.get(node.unique_id)?.resource_type === 'model',
    )
    .map((node) => node.unique_id)
    .sort();

  for (const modelId of retainedModelIds) {
    const remainingTestIds = [...after.values()]
      .filter((node) => node.resource_type === 'test' && node.depends_on?.nodes?.includes(modelId))
      .map((node) => node.unique_id)
      .sort();

    // Missing metadata on a test that previously covered this model means its
    // after-side coverage is unknown, even when no known test still covers it.
    for (const oldTest of before.values()) {
      if (oldTest.resource_type !== 'test' || !oldTest.depends_on?.nodes?.includes(modelId))
        continue;
      const newTest = after.get(oldTest.unique_id);
      if (newTest?.resource_type !== 'test' || newTest.depends_on?.nodes !== undefined) continue;
      diagnostics.push({
        side: 'after',
        code: 'incomplete-input',
        test_id: newTest.unique_id,
        model_id: modelId,
      });
    }

    if (remainingTestIds.length === 0) continue;

    for (const oldTest of before.values()) {
      if (oldTest.resource_type !== 'test') continue;
      const newTest = after.get(oldTest.unique_id);
      if (newTest?.resource_type !== 'test') continue;

      if (oldTest.depends_on?.nodes === undefined) {
        if (
          newTest.depends_on?.nodes !== undefined &&
          !newTest.depends_on.nodes.includes(modelId)
        ) {
          diagnostics.push({
            side: 'before',
            code: 'incomplete-input',
            test_id: oldTest.unique_id,
            model_id: modelId,
          });
        }
        continue;
      }
      if (!oldTest.depends_on.nodes.includes(modelId)) continue;

      if (newTest.depends_on?.nodes === undefined) continue;
      if (newTest.depends_on.nodes.includes(modelId)) continue;
      removals.push({
        test_id: newTest.unique_id,
        model_id: modelId,
        remaining_dependency_ids: [...newTest.depends_on.nodes].sort(),
        remaining_test_ids: remainingTestIds.filter((id) => id !== newTest.unique_id),
      });
    }
  }

  removals.sort(
    (a, b) => a.test_id.localeCompare(b.test_id) || a.model_id.localeCompare(b.model_id),
  );
  diagnostics.sort(
    (a, b) => a.test_id.localeCompare(b.test_id) || a.model_id.localeCompare(b.model_id),
  );
  return {
    validatorVersion: DBT_TEST_DEPENDENCY_REMOVAL_VERSION,
    evidenceLevel: 'model_inferred',
    removals,
    diagnostics,
  };
}
