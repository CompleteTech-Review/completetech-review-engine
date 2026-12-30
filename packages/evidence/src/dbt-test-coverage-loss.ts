import {
  projectDbtModelLineage,
  type DbtLineageDiagnostic,
  type DbtManifestNode,
  type DbtManifestSource,
} from './dbt-model-lineage.js';

export const DBT_TEST_COVERAGE_LOSS_VERSION = '1.0.0';

export interface DbtTestCoverageManifest {
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
}

export interface DbtTestCoverageLossDiagnostic extends DbtLineageDiagnostic {
  readonly side: 'before' | 'after';
}

export interface DbtModelTestCoverageLoss {
  readonly model_id: string;
  readonly removed_test_ids: readonly string[];
  readonly remaining_test_ids: readonly string[];
  readonly loses_all_tests: boolean;
  readonly evidenceLevel: 'model_inferred';
}

/** Compare direct test dependencies in caller-supplied dbt inventories; this does not run dbt. */
export function compareDbtTestCoverageLoss(input: {
  readonly before: DbtTestCoverageManifest;
  readonly after: DbtTestCoverageManifest;
  readonly classifiedModelIds: readonly string[];
}): {
  readonly validatorVersion: typeof DBT_TEST_COVERAGE_LOSS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly models: readonly DbtModelTestCoverageLoss[];
  readonly diagnostics: readonly DbtTestCoverageLossDiagnostic[];
} {
  const invalid = () => new Error('invalid dbt test coverage input');
  const idOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  if (
    !input ||
    typeof input !== 'object' ||
    !validManifest(input.before) ||
    !validManifest(input.after) ||
    !Array.isArray(input.classifiedModelIds) ||
    input.classifiedModelIds.length > 5000 ||
    input.classifiedModelIds.some((id) => !idOk(id)) ||
    new Set(input.classifiedModelIds).size !== input.classifiedModelIds.length
  )
    throw invalid();

  const beforeNodes = new Map(input.before.nodes.map((node) => [node.unique_id, node]));
  const afterNodes = new Map(input.after.nodes.map((node) => [node.unique_id, node]));
  const beforeSourceIds = new Set(input.before.sources.map((source) => source.unique_id));
  const afterSourceIds = new Set(input.after.sources.map((source) => source.unique_id));
  if (
    input.classifiedModelIds.some(
      (id) =>
        beforeNodes.get(id)?.resource_type !== 'model' &&
        afterNodes.get(id)?.resource_type !== 'model',
    )
  )
    throw invalid();

  const classifiedIds = [...input.classifiedModelIds].sort();
  const diagnostics: DbtTestCoverageLossDiagnostic[] = [];
  for (const [side, manifest, records] of [
    ['before', input.before, beforeNodes],
    ['after', input.after, afterNodes],
  ] as const) {
    const present = classifiedIds.filter((id) => records.get(id)?.resource_type === 'model');
    const lineage = projectDbtModelLineage({
      nodes: manifest.nodes,
      sources: manifest.sources,
      changedModelIds: present,
    });
    diagnostics.push(...lineage.diagnostics.map((diagnostic) => ({ side, ...diagnostic })));
  }

  const directTests = (
    records: Map<string, DbtManifestNode>,
    sourceIds: ReadonlySet<string>,
    modelId: string,
    side: 'before' | 'after',
  ) => {
    const ids: string[] = [];
    for (const node of records.values()) {
      if (node.resource_type !== 'test') continue;
      const dependencies = node.depends_on?.nodes;
      if (dependencies === undefined) {
        diagnostics.push({
          side,
          code: 'incomplete-input',
          model_id: modelId,
          node_id: node.unique_id,
        });
        continue;
      }
      if (dependencies.includes(modelId)) {
        ids.push(node.unique_id);
        for (const dependencyId of dependencies) {
          if (!records.has(dependencyId) && !sourceIds.has(dependencyId))
            diagnostics.push({
              side,
              code: 'unresolved-node',
              model_id: modelId,
              node_id: dependencyId,
            });
        }
      }
    }
    return ids.sort();
  };

  const models: DbtModelTestCoverageLoss[] = [];
  for (const modelId of classifiedIds) {
    if (
      beforeNodes.get(modelId)?.resource_type !== 'model' ||
      afterNodes.get(modelId)?.resource_type !== 'model'
    )
      continue;
    const beforeTests = directTests(beforeNodes, beforeSourceIds, modelId, 'before');
    const afterTests = directTests(afterNodes, afterSourceIds, modelId, 'after');
    const afterSet = new Set(afterTests);
    models.push({
      model_id: modelId,
      removed_test_ids: beforeTests.filter((id) => !afterSet.has(id)),
      remaining_test_ids: afterTests,
      loses_all_tests: afterTests.length === 0,
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    validatorVersion: DBT_TEST_COVERAGE_LOSS_VERSION,
    evidenceLevel: 'model_inferred',
    models,
    diagnostics: dedupeDiagnostics(diagnostics),
  };
}

function validManifest(value: unknown): value is DbtTestCoverageManifest {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray((value as DbtTestCoverageManifest).nodes) &&
    Array.isArray((value as DbtTestCoverageManifest).sources) &&
    (value as DbtTestCoverageManifest).nodes.every(
      (node) => !!node && typeof node === 'object' && !Array.isArray(node),
    ) &&
    (value as DbtTestCoverageManifest).sources.every(
      (source) => !!source && typeof source === 'object' && !Array.isArray(source),
    )
  );
}

function dedupeDiagnostics(diagnostics: readonly DbtTestCoverageLossDiagnostic[]) {
  const unique = new Map<string, DbtTestCoverageLossDiagnostic>();
  for (const diagnostic of diagnostics) unique.set(JSON.stringify(diagnostic), diagnostic);
  return [...unique.values()];
}
