import {
  compareDbtSourceFreshness,
  type DbtSourceFreshnessManifest,
} from './dbt-source-freshness.js';
import {
  projectDbtModelLineage,
  type DbtLineageDiagnostic,
  type DbtManifestNode,
} from './dbt-model-lineage.js';

export const DBT_FRESHNESS_EXPOSURE_IMPACT_VERSION = '1.0.0';
const EXPOSURE_LIMIT = 5000;
const MODEL_LINK_LIMIT = 20000;

export interface DbtFreshnessExposure {
  readonly inventoryId: string;
  readonly exposureId: string;
  readonly modelIds: readonly string[];
}

export interface DbtFreshnessExposureImpact {
  readonly exposure_id: string;
  readonly source_id: string;
  readonly field: 'warn_after' | 'error_after';
  readonly code: 'threshold-removed' | 'tolerance-increased';
  readonly base_minutes: number;
  readonly head_minutes: number | null;
  /** Exposure ID followed by the deterministic head manifest path to the source. */
  readonly node_ids: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export type DbtFreshnessExposureImpactDiagnostic =
  | (DbtLineageDiagnostic & {
      readonly exposure_id: string;
      readonly evidenceLevel: 'model_inferred';
    })
  | {
      readonly code: 'unavailable-effective-freshness';
      readonly exposure_id: string;
      readonly source_id: string;
      readonly side: 'base' | 'head';
      readonly field?: 'warn_after' | 'error_after';
      readonly reason:
        'missing-effective-metadata' | 'unresolved-freshness' | 'missing-effective-threshold';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'unresolved-node';
      readonly exposure_id: string;
      readonly model_id: string;
      readonly node_id: string;
      readonly evidenceLevel: 'model_inferred';
    };

/** Projects weakened retained-source thresholds onto exposure dependencies in the head manifest. */
export function projectDbtFreshnessExposureImpact(input: {
  readonly inventoryId: string;
  readonly base: DbtSourceFreshnessManifest;
  readonly head: DbtSourceFreshnessManifest;
  readonly nodes: readonly DbtManifestNode[];
  readonly exposures: readonly DbtFreshnessExposure[];
}): {
  readonly validatorVersion: typeof DBT_FRESHNESS_EXPOSURE_IMPACT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly impacts: readonly DbtFreshnessExposureImpact[];
  readonly diagnostics: readonly DbtFreshnessExposureImpactDiagnostic[];
} {
  const invalid = () => new Error('invalid dbt freshness exposure impact input');
  const idOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  if (
    !input ||
    typeof input !== 'object' ||
    !idOk(input.inventoryId) ||
    !Array.isArray(input.nodes) ||
    !Array.isArray(input.exposures) ||
    input.exposures.length > EXPOSURE_LIMIT
  )
    throw invalid();

  const nodeById = new Map<string, DbtManifestNode>();
  for (const node of input.nodes) {
    if (node && typeof node === 'object' && typeof node.unique_id === 'string')
      nodeById.set(node.unique_id, node);
  }
  const exposureIds = new Set<string>();
  let linkCount = 0;
  for (const exposure of input.exposures) {
    if (
      !exposure ||
      typeof exposure !== 'object' ||
      Array.isArray(exposure) ||
      !idOk(exposure.inventoryId) ||
      exposure.inventoryId !== input.inventoryId ||
      !idOk(exposure.exposureId) ||
      exposureIds.has(exposure.exposureId) ||
      !Array.isArray(exposure.modelIds) ||
      exposure.modelIds.some((id: unknown) => !idOk(id)) ||
      new Set(exposure.modelIds).size !== exposure.modelIds.length
    )
      throw invalid();
    exposureIds.add(exposure.exposureId);
    linkCount += exposure.modelIds.length;
    if (linkCount > MODEL_LINK_LIMIT) throw invalid();
  }

  const freshness = compareDbtSourceFreshness({ base: input.base, head: input.head });
  const impacts = new Map<string, DbtFreshnessExposureImpact>();
  const diagnostics = new Map<string, DbtFreshnessExposureImpactDiagnostic>();
  for (const exposure of [...input.exposures].sort((a, b) =>
    compareId(a.exposureId, b.exposureId),
  )) {
    const directModels = exposure.modelIds.filter(
      (id: string) => nodeById.get(id)?.resource_type === 'model',
    );
    for (const modelId of exposure.modelIds) {
      if (!nodeById.has(modelId) || nodeById.get(modelId)?.resource_type !== 'model') {
        const diagnostic: DbtFreshnessExposureImpactDiagnostic = {
          code: 'unresolved-node',
          exposure_id: exposure.exposureId,
          model_id: modelId,
          node_id: modelId,
          evidenceLevel: 'model_inferred',
        };
        diagnostics.set(JSON.stringify(diagnostic), diagnostic);
      }
    }
    if (!directModels.length) continue;
    const lineage = projectDbtModelLineage({
      nodes: input.nodes,
      sources: input.head.sources,
      changedModelIds: [...directModels].sort(),
    });
    const reachableSources = new Set(lineage.paths.map((path) => path.source_id));
    for (const diagnostic of lineage.diagnostics) {
      const projected = {
        ...diagnostic,
        exposure_id: exposure.exposureId,
        evidenceLevel: 'model_inferred' as const,
      };
      diagnostics.set(JSON.stringify(projected), projected);
    }
    for (const finding of freshness.findings) {
      if (!reachableSources.has(finding.source_id)) continue;
      const path = lineage.paths
        .filter((candidate) => candidate.source_id === finding.source_id)
        .map((candidate) => [exposure.exposureId, ...candidate.node_ids]);
      path.sort(comparePath);
      const impact: DbtFreshnessExposureImpact = {
        exposure_id: exposure.exposureId,
        source_id: finding.source_id,
        field: finding.field,
        code: finding.code,
        base_minutes: finding.base_minutes,
        head_minutes: finding.head_minutes,
        node_ids: path[0]!,
        evidenceLevel: 'model_inferred',
      };
      impacts.set(`${impact.exposure_id}\0${impact.source_id}\0${impact.field}`, impact);
    }
    for (const diagnostic of freshness.diagnostics) {
      if (!reachableSources.has(diagnostic.source_id)) continue;
      const projected: DbtFreshnessExposureImpactDiagnostic = {
        ...diagnostic,
        exposure_id: exposure.exposureId,
      };
      diagnostics.set(JSON.stringify(projected), projected);
    }
  }
  const sortedImpacts = [...impacts.values()].sort(
    (a, b) =>
      compareId(a.exposure_id, b.exposure_id) ||
      compareId(a.source_id, b.source_id) ||
      compareId(a.field, b.field),
  );
  const sortedDiagnostics = [...diagnostics.values()].sort(
    (a, b) =>
      compareId(a.exposure_id, b.exposure_id) ||
      compareId(a.code, b.code) ||
      compareId(
        'node_id' in a ? a.node_id : 'source_id' in a ? a.source_id : (a.node_id ?? ''),
        'node_id' in b ? b.node_id : 'source_id' in b ? b.source_id : (b.node_id ?? ''),
      ),
  );
  return {
    validatorVersion: DBT_FRESHNESS_EXPOSURE_IMPACT_VERSION,
    evidenceLevel: 'model_inferred',
    impacts: sortedImpacts,
    diagnostics: sortedDiagnostics,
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
