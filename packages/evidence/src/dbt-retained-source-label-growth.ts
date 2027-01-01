import {
  projectDbtClassificationCoverage,
  type DbtClassificationLabels,
  type DbtClassificationCoverageDiagnostic,
} from './dbt-classification-coverage.js';
import {
  projectDbtModelLineage,
  type DbtManifestNode,
  type DbtManifestSource,
} from './dbt-model-lineage.js';
import { projectDbtModelSourceDelta, type DbtSourceDeltaDiagnostic } from './dbt-source-delta.js';

export const DBT_RETAINED_SOURCE_LABEL_GROWTH_VERSION = '1.0.0';

export interface DbtRetainedSourceLabelGrowthManifest {
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
}

export interface DbtRetainedSourceLabelWitness {
  readonly sourceId: string;
  /** A deterministic head route, bounded by the lineage traversal limits. */
  readonly nodeIds: readonly string[];
}

export interface DbtRetainedSourceLabelFinding {
  readonly label: string;
  readonly witnesses: readonly DbtRetainedSourceLabelWitness[];
  readonly sourceIds: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtRetainedSourceLabelGrowthModel {
  readonly modelId: string;
  readonly missingLabels: readonly DbtRetainedSourceLabelFinding[];
  readonly lineageCertain: boolean;
  readonly evidenceLevel: 'model_inferred';
}

export type DbtRetainedSourceLabelGrowthDiagnostic =
  | (DbtSourceDeltaDiagnostic & { readonly side: 'before' | 'after' })
  | DbtClassificationCoverageDiagnostic
  | {
      readonly code: 'unknown-source-metadata';
      readonly model_id: string;
      readonly source_id: string;
      readonly side: 'before' | 'after';
    };

/** Compare new source obligations on retained paths using caller supplied inventories. */
export function projectDbtRetainedSourceLabelGrowth(input: {
  readonly beforeInventoryId: string;
  readonly headInventoryId: string;
  readonly before: DbtRetainedSourceLabelGrowthManifest;
  readonly head: DbtRetainedSourceLabelGrowthManifest;
  readonly changedModelIds: readonly string[];
  readonly beforeRequiredLabelsBySource: readonly DbtClassificationLabels[];
  readonly headRequiredLabelsBySource: readonly DbtClassificationLabels[];
  readonly beforeObservedLabelsByModel: readonly DbtClassificationLabels[];
  readonly headObservedLabelsByModel: readonly DbtClassificationLabels[];
}): {
  readonly validatorVersion: typeof DBT_RETAINED_SOURCE_LABEL_GROWTH_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly models: readonly DbtRetainedSourceLabelGrowthModel[];
  readonly diagnostics: readonly DbtRetainedSourceLabelGrowthDiagnostic[];
} {
  if (!input || typeof input !== 'object' || !input.before || !input.head)
    throw new Error('invalid dbt retained source label growth input');

  const delta = projectDbtModelSourceDelta({
    before: input.before,
    after: input.head,
    modelIds: input.changedModelIds,
  });
  const beforeCoverage = projectDbtClassificationCoverage({
    inventoryId: input.beforeInventoryId,
    nodes: input.before.nodes,
    sources: input.before.sources,
    changedModelIds: input.changedModelIds,
    requiredLabelsBySource: input.beforeRequiredLabelsBySource,
    observedLabelsByModel: input.beforeObservedLabelsByModel,
  });
  const headCoverage = projectDbtClassificationCoverage({
    inventoryId: input.headInventoryId,
    nodes: input.head.nodes,
    sources: input.head.sources,
    changedModelIds: input.changedModelIds,
    requiredLabelsBySource: input.headRequiredLabelsBySource,
    observedLabelsByModel: input.headObservedLabelsByModel,
  });
  const beforePaths = projectDbtModelLineage({
    nodes: input.before.nodes,
    sources: input.before.sources,
    changedModelIds: input.changedModelIds,
  }).paths;
  const headPaths = projectDbtModelLineage({
    nodes: input.head.nodes,
    sources: input.head.sources,
    changedModelIds: input.changedModelIds,
  }).paths;
  const diagnostics: DbtRetainedSourceLabelGrowthDiagnostic[] = [
    ...delta.diagnostics,
    ...beforeCoverage.diagnostics,
    ...headCoverage.diagnostics,
  ];
  const beforeLabels = new Map(
    input.beforeRequiredLabelsBySource.map((record) => [record.sourceId!, new Set(record.labels)]),
  );
  const headLabels = new Map(
    input.headRequiredLabelsBySource.map((record) => [record.sourceId!, new Set(record.labels)]),
  );
  const beforeModels = new Map(
    input.beforeObservedLabelsByModel.map((record) => [record.modelId!, new Set(record.labels)]),
  );
  const headModels = new Map(
    input.headObservedLabelsByModel.map((record) => [record.modelId!, new Set(record.labels)]),
  );

  const models = delta.models.map((change): DbtRetainedSourceLabelGrowthModel => {
    const modelId = change.model_id;
    let certain = !diagnostics.some((diagnostic) => diagnostic.model_id === modelId);
    const oldSources = new Set(
      beforePaths.filter((path) => path.model_id === modelId).map((path) => path.source_id),
    );
    const currentSources = new Set(
      headPaths.filter((path) => path.model_id === modelId).map((path) => path.source_id),
    );
    const retainedSources = [...oldSources]
      .filter((sourceId) => currentSources.has(sourceId))
      .sort(compareId);
    for (const sourceId of retainedSources) {
      if (!beforeLabels.has(sourceId)) {
        certain = false;
        diagnostics.push({
          code: 'unknown-source-metadata',
          model_id: modelId,
          source_id: sourceId,
          side: 'before',
        });
      }
      if (!headLabels.has(sourceId)) {
        certain = false;
        diagnostics.push({
          code: 'unknown-source-metadata',
          model_id: modelId,
          source_id: sourceId,
          side: 'after',
        });
      }
    }
    if (!beforeModels.has(modelId) || !headModels.has(modelId)) certain = false;
    if (!certain)
      return { modelId, missingLabels: [], lineageCertain: false, evidenceLevel: 'model_inferred' };

    const missingByLabel = new Map<string, DbtRetainedSourceLabelWitness[]>();
    for (const sourceId of retainedSources) {
      const old = beforeLabels.get(sourceId)!;
      const current = headLabels.get(sourceId)!;
      const witnessPath = headPaths
        .filter((path) => path.model_id === modelId && path.source_id === sourceId)
        .map((path) => path.node_ids)
        .sort(comparePath)[0]!;
      for (const label of [...current].filter((value) => !old.has(value)).sort(compareId)) {
        if (headModels.get(modelId)!.has(label)) continue;
        const witnesses = missingByLabel.get(label) ?? [];
        witnesses.push({ sourceId, nodeIds: witnessPath });
        missingByLabel.set(label, witnesses);
      }
    }
    const missingLabels = [...missingByLabel]
      .sort(([a], [b]) => compareId(a, b))
      .map(([label, witnesses]) => ({
        label,
        witnesses: witnesses.sort((a, b) => compareId(a.sourceId, b.sourceId)),
        sourceIds: witnesses.map((witness) => witness.sourceId).sort(compareId),
        evidenceLevel: 'model_inferred' as const,
      }));
    return { modelId, missingLabels, lineageCertain: true, evidenceLevel: 'model_inferred' };
  });
  return {
    validatorVersion: DBT_RETAINED_SOURCE_LABEL_GROWTH_VERSION,
    evidenceLevel: 'model_inferred',
    models,
    diagnostics,
  };
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const compared = compareId(a[index]!, b[index]!);
    if (compared !== 0) return compared;
  }
  return a.length - b.length;
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
