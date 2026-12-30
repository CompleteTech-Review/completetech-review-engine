import { compareDbtSourceFreshness, type DbtSourceFreshnessManifest } from './dbt-source-freshness.js';
import {
  projectDbtModelLineage,
  type DbtManifestNode,
  type DbtManifestSource,
} from './dbt-model-lineage.js';

export const DBT_SOURCE_FRESHNESS_COVERAGE_VERSION = '1.0.0';

export interface DbtSourceFreshnessCoverageManifest extends DbtSourceFreshnessManifest {
  readonly nodes: readonly DbtManifestNode[];
}

export interface DbtSourceFreshnessCoverageFinding {
  readonly model_id: string;
  readonly source_id: string;
  readonly node_ids: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

/** Reports retained model/source pairs that remain reachable after all resolved freshness thresholds are removed. */
export function compareDbtSourceFreshnessCoverage(input: {
  readonly base: DbtSourceFreshnessCoverageManifest;
  readonly head: DbtSourceFreshnessCoverageManifest;
}): {
  readonly validatorVersion: typeof DBT_SOURCE_FRESHNESS_COVERAGE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtSourceFreshnessCoverageFinding[];
} {
  if (!input || typeof input !== 'object' || !input.base || !input.head) {
    throw new Error('invalid dbt source freshness coverage input');
  }

  // Reuse both existing validators so identity, source, node, edge, and traversal limits match them.
  const freshness = compareDbtSourceFreshness({ base: input.base, head: input.head });
  const baseModels = input.base.nodes.filter((node) => node.resource_type === 'model');
  const headModels = input.head.nodes.filter((node) => node.resource_type === 'model');
  const baseLineage = projectDbtModelLineage({
    nodes: input.base.nodes,
    sources: input.base.sources as readonly DbtManifestSource[],
    changedModelIds: baseModels.map((node) => node.unique_id),
  });
  const headLineage = projectDbtModelLineage({
    nodes: input.head.nodes,
    sources: input.head.sources as readonly DbtManifestSource[],
    changedModelIds: headModels.map((node) => node.unique_id),
  });
  const baseModelIds = new Set(baseModels.map((node) => node.unique_id));
  const headModelIds = new Set(headModels.map((node) => node.unique_id));
  const sharedModels = new Set([...baseModelIds].filter((id) => headModelIds.has(id)));
  const uncertainModels = new Set<string>();
  for (const diagnostic of [...baseLineage.diagnostics, ...headLineage.diagnostics]) {
    if (sharedModels.has(diagnostic.model_id)) uncertainModels.add(diagnostic.model_id);
  }
  // Validate source inventories on both sides, including duplicate and ambiguous identities.
  const baseSourceIds = new Set(input.base.sources.map((source) => source.unique_id));
  const headSourceIds = new Set(input.head.sources.map((source) => source.unique_id));
  const sharedSources = new Set([...baseSourceIds].filter((id) => headSourceIds.has(id)));
  const baseCoverage = new Map<string, { active: boolean; complete: boolean }>();
  const headCoverage = new Map<string, { active: boolean; complete: boolean }>();
  for (const record of input.base.sources) {
    const value = record.freshness;
    baseCoverage.set(record.unique_id, {
      active:
        value != null &&
        (value.warn_after != null || value.error_after != null),
      complete: record.freshness_resolved !== false && value !== undefined,
    });
  }
  for (const record of input.head.sources) {
    const value = record.freshness;
    headCoverage.set(record.unique_id, {
      active:
        value != null &&
        (value.warn_after != null || value.error_after != null),
      complete: record.freshness_resolved !== false && value !== undefined,
    });
  }
  const freshnessUnknown = new Set(freshness.diagnostics.map((diagnostic) => diagnostic.source_id));
  const basePairs = new Set(
    baseLineage.paths.map((path) => `${path.model_id}\u0000${path.source_id}`),
  );
  const witnesses = new Map<string, DbtSourceFreshnessCoverageFinding>();
  for (const path of headLineage.paths) {
    const key = `${path.model_id}\u0000${path.source_id}`;
    if (
      !sharedModels.has(path.model_id) ||
      uncertainModels.has(path.model_id) ||
      !sharedSources.has(path.source_id) ||
      !basePairs.has(key) ||
      freshnessUnknown.has(path.source_id)
    ) continue;
    const before = baseCoverage.get(path.source_id);
    const after = headCoverage.get(path.source_id);
    if (!before?.complete || !before.active || !after?.complete || after.active) continue;
    const candidate: DbtSourceFreshnessCoverageFinding = {
      model_id: path.model_id,
      source_id: path.source_id,
      node_ids: path.node_ids,
      evidenceLevel: 'model_inferred',
    };
    const current = witnesses.get(key);
    if (!current || comparePath(candidate.node_ids, current.node_ids) < 0) witnesses.set(key, candidate);
  }
  return {
    validatorVersion: DBT_SOURCE_FRESHNESS_COVERAGE_VERSION,
    evidenceLevel: 'model_inferred',
    findings: [...witnesses.values()].sort(
      (a, b) => compareId(a.model_id, b.model_id) || compareId(a.source_id, b.source_id),
    ),
  };
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  if (a.length !== b.length) return a.length - b.length;
  for (let index = 0; index < a.length; index++) {
    const compared = compareId(a[index]!, b[index]!);
    if (compared !== 0) return compared;
  }
  return 0;
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
