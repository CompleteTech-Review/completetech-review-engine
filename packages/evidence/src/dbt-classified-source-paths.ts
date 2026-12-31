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

export const DBT_CLASSIFIED_SOURCE_PATHS_VERSION = '1.0.0';

export interface DbtClassifiedSourceManifest {
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
}

export interface DbtClassifiedSourcePath {
  readonly sourceId: string;
  readonly nodeIds: readonly string[];
  readonly labels: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtClassifiedSourceModel {
  readonly modelId: string;
  readonly addedSources: readonly DbtClassifiedSourcePath[];
  readonly missingLabels: readonly {
    readonly label: string;
    readonly sourceIds: readonly string[];
  }[];
  readonly missingClassificationSourceIds: readonly string[];
  readonly unknownModelClassification: boolean;
  readonly lineageCertain: boolean;
  readonly evidenceLevel: 'model_inferred';
}

export type DbtClassifiedSourceDiagnostic =
  | (DbtSourceDeltaDiagnostic & { readonly side: 'before' | 'after' })
  | DbtClassificationCoverageDiagnostic;

/** Join newly reachable head sources to caller supplied head classifications and model labels. */
export function projectDbtClassifiedSourcePaths(input: {
  readonly inventoryId: string;
  readonly before: DbtClassifiedSourceManifest;
  readonly head: DbtClassifiedSourceManifest;
  readonly changedModelIds: readonly string[];
  readonly requiredLabelsBySource: readonly DbtClassificationLabels[];
  readonly observedLabelsByModel: readonly DbtClassificationLabels[];
}): {
  readonly validatorVersion: typeof DBT_CLASSIFIED_SOURCE_PATHS_VERSION;
  readonly inventoryId: string;
  readonly evidenceLevel: 'model_inferred';
  readonly models: readonly DbtClassifiedSourceModel[];
  readonly diagnostics: readonly DbtClassifiedSourceDiagnostic[];
} {
  if (!input || typeof input !== 'object' || !input.before || !input.head)
    throw new Error('invalid dbt classified source paths input');

  const delta = projectDbtModelSourceDelta({
    before: input.before,
    after: input.head,
    modelIds: input.changedModelIds,
  });
  const coverage = projectDbtClassificationCoverage({
    inventoryId: input.inventoryId,
    nodes: input.head.nodes,
    sources: input.head.sources,
    changedModelIds: input.changedModelIds,
    requiredLabelsBySource: input.requiredLabelsBySource,
    observedLabelsByModel: input.observedLabelsByModel,
  });
  const paths = projectDbtModelLineage({
    nodes: input.head.nodes,
    sources: input.head.sources,
    changedModelIds: input.changedModelIds,
  }).paths;
  const classificationBySource = new Map(
    input.requiredLabelsBySource.map((record) => [
      record.sourceId!,
      [...record.labels].sort(compareId),
    ]),
  );
  const models = delta.models.map((change): DbtClassifiedSourceModel => {
    const modelCoverage = coverage.models.find((item) => item.modelId === change.model_id)!;
    const uncertain = delta.diagnostics.some((item) => item.model_id === change.model_id);
    const unknownModelClassification = coverage.diagnostics.some(
      (diagnostic) =>
        diagnostic.model_id === change.model_id && diagnostic.code === 'unknown-model-metadata',
    );
    const addedIds = new Set(change.added.map((source) => source.source_id));
    const addedSources = uncertain
      ? []
      : [...addedIds].sort(compareId).map((sourceId): DbtClassifiedSourcePath => {
          const candidates = paths
            .filter((path) => path.model_id === change.model_id && path.source_id === sourceId)
            .map((path) => path.node_ids)
            .sort(comparePath);
          return {
            sourceId,
            nodeIds: candidates[0]!,
            labels: classificationBySource.get(sourceId) ?? [],
            evidenceLevel: 'model_inferred',
          };
        });
    const addedSourceIds = new Set(addedSources.map((source) => source.sourceId));
    return {
      modelId: change.model_id,
      addedSources,
      missingLabels:
        uncertain || unknownModelClassification
          ? []
          : modelCoverage.missingLabels
              .map((missing) => ({
                label: missing.label,
                sourceIds: missing.sourceIds.filter((sourceId) => addedSourceIds.has(sourceId)),
              }))
              .filter((missing) => missing.sourceIds.length > 0),
      missingClassificationSourceIds: uncertain
        ? []
        : [...addedSourceIds]
            .filter((sourceId) => !classificationBySource.has(sourceId))
            .sort(compareId),
      unknownModelClassification,
      lineageCertain: !uncertain,
      evidenceLevel: 'model_inferred',
    };
  });
  return {
    validatorVersion: DBT_CLASSIFIED_SOURCE_PATHS_VERSION,
    inventoryId: input.inventoryId,
    evidenceLevel: 'model_inferred',
    models,
    diagnostics: [...delta.diagnostics, ...coverage.diagnostics],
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
