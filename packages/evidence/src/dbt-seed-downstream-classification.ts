import type {
  DbtSeedClassificationFlowManifest,
  DbtSeedColumnClassification,
  DbtSeedColumnLineageEdge,
  DbtSeedFlowExposure,
  DbtSeedFlowNode,
} from './dbt-seed-classification-flow.js';

export const DBT_SEED_DOWNSTREAM_CLASSIFICATION_VERSION = '1.0.0';

const NODE_LIMIT = 5000;
const EXPOSURE_LIMIT = 5000;
const EDGE_LIMIT = 20000;
const CLASSIFICATION_LIMIT = 20000;
const TRAVERSAL_LIMIT = 10000;
const ID_LIMIT = 512;
const COLUMN_LIMIT = 512;

export interface DbtDownstreamColumnClassification {
  readonly column_name: string;
  /** Explicitly extracted classification IDs; an empty array means verified unclassified. */
  readonly classification_ids: readonly string[];
}

export interface DbtDownstreamModelMetadata {
  readonly model_id: string;
  readonly metadata_complete: boolean;
  /** Explicit model-level labels; retained model labels do not classify derived output columns. */
  readonly model_classification_ids?: readonly string[];
  readonly columns: readonly DbtDownstreamColumnClassification[];
}

export interface DbtSeedDownstreamClassificationFinding {
  readonly seed_id: string;
  readonly seed_column_name: string;
  readonly classification_id: string;
  readonly exposure_id: string;
  readonly output_model_id: string;
  readonly output_column_name: string;
  readonly reason: 'classification-lost' | 'new-unclassified-path';
  readonly intermediate_model_ids_with_label: readonly string[];
  readonly witness: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSeedDownstreamClassificationDiagnostic {
  readonly code:
    | 'incomplete-inventory'
    | 'incomplete-column-lineage'
    | 'incomplete-metadata'
    | 'cycle'
    | 'traversal-limit';
  readonly seed_id?: string;
  readonly column_name?: string;
  readonly exposure_id?: string;
  readonly model_id?: string;
  readonly output_model_id?: string;
  readonly output_column_name?: string;
  readonly cycle?: readonly string[];
}

interface ValidatedManifest {
  readonly nodes: Map<string, DbtSeedFlowNode>;
  readonly exposures: Map<string, DbtSeedFlowExposure>;
  readonly edges: Map<string, DbtSeedColumnLineageEdge[]>;
  readonly dependents: Map<string, string[]>;
}

interface ValidatedModelMetadata {
  readonly model_id: string;
  readonly metadata_complete: boolean;
  readonly model_labels: Set<string>;
  readonly columns: Map<string, Set<string>>;
}

interface ReachedTarget {
  readonly output_model_id: string;
  readonly output_column_name: string;
  readonly model_path: readonly string[];
  readonly witness: readonly string[];
}

/**
 * Traces classified seed columns through explicitly resolved, dependency-backed
 * column edges to retained consumer output columns. Does not inspect SQL, read
 * seed data, or infer declassification policy.
 */
export function findDbtSeedDownstreamUnclassifiedOutputs(input: {
  readonly base: DbtSeedClassificationFlowManifest;
  readonly head: DbtSeedClassificationFlowManifest;
  readonly base_classifications: readonly DbtSeedColumnClassification[];
  readonly head_classifications: readonly DbtSeedColumnClassification[];
  readonly base_model_metadata: readonly DbtDownstreamModelMetadata[];
  readonly head_model_metadata: readonly DbtDownstreamModelMetadata[];
}): {
  readonly validatorVersion: typeof DBT_SEED_DOWNSTREAM_CLASSIFICATION_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtSeedDownstreamClassificationFinding[];
  readonly diagnostics: readonly DbtSeedDownstreamClassificationDiagnostic[];
} {
  const invalid = () => new Error('invalid dbt seed downstream classification input');
  const idOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= ID_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  const qualifiedIdOk = (
    value: unknown,
    resourceType: 'seed' | 'model' | 'exposure',
  ): value is string => {
    if (!idOk(value)) return false;
    const parts = value.split('.');
    return parts.length >= 3 && parts[0] === resourceType && parts.every((part) => part.length > 0);
  };
  const labelOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= ID_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  const columnOk = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= COLUMN_LIMIT;

  if (
    !input ||
    typeof input !== 'object' ||
    !input.base ||
    !input.head ||
    !Array.isArray(input.base_classifications) ||
    !Array.isArray(input.head_classifications) ||
    !Array.isArray(input.base_model_metadata) ||
    !Array.isArray(input.head_model_metadata)
  )
    throw invalid();

  const validateManifest = (manifest: DbtSeedClassificationFlowManifest): ValidatedManifest => {
    if (
      !manifest ||
      typeof manifest !== 'object' ||
      typeof manifest.complete !== 'boolean' ||
      !Array.isArray(manifest.nodes) ||
      manifest.nodes.length > NODE_LIMIT ||
      !Array.isArray(manifest.exposures) ||
      manifest.exposures.length > EXPOSURE_LIMIT ||
      !Array.isArray(manifest.column_edges) ||
      manifest.column_edges.length > EDGE_LIMIT
    )
      throw invalid();

    const nodes = new Map<string, DbtSeedFlowNode>();
    const dependents = new Map<string, string[]>();
    let dependencyCount = 0;

    for (const node of manifest.nodes) {
      if (
        !node ||
        typeof node !== 'object' ||
        Array.isArray(node) ||
        (node.resource_type !== 'seed' && node.resource_type !== 'model') ||
        !qualifiedIdOk(node.unique_id, node.resource_type) ||
        nodes.has(node.unique_id)
      )
        throw invalid();
      if (node.depends_on !== undefined) {
        if (
          !node.depends_on ||
          typeof node.depends_on !== 'object' ||
          Array.isArray(node.depends_on)
        )
          throw invalid();
        if (node.depends_on.nodes !== undefined) {
          if (
            !Array.isArray(node.depends_on.nodes) ||
            node.depends_on.nodes.some((id: unknown) => !idOk(id)) ||
            new Set(node.depends_on.nodes).size !== node.depends_on.nodes.length
          )
            throw invalid();
          dependencyCount += node.depends_on.nodes.length;
          if (dependencyCount > EDGE_LIMIT) throw invalid();
        }
      }
      nodes.set(node.unique_id, node);
    }

    for (const node of nodes.values()) {
      for (const depId of node.depends_on?.nodes ?? []) {
        const list = dependents.get(depId) ?? [];
        list.push(node.unique_id);
        dependents.set(depId, list);
      }
    }
    for (const list of dependents.values()) list.sort(compareId);

    const exposures = new Map<string, DbtSeedFlowExposure>();
    let exposureLinkCount = 0;
    for (const exposure of manifest.exposures) {
      if (
        !exposure ||
        typeof exposure !== 'object' ||
        Array.isArray(exposure) ||
        !qualifiedIdOk(exposure.unique_id, 'exposure') ||
        exposures.has(exposure.unique_id) ||
        !Array.isArray(exposure.model_ids) ||
        exposure.model_ids.some(
          (id: unknown) => !idOk(id) || nodes.get(id)?.resource_type !== 'model',
        ) ||
        new Set(exposure.model_ids).size !== exposure.model_ids.length
      )
        throw invalid();
      exposureLinkCount += exposure.model_ids.length;
      if (exposureLinkCount > EDGE_LIMIT) throw invalid();
      exposures.set(exposure.unique_id, exposure);
    }

    const edges = new Map<string, DbtSeedColumnLineageEdge[]>();
    const seenEdges = new Set<string>();
    for (const edge of manifest.column_edges) {
      if (
        !edge ||
        typeof edge !== 'object' ||
        Array.isArray(edge) ||
        !idOk(edge.from_model_id) ||
        !columnOk(edge.from_column_name) ||
        !idOk(edge.to_model_id) ||
        !columnOk(edge.to_column_name) ||
        typeof edge.resolved !== 'boolean'
      )
        throw invalid();
      const from = nodes.get(edge.from_model_id);
      const to = nodes.get(edge.to_model_id);
      if (
        !from ||
        !to ||
        (from.resource_type !== 'seed' && from.resource_type !== 'model') ||
        to.resource_type !== 'model'
      )
        throw invalid();
      // Every supplied column edge must be backed by the corresponding node dependency.
      if (!to.depends_on?.nodes?.includes(edge.from_model_id)) throw invalid();
      if (!edge.resolved) continue;
      const edgeKey = `${edge.from_model_id}\0${edge.from_column_name}\0${edge.to_model_id}\0${edge.to_column_name}`;
      if (seenEdges.has(edgeKey)) continue;
      seenEdges.add(edgeKey);
      const key = coordinate(edge.from_model_id, edge.from_column_name);
      const list = edges.get(key) ?? [];
      list.push(edge);
      edges.set(key, list);
    }
    for (const list of edges.values())
      list.sort(
        (a, b) =>
          compareId(a.to_model_id, b.to_model_id) || compareId(a.to_column_name, b.to_column_name),
      );

    return { nodes, exposures, edges, dependents };
  };

  const base = validateManifest(input.base);
  const head = validateManifest(input.head);

  let seedClassificationCount = 0;
  const validateSeedClassifications = (
    items: readonly DbtSeedColumnClassification[],
    manifest: ValidatedManifest,
  ) => {
    const result = new Map<string, Set<string>>();
    for (const item of items) {
      if (
        !item ||
        typeof item !== 'object' ||
        Array.isArray(item) ||
        !qualifiedIdOk(item.seed_id, 'seed') ||
        !columnOk(item.column_name) ||
        !labelOk(item.classification_id) ||
        manifest.nodes.get(item.seed_id)?.resource_type !== 'seed'
      )
        throw invalid();
      if (++seedClassificationCount > CLASSIFICATION_LIMIT) throw invalid();
      const key = coordinate(item.seed_id, item.column_name);
      const ids = result.get(key) ?? new Set<string>();
      ids.add(item.classification_id);
      result.set(key, ids);
    }
    return result;
  };

  const baseLabels = validateSeedClassifications(input.base_classifications, base);
  const headLabels = validateSeedClassifications(input.head_classifications, head);

  let modelColumnCount = 0;
  let modelLabelCount = 0;
  const validateModelMetadata = (
    records: readonly DbtDownstreamModelMetadata[],
    manifest: ValidatedManifest,
  ) => {
    const map = new Map<string, ValidatedModelMetadata>();
    for (const record of records) {
      if (
        !record ||
        typeof record !== 'object' ||
        Array.isArray(record) ||
        !qualifiedIdOk(record.model_id, 'model') ||
        manifest.nodes.get(record.model_id)?.resource_type !== 'model' ||
        map.has(record.model_id) ||
        typeof record.metadata_complete !== 'boolean' ||
        !Array.isArray(record.columns)
      )
        throw invalid();

      const modelLabels = new Set<string>();
      if (record.model_classification_ids !== undefined) {
        if (!Array.isArray(record.model_classification_ids)) throw invalid();
        for (const label of record.model_classification_ids) {
          if (!labelOk(label)) throw invalid();
          if (++modelLabelCount > CLASSIFICATION_LIMIT * 2) throw invalid();
          modelLabels.add(label);
        }
      }

      const columns = new Map<string, Set<string>>();
      for (const col of record.columns) {
        if (
          !col ||
          typeof col !== 'object' ||
          Array.isArray(col) ||
          !columnOk(col.column_name) ||
          columns.has(col.column_name) ||
          !Array.isArray(col.classification_ids)
        )
          throw invalid();
        if (++modelColumnCount > EDGE_LIMIT * 2) throw invalid();
        const colLabels = new Set<string>();
        for (const label of col.classification_ids) {
          if (!labelOk(label)) throw invalid();
          if (++modelLabelCount > CLASSIFICATION_LIMIT * 2) throw invalid();
          colLabels.add(label);
        }
        columns.set(col.column_name, colLabels);
      }

      map.set(record.model_id, {
        model_id: record.model_id,
        metadata_complete: record.metadata_complete,
        model_labels: modelLabels,
        columns,
      });
    }
    return map;
  };

  const baseMetadata = validateModelMetadata(input.base_model_metadata, base);
  const headMetadata = validateModelMetadata(input.head_model_metadata, head);

  const diagnostics: DbtSeedDownstreamClassificationDiagnostic[] = [];
  if (!input.base.complete) diagnostics.push({ code: 'incomplete-inventory' });
  if (!input.head.complete) diagnostics.push({ code: 'incomplete-inventory' });
  if (!input.base.complete || !input.head.complete)
    return {
      validatorVersion: DBT_SEED_DOWNSTREAM_CLASSIFICATION_VERSION,
      evidenceLevel: 'model_inferred',
      findings: [],
      diagnostics,
    };

  const retainedExposures = new Map<string, string[]>();
  for (const [exposureId, headExposure] of [...head.exposures].sort(([a], [b]) =>
    compareId(a, b),
  )) {
    const baseExposure = base.exposures.get(exposureId);
    if (!baseExposure) continue;
    const baseModels = new Set(baseExposure.model_ids);
    const retainedModels = headExposure.model_ids
      .filter((id) => baseModels.has(id))
      .sort(compareId);
    if (retainedModels.length) retainedExposures.set(exposureId, retainedModels);
  }

  const retainedOutputModels = new Set<string>();
  const modelToExposures = new Map<string, string[]>();
  for (const [exposureId, modelIds] of retainedExposures) {
    for (const modelId of modelIds) {
      retainedOutputModels.add(modelId);
      const list = modelToExposures.get(modelId) ?? [];
      list.push(exposureId);
      modelToExposures.set(modelId, list);
    }
  }
  for (const list of modelToExposures.values()) list.sort(compareId);

  const retainedSeedIds = [...head.nodes]
    .filter(
      ([id, node]) => node.resource_type === 'seed' && base.nodes.get(id)?.resource_type === 'seed',
    )
    .map(([id]) => id)
    .sort(compareId);

  const findings: DbtSeedDownstreamClassificationFinding[] = [];
  const diagnosticMap = new Map<string, DbtSeedDownstreamClassificationDiagnostic>();
  const pushDiagnostic = (diag: DbtSeedDownstreamClassificationDiagnostic) => {
    const key = JSON.stringify(diag);
    if (!diagnosticMap.has(key)) diagnosticMap.set(key, diag);
  };

  for (const seedId of retainedSeedIds) {
    const columns = [...headLabels.keys()]
      .filter((key) => key.startsWith(`${seedId}\0`))
      .map((key) => key.slice(seedId.length + 1))
      .sort(compareId);

    for (const seedColumn of columns) {
      const seedKey = coordinate(seedId, seedColumn);
      const classificationIds = [...(headLabels.get(seedKey) ?? [])].sort(compareId);
      if (!classificationIds.length) continue;

      const headTraversal = traceDownstreamColumns(head, seedId, seedColumn, retainedOutputModels);
      for (const diag of headTraversal.diagnostics) pushDiagnostic(diag);

      const reachedExposureIds = new Set<string>();
      for (const target of headTraversal.targets) {
        for (const exposureId of modelToExposures.get(target.output_model_id) ?? []) {
          reachedExposureIds.add(exposureId);
        }
      }

      for (const [exposureId, exposureModelIds] of retainedExposures) {
        if (!reachedExposureIds.has(exposureId)) {
          if (hasModelRoute(head, seedId, exposureModelIds)) {
            pushDiagnostic({
              code: 'incomplete-column-lineage',
              seed_id: seedId,
              column_name: seedColumn,
              exposure_id: exposureId,
            });
          }
        }
      }

      const baseReachableKeys = new Set<string>();
      if (baseLabels.has(seedKey)) {
        const baseTraversal = traceDownstreamColumns(
          base,
          seedId,
          seedColumn,
          retainedOutputModels,
        );
        for (const target of baseTraversal.targets) {
          baseReachableKeys.add(coordinate(target.output_model_id, target.output_column_name));
        }
      }

      for (const target of headTraversal.targets) {
        const exposureIds = modelToExposures.get(target.output_model_id) ?? [];
        const headPathIncomplete = target.model_path.some(
          (modelId) => !headMetadata.get(modelId)?.metadata_complete,
        );
        const headOutputMeta = headMetadata.get(target.output_model_id);
        const headOutputLabels = headOutputMeta?.columns.get(target.output_column_name);
        const baseOutputMeta = baseMetadata.get(target.output_model_id);
        const baseOutputLabels = baseOutputMeta?.columns.get(target.output_column_name);

        const metadataMissing =
          headPathIncomplete ||
          !headOutputMeta?.metadata_complete ||
          headOutputLabels === undefined ||
          !baseOutputMeta?.metadata_complete;

        if (metadataMissing) {
          for (const exposureId of exposureIds) {
            pushDiagnostic({
              code: 'incomplete-metadata',
              seed_id: seedId,
              column_name: seedColumn,
              exposure_id: exposureId,
              output_model_id: target.output_model_id,
              output_column_name: target.output_column_name,
            });
          }
          continue;
        }

        const baseTargetKey = coordinate(target.output_model_id, target.output_column_name);
        const intermediateModels = target.model_path.slice(0, -1);

        for (const classificationId of classificationIds) {
          if (headOutputLabels.has(classificationId)) continue;

          const wasClassifiedInBase = baseOutputLabels?.has(classificationId) ?? false;
          const hadBasePathWithLabel =
            (baseLabels.get(seedKey)?.has(classificationId) ?? false) &&
            baseReachableKeys.has(baseTargetKey);

          let reason: 'classification-lost' | 'new-unclassified-path' | undefined;
          if (wasClassifiedInBase) reason = 'classification-lost';
          else if (!hadBasePathWithLabel) reason = 'new-unclassified-path';

          if (!reason) continue;

          const intermediateWithLabel = [...new Set(intermediateModels)]
            .filter((modelId) => headMetadata.get(modelId)?.model_labels.has(classificationId))
            .sort(compareId);

          for (const exposureId of exposureIds) {
            findings.push({
              seed_id: seedId,
              seed_column_name: seedColumn,
              classification_id: classificationId,
              exposure_id: exposureId,
              output_model_id: target.output_model_id,
              output_column_name: target.output_column_name,
              reason,
              intermediate_model_ids_with_label: intermediateWithLabel,
              witness: [...target.witness, exposureId],
              evidenceLevel: 'model_inferred',
            });
          }
        }
      }
    }
  }

  findings.sort(
    (a, b) =>
      compareId(a.seed_id, b.seed_id) ||
      compareId(a.seed_column_name, b.seed_column_name) ||
      compareId(a.classification_id, b.classification_id) ||
      compareId(a.exposure_id, b.exposure_id) ||
      compareId(a.output_model_id, b.output_model_id) ||
      compareId(a.output_column_name, b.output_column_name),
  );

  const sortedDiagnostics = [...diagnostics, ...diagnosticMap.values()].sort(
    (a, b) =>
      compareId(a.seed_id ?? '', b.seed_id ?? '') ||
      compareId(a.column_name ?? '', b.column_name ?? '') ||
      compareId(a.exposure_id ?? '', b.exposure_id ?? '') ||
      compareId(a.output_model_id ?? '', b.output_model_id ?? '') ||
      compareId(a.output_column_name ?? '', b.output_column_name ?? '') ||
      compareId(a.model_id ?? '', b.model_id ?? '') ||
      compareId(a.code, b.code),
  );

  return {
    validatorVersion: DBT_SEED_DOWNSTREAM_CLASSIFICATION_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics: sortedDiagnostics,
  };
}

function traceDownstreamColumns(
  manifest: ValidatedManifest,
  seedId: string,
  seedColumn: string,
  targetModelIds: ReadonlySet<string>,
): {
  readonly targets: readonly ReachedTarget[];
  readonly diagnostics: readonly DbtSeedDownstreamClassificationDiagnostic[];
} {
  const startCoord = coordinate(seedId, seedColumn);
  const queue: {
    coord: string;
    modelPath: string[];
    witness: string[];
  }[] = [
    {
      coord: startCoord,
      modelPath: [],
      witness: [`${seedId}.${seedColumn}`],
    },
  ];
  const visited = new Set<string>();
  const targets: ReachedTarget[] = [];
  const diagnostics: DbtSeedDownstreamClassificationDiagnostic[] = [];
  let steps = 0;

  for (let cursor = 0; cursor < queue.length; cursor++) {
    const current = queue[cursor]!;
    if (visited.has(current.coord)) continue;
    if (++steps > TRAVERSAL_LIMIT) {
      diagnostics.push({
        code: 'traversal-limit',
        seed_id: seedId,
        column_name: seedColumn,
      });
      break;
    }
    visited.add(current.coord);

    const [modelId, colName] = splitCoordinate(current.coord);
    if (current.modelPath.length > 0 && targetModelIds.has(modelId)) {
      targets.push({
        output_model_id: modelId,
        output_column_name: colName,
        model_path: current.modelPath,
        witness: current.witness,
      });
    }

    for (const edge of manifest.edges.get(current.coord) ?? []) {
      const nextCoord = coordinate(edge.to_model_id, edge.to_column_name);
      if (!visited.has(nextCoord)) {
        queue.push({
          coord: nextCoord,
          modelPath: [...current.modelPath, edge.to_model_id],
          witness: [...current.witness, `${edge.to_model_id}.${edge.to_column_name}`],
        });
      }
    }
  }

  // Iterative 3-color DFS detects cycles cleanly (including cycles nested inside diamonds).
  const color = new Map<string, 1 | 2>();
  const reportedCycles = new Set<string>();
  const activeRoute: string[] = [];
  const dfsStack: { coord: string; edgeIndex: number }[] = [{ coord: startCoord, edgeIndex: 0 }];
  color.set(startCoord, 1);
  activeRoute.push(startCoord);
  let cycleSteps = 0;
  while (dfsStack.length > 0) {
    if (++cycleSteps > TRAVERSAL_LIMIT) {
      diagnostics.push({
        code: 'traversal-limit',
        seed_id: seedId,
        column_name: seedColumn,
      });
      break;
    }
    const frame = dfsStack[dfsStack.length - 1]!;
    const outgoing = manifest.edges.get(frame.coord) ?? [];
    if (frame.edgeIndex >= outgoing.length) {
      color.set(frame.coord, 2);
      activeRoute.pop();
      dfsStack.pop();
      continue;
    }
    const edge = outgoing[frame.edgeIndex++]!;
    const nextCoord = coordinate(edge.to_model_id, edge.to_column_name);
    const nextColor = color.get(nextCoord);
    if (nextColor === 1) {
      const cycleAt = activeRoute.indexOf(nextCoord);
      const cycle = [
        ...activeRoute.slice(cycleAt).map((item) => {
          const [m, c] = splitCoordinate(item);
          return `${m}.${c}`;
        }),
        `${edge.to_model_id}.${edge.to_column_name}`,
      ];
      const key = [...new Set(cycle)].sort(compareId).join('|');
      if (!reportedCycles.has(key)) {
        reportedCycles.add(key);
        diagnostics.push({
          code: 'cycle',
          seed_id: seedId,
          column_name: seedColumn,
          model_id: edge.to_model_id,
          cycle,
        });
      }
    } else if (nextColor === undefined) {
      color.set(nextCoord, 1);
      activeRoute.push(nextCoord);
      dfsStack.push({ coord: nextCoord, edgeIndex: 0 });
    }
  }

  targets.sort(
    (a, b) =>
      compareId(a.output_model_id, b.output_model_id) ||
      compareId(a.output_column_name, b.output_column_name),
  );

  return { targets, diagnostics };
}

function hasModelRoute(
  manifest: ValidatedManifest,
  seedId: string,
  exposureModelIds: readonly string[],
): boolean {
  const targets = new Set(exposureModelIds);
  const pending = [seedId];
  const visited = new Set<string>();
  let steps = 0;
  while (pending.length) {
    if (++steps > TRAVERSAL_LIMIT) return false;
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    if (targets.has(id)) return true;
    for (const nextId of manifest.dependents.get(id) ?? []) {
      if (!visited.has(nextId)) pending.push(nextId);
    }
  }
  return false;
}

function coordinate(modelId: string, columnName: string): string {
  return `${modelId}\0${columnName}`;
}

function splitCoordinate(value: string): [string, string] {
  const index = value.indexOf('\0');
  return [value.slice(0, index), value.slice(index + 1)];
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
