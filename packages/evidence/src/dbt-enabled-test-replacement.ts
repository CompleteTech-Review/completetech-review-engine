import {
  compareDbtTestCoverageLoss,
  type DbtTestCoverageManifest,
} from './dbt-test-coverage-loss.js';
import {
  compareDbtTestDisabledRegressions,
  type DbtTestRegressionManifest,
} from './dbt-test-disabled-regressions.js';

export const DBT_ENABLED_TEST_REPLACEMENT_VERSION = '1.0.0';

export interface DbtClassifiedTestColumn {
  readonly model_id: string;
  readonly column_name: string;
}

export interface DbtEnabledTestReplacement {
  readonly model_id: string;
  readonly column_name: string;
  readonly removed_test_ids: readonly string[];
  readonly enabled_replacement_ids: readonly string[];
  readonly disabled_replacement_ids: readonly string[];
  readonly unresolved_replacement_ids: readonly string[];
  readonly status: 'enabled-replacement' | 'disabled-replacements-only' | 'unresolved-replacement';
  readonly evidenceLevel: 'model_inferred';
}

/** Join test coverage and enablement evidence for exact classified model columns. */
export function compareDbtEnabledTestReplacement(input: {
  readonly before: DbtTestRegressionManifest;
  readonly after: DbtTestRegressionManifest;
  readonly classifiedColumns: readonly DbtClassifiedTestColumn[];
}): {
  readonly validatorVersion: typeof DBT_ENABLED_TEST_REPLACEMENT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly replacements: readonly DbtEnabledTestReplacement[];
} {
  const invalid = () => new Error('invalid dbt enabled-test replacement input');
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.classifiedColumns) ||
    input.classifiedColumns.length > 20_000
  )
    throw invalid();
  const coordinates = new Set<string>();
  for (const coordinate of input.classifiedColumns) {
    if (
      !coordinate ||
      typeof coordinate !== 'object' ||
      typeof coordinate.model_id !== 'string' ||
      !coordinate.model_id ||
      typeof coordinate.column_name !== 'string' ||
      !coordinate.column_name ||
      coordinate.model_id.length > 512 ||
      coordinate.column_name.length > 512
    )
      throw invalid();
    const key = JSON.stringify([coordinate.model_id, coordinate.column_name]);
    if (coordinates.has(key)) throw invalid();
    coordinates.add(key);
  }

  const models = [...new Set(input.classifiedColumns.map(({ model_id }) => model_id))];
  const coverage = compareDbtTestCoverageLoss({
    before: input.before as DbtTestCoverageManifest,
    after: input.after as DbtTestCoverageManifest,
    classifiedModelIds: models,
  });
  const enablement = compareDbtTestDisabledRegressions({
    before: input.before,
    after: input.after,
  });
  const coverageRemovedByModel = new Map(
    coverage.models.map((model) => [model.model_id, new Set(model.removed_test_ids)]),
  );
  const indexes = [indexTests(input.before), indexTests(input.after)] as const;
  const [before, after] = indexes;
  const replacements: DbtEnabledTestReplacement[] = [];

  for (const { model_id, column_name } of input.classifiedColumns) {
    const beforeAtColumn = [...before.tests.values()].filter(
      ({ node }) => node.column_name === column_name && node.depends_on?.nodes?.includes(model_id),
    );
    const afterAtColumn = [...after.tests.values()].filter(
      ({ node }) => node.column_name === column_name && node.depends_on?.nodes?.includes(model_id),
    );
    const enabledBefore = beforeAtColumn.filter(({ enabled }) => enabled === true);
    const removed = enabledBefore.filter(({ node }) => {
      const current = after.tests.get(node.unique_id);
      if (!current) return coverageRemovedByModel.get(model_id)?.has(node.unique_id) ?? false;
      return (
        current.enabled !== true ||
        !current.node.depends_on?.nodes?.includes(model_id) ||
        current.node.column_name !== column_name
      );
    });
    if (!removed.length) continue;

    const oldIds = new Set(enabledBefore.map(({ node }) => node.unique_id));
    const enabledIds = afterAtColumn
      .filter(({ enabled, node }) => enabled === true && !oldIds.has(node.unique_id))
      .map(({ node }) => node.unique_id)
      .sort();
    const disabledIds = afterAtColumn
      .filter(({ enabled, node }) => enabled === false && !oldIds.has(node.unique_id))
      .map(({ node }) => node.unique_id)
      .sort();
    const unresolvedIds = new Set(
      afterAtColumn
        .filter(({ enabled, node }) => enabled === null && !oldIds.has(node.unique_id))
        .map(({ node }) => node.unique_id),
    );
    for (const diagnostic of enablement.diagnostics)
      if (
        diagnostic.side === 'after' &&
        afterAtColumn.some(({ node }) => node.unique_id === diagnostic.test_id)
      )
        unresolvedIds.add(diagnostic.test_id);
    const unresolved = [...unresolvedIds].sort();
    const hasUnresolved = unresolved.length > 0;
    replacements.push({
      model_id,
      column_name,
      removed_test_ids: removed.map(({ node }) => node.unique_id).sort(),
      enabled_replacement_ids: enabledIds,
      disabled_replacement_ids: disabledIds,
      unresolved_replacement_ids: unresolved,
      status: hasUnresolved
        ? 'unresolved-replacement'
        : enabledIds.length
          ? 'enabled-replacement'
          : disabledIds.length
            ? 'disabled-replacements-only'
            : 'unresolved-replacement',
      evidenceLevel: 'model_inferred',
    });
  }

  replacements.sort(
    (a, b) => a.model_id.localeCompare(b.model_id) || a.column_name.localeCompare(b.column_name),
  );
  return {
    validatorVersion: DBT_ENABLED_TEST_REPLACEMENT_VERSION,
    evidenceLevel: 'model_inferred',
    replacements,
  };
}

function indexTests(manifest: DbtTestRegressionManifest) {
  const tests = new Map<
    string,
    {
      readonly node:
        DbtTestRegressionManifest['nodes'][number] | DbtTestRegressionManifest['disabled'][number];
      readonly enabled: boolean | null;
    }
  >();
  for (const node of manifest.nodes)
    if (node.resource_type === 'test')
      tests.set(node.unique_id, { node, enabled: node.enabled ?? null });
  for (const node of manifest.disabled) tests.set(node.unique_id, { node, enabled: false });
  return { tests };
}
