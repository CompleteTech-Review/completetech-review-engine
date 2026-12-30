import {
  projectDbtModelLineage,
  type DbtLineageDiagnostic,
  type DbtManifestNode,
  type DbtManifestSource,
} from './dbt-model-lineage.js';

export const DBT_MODEL_SOURCE_DELTA_VERSION = '1.0.0';

export interface DbtSourceDeltaManifest {
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
}

export interface DbtModelSourceChange {
  readonly source_id: string;
  /** One bounded route from the requested model to this source in the changed manifest. */
  readonly node_ids: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSourceDeltaDiagnostic extends DbtLineageDiagnostic {
  readonly side: 'before' | 'after';
}

export interface DbtModelSourceDelta {
  readonly model_id: string;
  readonly added: readonly DbtModelSourceChange[];
  readonly removed: readonly DbtModelSourceChange[];
  readonly evidenceLevel: 'model_inferred';
}

/** Compare caller-decoded manifests without running dbt or inspecting SQL. */
export function projectDbtModelSourceDelta(input: {
  readonly before: DbtSourceDeltaManifest;
  readonly after: DbtSourceDeltaManifest;
  readonly modelIds: readonly string[];
}): {
  readonly validatorVersion: typeof DBT_MODEL_SOURCE_DELTA_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly models: readonly DbtModelSourceDelta[];
  readonly diagnostics: readonly DbtSourceDeltaDiagnostic[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    !input.before ||
    !input.after ||
    !Array.isArray(input.modelIds) ||
    new Set(input.modelIds).size !== input.modelIds.length
  )
    throw new Error('invalid dbt source delta input');

  const before = projectDbtModelLineage({
    nodes: input.before.nodes,
    sources: input.before.sources,
    changedModelIds: input.modelIds,
  });
  const after = projectDbtModelLineage({
    nodes: input.after.nodes,
    sources: input.after.sources,
    changedModelIds: input.modelIds,
  });

  const diagnostics: DbtSourceDeltaDiagnostic[] = [
    ...before.diagnostics.map((diagnostic) => ({ ...diagnostic, side: 'before' as const })),
    ...after.diagnostics.map((diagnostic) => ({ ...diagnostic, side: 'after' as const })),
  ];
  const models = [...input.modelIds].sort().map((modelId): DbtModelSourceDelta => {
    const uncertain = diagnostics.some((diagnostic) => diagnostic.model_id === modelId);
    const beforePaths = new Map<string, readonly string[]>();
    const afterPaths = new Map<string, readonly string[]>();
    for (const path of before.paths) {
      if (path.model_id === modelId && !beforePaths.has(path.source_id))
        beforePaths.set(path.source_id, path.node_ids);
    }
    for (const path of after.paths) {
      if (path.model_id === modelId && !afterPaths.has(path.source_id))
        afterPaths.set(path.source_id, path.node_ids);
    }
    const change = (source_id: string, node_ids: readonly string[]): DbtModelSourceChange => ({
      source_id,
      node_ids,
      evidenceLevel: 'model_inferred',
    });
    return {
      model_id: modelId,
      added: uncertain
        ? []
        : [...afterPaths]
            .filter(([sourceId]) => !beforePaths.has(sourceId))
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([sourceId, path]) => change(sourceId, path)),
      removed: uncertain
        ? []
        : [...beforePaths]
            .filter(([sourceId]) => !afterPaths.has(sourceId))
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([sourceId, path]) => change(sourceId, path)),
      evidenceLevel: 'model_inferred',
    };
  });
  return {
    validatorVersion: DBT_MODEL_SOURCE_DELTA_VERSION,
    evidenceLevel: 'model_inferred',
    models,
    diagnostics,
  };
}
