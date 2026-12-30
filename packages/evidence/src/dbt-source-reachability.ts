import {
  projectDbtModelLineage,
  type DbtLineageDiagnostic,
  type DbtManifestNode,
  type DbtManifestSource,
} from './dbt-model-lineage.js';

export const DBT_SOURCE_REACHABILITY_VERSION = '1.0.0';

export interface DbtSourceReachabilityManifest {
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
}

export interface DbtSourceReachabilityRelationship {
  readonly model_id: string;
  readonly source_id: string;
  readonly node_ids: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSourceReachabilityDiagnostic extends DbtLineageDiagnostic {
  readonly side: 'base' | 'head';
}

/** Compare manifest graph reachability only; this does not parse SQL or execute dbt. */
export function compareDbtSourceReachability(input: {
  readonly base: DbtSourceReachabilityManifest;
  readonly head: DbtSourceReachabilityManifest;
}): {
  readonly validatorVersion: typeof DBT_SOURCE_REACHABILITY_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly addedRelationships: readonly DbtSourceReachabilityRelationship[];
  readonly sourceDeclarationChanges: {
    readonly added: readonly string[];
    readonly removed: readonly string[];
  };
  readonly diagnostics: readonly DbtSourceReachabilityDiagnostic[];
} {
  if (!input || typeof input !== 'object' || !input.base || !input.head)
    throw new Error('invalid dbt manifest input');

  const invalid = () => new Error('invalid dbt manifest input');
  const validEnvelope = (manifest: DbtSourceReachabilityManifest) =>
    manifest &&
    typeof manifest === 'object' &&
    Array.isArray(manifest.nodes) &&
    Array.isArray(manifest.sources) &&
    manifest.nodes.every((node) => node && typeof node === 'object') &&
    manifest.sources.every((source) => source && typeof source === 'object');
  if (!validEnvelope(input.base) || !validEnvelope(input.head)) throw invalid();

  const project = (manifest: DbtSourceReachabilityManifest) =>
    projectDbtModelLineage({
      nodes: manifest.nodes,
      sources: manifest.sources,
      changedModelIds: manifest.nodes
        .filter((node) => node.resource_type === 'model')
        .map((node) => node.unique_id),
    });
  const base = project(input.base);
  const head = project(input.head);
  const baseModels = new Set(
    input.base.nodes.filter((node) => node.resource_type === 'model').map((node) => node.unique_id),
  );
  const headModels = new Set(
    input.head.nodes.filter((node) => node.resource_type === 'model').map((node) => node.unique_id),
  );
  const baseSources = new Set(input.base.sources.map((source) => source.unique_id));
  const headSources = new Set(input.head.sources.map((source) => source.unique_id));
  const sharedSources = new Set([...baseSources].filter((id) => headSources.has(id)));
  const survivingModels = new Set([...baseModels].filter((id) => headModels.has(id)));
  const uncertainModels = new Set<string>();
  const diagnostics: DbtSourceReachabilityDiagnostic[] = [];
  for (const [side, result] of [
    ['base', base],
    ['head', head],
  ] as const) {
    for (const diagnostic of result.diagnostics) {
      if (survivingModels.has(diagnostic.model_id)) uncertainModels.add(diagnostic.model_id);
      diagnostics.push({ side, ...diagnostic });
    }
  }
  const before = new Set(
    base.paths
      .filter((path) => survivingModels.has(path.model_id) && sharedSources.has(path.source_id))
      .map((path) => `${path.model_id}\u0000${path.source_id}`),
  );
  const witnesses = new Map<string, DbtSourceReachabilityRelationship>();
  for (const path of head.paths) {
    if (
      !survivingModels.has(path.model_id) ||
      !sharedSources.has(path.source_id) ||
      uncertainModels.has(path.model_id)
    )
      continue;
    const key = `${path.model_id}\u0000${path.source_id}`;
    if (before.has(key)) continue;
    const candidate: DbtSourceReachabilityRelationship = {
      model_id: path.model_id,
      source_id: path.source_id,
      node_ids: path.node_ids,
      evidenceLevel: 'model_inferred',
    };
    const current = witnesses.get(key);
    if (!current || comparePath(candidate.node_ids, current.node_ids) < 0)
      witnesses.set(key, candidate);
  }
  const addedRelationships = [...witnesses.values()].sort(
    (a, b) => compareId(a.model_id, b.model_id) || compareId(a.source_id, b.source_id),
  );
  return {
    validatorVersion: DBT_SOURCE_REACHABILITY_VERSION,
    evidenceLevel: 'model_inferred',
    addedRelationships,
    sourceDeclarationChanges: {
      added: [...headSources].filter((id) => !baseSources.has(id)).sort(),
      removed: [...baseSources].filter((id) => !headSources.has(id)).sort(),
    },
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
