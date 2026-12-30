import {
  projectDbtModelLineage,
  type DbtLineageDiagnostic,
  type DbtManifestNode,
  type DbtManifestSource,
} from './dbt-model-lineage.js';

export const DBT_ORPHANED_SOURCES_VERSION = '1.0.0';
const CLASSIFICATION_LIMIT = 5000;
const CLASSIFICATION_LENGTH_LIMIT = 128;
const PRIOR_PATH_LIMIT = 128;

export interface DbtOrphanedSourcesManifest {
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
}

export interface DbtSourceClassification {
  readonly sourceId: string;
  readonly classification: string;
}

export interface DbtOrphanedSourceRegression {
  readonly source_id: string;
  readonly cause: 'cohort-lost' | 'dependency-changed';
  readonly prior_model_id: string;
  readonly prior_path: readonly string[];
  readonly prior_path_truncated: boolean;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtOrphanedSourcesDiagnostic extends DbtLineageDiagnostic {
  readonly side: 'before' | 'after';
}

/** Compare classified source reachability for a declared model cohort using decoded manifests only. */
export function compareDbtOrphanedSources(input: {
  readonly before: DbtOrphanedSourcesManifest;
  readonly after: DbtOrphanedSourcesManifest;
  readonly inScopeModelIds: readonly string[];
  readonly classifications: readonly DbtSourceClassification[];
}): {
  readonly validatorVersion: typeof DBT_ORPHANED_SOURCES_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly regressions: readonly DbtOrphanedSourceRegression[];
  readonly diagnostics: readonly DbtOrphanedSourcesDiagnostic[];
} {
  const invalid = () => new Error('invalid dbt orphaned sources input');
  const idOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.inScopeModelIds) ||
    input.inScopeModelIds.length === 0 ||
    input.inScopeModelIds.length > 5000 ||
    !Array.isArray(input.classifications) ||
    input.classifications.length > CLASSIFICATION_LIMIT
  )
    throw invalid();

  const validateManifest = (manifest: DbtOrphanedSourcesManifest): void => {
    if (
      !manifest ||
      typeof manifest !== 'object' ||
      !Array.isArray(manifest.nodes) ||
      !Array.isArray(manifest.sources)
    )
      throw invalid();
  };
  validateManifest(input.before);
  validateManifest(input.after);

  const cohort = new Set<string>();
  for (const modelId of input.inScopeModelIds) {
    if (!idOk(modelId) || cohort.has(modelId)) throw invalid();
    cohort.add(modelId);
  }
  const beforeModelIds = new Set(
    input.before.nodes
      .filter((node) => node?.resource_type === 'model')
      .map((node) => node.unique_id),
  );
  if ([...cohort].some((id) => !beforeModelIds.has(id))) throw invalid();

  const beforeSourceIds = new Set(input.before.sources.map((source) => source?.unique_id));
  const classified = new Set<string>();
  for (const record of input.classifications) {
    if (
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      !idOk(record.sourceId) ||
      typeof record.classification !== 'string' ||
      record.classification.length === 0 ||
      record.classification.length > CLASSIFICATION_LENGTH_LIMIT ||
      hasControlCharacter(record.classification) ||
      classified.has(record.sourceId) ||
      !beforeSourceIds.has(record.sourceId)
    )
      throw invalid();
    classified.add(record.sourceId);
  }

  const afterModelIds = new Set(
    input.after.nodes
      .filter((node) => node?.resource_type === 'model')
      .map((node) => node.unique_id),
  );
  const retainedModelIds = [...cohort].filter((id) => afterModelIds.has(id));
  const before = projectDbtModelLineage({
    nodes: input.before.nodes,
    sources: input.before.sources,
    changedModelIds: [...cohort],
  });
  const after = projectDbtModelLineage({
    nodes: input.after.nodes,
    sources: input.after.sources,
    changedModelIds: retainedModelIds,
  });
  const diagnostics: DbtOrphanedSourcesDiagnostic[] = [
    ...before.diagnostics.map((diagnostic) => ({ ...diagnostic, side: 'before' as const })),
    ...after.diagnostics.map((diagnostic) => ({ ...diagnostic, side: 'after' as const })),
  ];
  const traversalComplete = diagnostics.length === 0;
  const beforePaths = new Map<string, { modelId: string; path: readonly string[] }>();
  for (const path of before.paths) {
    if (!classified.has(path.source_id)) continue;
    const current = beforePaths.get(path.source_id);
    if (!current || comparePath(path.node_ids, current.path) < 0)
      beforePaths.set(path.source_id, { modelId: path.model_id, path: path.node_ids });
  }
  const afterSources = new Set(input.after.sources.map((source) => source.unique_id));
  const afterReachable = new Set(
    after.paths.filter((path) => classified.has(path.source_id)).map((path) => path.source_id),
  );
  const regressions: DbtOrphanedSourceRegression[] = [];
  if (traversalComplete) {
    for (const [sourceId, prior] of beforePaths) {
      if (!afterSources.has(sourceId) || afterReachable.has(sourceId)) continue;
      regressions.push({
        source_id: sourceId,
        cause: retainedModelIds.length === 0 ? 'cohort-lost' : 'dependency-changed',
        prior_model_id: prior.modelId,
        prior_path: prior.path.slice(0, PRIOR_PATH_LIMIT),
        prior_path_truncated: prior.path.length > PRIOR_PATH_LIMIT,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  regressions.sort((a, b) => compareId(a.source_id, b.source_id));
  return {
    validatorVersion: DBT_ORPHANED_SOURCES_VERSION,
    evidenceLevel: 'model_inferred',
    regressions,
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

function hasControlCharacter(value: string): boolean {
  return [...value].some((character) => {
    const code = character.codePointAt(0)!;
    return code <= 0x1f || code === 0x7f;
  });
}
