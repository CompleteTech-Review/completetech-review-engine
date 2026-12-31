import { projectDbtModelLineage } from './dbt-model-lineage.js';
import { projectDbtModelSourceDelta, type DbtSourceDeltaManifest } from './dbt-source-delta.js';
import {
  compareDbtSourceFreshnessFilters,
  type DbtFilterFreshnessManifest,
  type DbtSourceFilterDiagnostic,
  type DbtSourceFilterFinding,
} from './dbt-source-freshness-filter.js';

export const DBT_SOURCE_FRESHNESS_LINEAGE_VERSION = '1.0.0';

export interface DbtFreshnessLineageManifest extends DbtSourceDeltaManifest {
  readonly freshness: DbtFilterFreshnessManifest;
}

export interface DbtSourceFreshnessModelFinding {
  readonly model_id: string;
  readonly source_id: string;
  readonly filter_change: DbtSourceFilterFinding['code'];
  readonly base_node_ids: readonly string[];
  readonly head_node_ids: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSourceFreshnessLineageDiagnostic {
  readonly code: 'incomplete-lineage';
  readonly model_id: string;
  readonly side: 'base' | 'head';
  readonly reason: string;
  readonly node_id?: string;
  readonly evidenceLevel: 'model_inferred';
}

/** Connects changed effective source filters to retained models with stable source dependencies. */
export function projectDbtSourceFreshnessLineage(input: {
  readonly base: DbtFreshnessLineageManifest;
  readonly head: DbtFreshnessLineageManifest;
  readonly modelIds: readonly string[];
}): {
  readonly validatorVersion: typeof DBT_SOURCE_FRESHNESS_LINEAGE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtSourceFreshnessModelFinding[];
  readonly lineageDiagnostics: readonly DbtSourceFreshnessLineageDiagnostic[];
  readonly filterDiagnostics: readonly DbtSourceFilterDiagnostic[];
} {
  if (!input || typeof input !== 'object' || !Array.isArray(input.modelIds))
    throw new Error('invalid dbt source freshness lineage input');
  const delta = projectDbtModelSourceDelta({
    before: input.base,
    after: input.head,
    modelIds: input.modelIds,
  });
  const filters = compareDbtSourceFreshnessFilters({
    base: input.base.freshness,
    head: input.head.freshness,
  });
  const baseLineage = projectDbtModelLineage({
    nodes: input.base.nodes,
    sources: input.base.sources,
    changedModelIds: input.modelIds,
  });
  const headLineage = projectDbtModelLineage({
    nodes: input.head.nodes,
    sources: input.head.sources,
    changedModelIds: input.modelIds,
  });
  const incomplete = delta.diagnostics.map((diagnostic): DbtSourceFreshnessLineageDiagnostic => ({
    code: 'incomplete-lineage',
    model_id: diagnostic.model_id,
    side: diagnostic.side === 'before' ? 'base' : 'head',
    reason: diagnostic.code,
    ...(diagnostic.node_id === undefined ? {} : { node_id: diagnostic.node_id }),
    evidenceLevel: 'model_inferred',
  }));
  const changedFilters = new Map(filters.findings.map((finding) => [finding.source_id, finding]));
  const findings: DbtSourceFreshnessModelFinding[] = [];
  for (const modelDelta of delta.models) {
    if (modelDelta.added.length || modelDelta.removed.length) continue;
    if (incomplete.some((diagnostic) => diagnostic.model_id === modelDelta.model_id)) continue;
    const before = new Map<string, readonly string[]>();
    const after = new Map<string, readonly string[]>();
    for (const path of baseLineage.paths)
      if (path.model_id === modelDelta.model_id && !before.has(path.source_id))
        before.set(path.source_id, path.node_ids);
    for (const path of headLineage.paths)
      if (path.model_id === modelDelta.model_id && !after.has(path.source_id))
        after.set(path.source_id, path.node_ids);
    for (const sourceId of [...before.keys()].sort()) {
      const change = changedFilters.get(sourceId);
      const headPath = after.get(sourceId);
      if (!change || !headPath) continue;
      findings.push({
        model_id: modelDelta.model_id,
        source_id: sourceId,
        filter_change: change.code,
        base_node_ids: before.get(sourceId)!,
        head_node_ids: headPath,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return {
    validatorVersion: DBT_SOURCE_FRESHNESS_LINEAGE_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    lineageDiagnostics: incomplete,
    filterDiagnostics: filters.diagnostics,
  };
}
