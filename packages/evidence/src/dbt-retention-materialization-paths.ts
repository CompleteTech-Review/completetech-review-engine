import {
  projectDbtModelLineage,
  type DbtManifestNode,
  type DbtManifestSource,
} from './dbt-model-lineage.js';

const RECORD_LIMIT = 5000;
const ENTRY_LIMIT = 20000;

export interface DbtMaterializationObservation {
  readonly inventoryId: string;
  readonly modelId: string;
  readonly before: string;
  readonly after: string;
}

export interface DbtRetentionSourceClassification {
  readonly inventoryId: string;
  readonly sourceId: string;
  readonly classificationIds: readonly string[];
}

export interface DbtRetentionMaterializationWitness {
  readonly changedModelId: string;
  readonly intermediateModelId: string;
  readonly sourceId: string;
  readonly nodeIds: readonly string[];
  readonly classificationIds: readonly string[];
  readonly classificationInventoryId: string;
  readonly evidenceLevel: 'model_inferred';
}

/** Finds classified source paths that pass through models explicitly observed as persistent. */
export function projectDbtRetentionMaterializationPaths(input: {
  readonly inventoryId: string;
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
  readonly changedModelIds: readonly string[];
  readonly materializations: readonly DbtMaterializationObservation[];
  readonly sourceClassifications: readonly DbtRetentionSourceClassification[];
}): {
  readonly inventoryId: string;
  readonly evidenceLevel: 'model_inferred';
  readonly witnesses: readonly DbtRetentionMaterializationWitness[];
  readonly diagnostics: ReturnType<typeof projectDbtModelLineage>['diagnostics'];
} {
  const invalid = () => new Error('invalid dbt retention materialization paths input');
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
    !Array.isArray(input.sources) ||
    !Array.isArray(input.changedModelIds) ||
    !Array.isArray(input.materializations) ||
    !Array.isArray(input.sourceClassifications) ||
    input.materializations.length + input.sourceClassifications.length > RECORD_LIMIT
  )
    throw invalid();

  const persistent = new Set<string>();
  const seenMaterializations = new Set<string>();
  for (const observation of input.materializations) {
    if (
      !observation ||
      typeof observation !== 'object' ||
      Array.isArray(observation) ||
      observation.inventoryId !== input.inventoryId ||
      !idOk(observation.modelId) ||
      !['ephemeral', 'table', 'incremental', 'view'].includes(observation.before) ||
      !['ephemeral', 'table', 'incremental', 'view'].includes(observation.after) ||
      seenMaterializations.has(observation.modelId)
    )
      throw invalid();
    seenMaterializations.add(observation.modelId);
    if (
      observation.before === 'ephemeral' &&
      (observation.after === 'table' || observation.after === 'incremental')
    )
      persistent.add(observation.modelId);
  }
  const classifications = new Map<string, readonly string[]>();
  let entryCount = 0;
  for (const record of input.sourceClassifications) {
    if (
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      record.inventoryId !== input.inventoryId ||
      !idOk(record.sourceId) ||
      !Array.isArray(record.classificationIds) ||
      classifications.has(record.sourceId)
    )
      throw invalid();
    const seen = new Set<string>();
    for (const classificationId of record.classificationIds) {
      if (!idOk(classificationId) || seen.has(classificationId) || ++entryCount > ENTRY_LIMIT)
        throw invalid();
      seen.add(classificationId);
    }
    classifications.set(record.sourceId, [...seen].sort(compareId));
  }
  if (input.changedModelIds.length + input.nodes.length + input.sources.length > ENTRY_LIMIT)
    throw invalid();
  const lineage = projectDbtModelLineage({
    nodes: input.nodes,
    sources: input.sources,
    changedModelIds: input.changedModelIds,
  });
  const candidates = new Map<string, DbtRetentionMaterializationWitness>();
  for (const path of lineage.paths) {
    if (!classifications.has(path.source_id)) continue;
    for (let index = 1; index < path.node_ids.length - 1; index++) {
      const intermediateModelId = path.node_ids[index]!;
      if (!persistent.has(intermediateModelId)) continue;
      const key = JSON.stringify([path.model_id, intermediateModelId, path.source_id]);
      const witness: DbtRetentionMaterializationWitness = {
        changedModelId: path.model_id,
        intermediateModelId,
        sourceId: path.source_id,
        nodeIds: path.node_ids,
        classificationIds: classifications.get(path.source_id)!,
        classificationInventoryId: input.inventoryId,
        evidenceLevel: 'model_inferred',
      };
      const previous = candidates.get(key);
      if (!previous || compareId(path.node_ids.join('\0'), previous.nodeIds.join('\0')) < 0)
        candidates.set(key, witness);
    }
  }
  const witnesses = [...candidates.values()].sort(
    (a, b) =>
      compareId(a.changedModelId, b.changedModelId) ||
      compareId(a.intermediateModelId, b.intermediateModelId) ||
      compareId(a.sourceId, b.sourceId),
  );
  return {
    inventoryId: input.inventoryId,
    evidenceLevel: 'model_inferred',
    witnesses,
    diagnostics: lineage.diagnostics,
  };
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
