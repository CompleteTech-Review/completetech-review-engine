import type { DbtNormalizedExposure } from './dbt-exposure-classification.js';
import type { DbtManifestNode, DbtManifestSource } from './dbt-model-lineage.js';

const EXPOSURE_LIMIT = 5000;
const NODE_LIMIT = 5000;
const RECORD_LIMIT = 5000;
const EDGE_LIMIT = 20000;
const ENTRY_LIMIT = 20000;
const TRAVERSAL_LIMIT = 10000;

export type DbtMaterializationKind = 'ephemeral' | 'view' | 'table' | 'incremental';

export interface DbtExposureRetentionMaterialization {
  readonly inventoryId: string;
  readonly modelId: string;
  readonly kind: DbtMaterializationKind;
  /** Explicit caller-supplied retention duration in days; null/undefined means unknown. */
  readonly retentionDays?: number | null;
}

export interface DbtSourceRetentionRequirement {
  readonly inventoryId: string;
  readonly sourceId: string;
  readonly classificationIds: readonly string[];
  /** Explicit caller-supplied maximum retention in days; null/undefined means unknown. */
  readonly maxRetentionDays?: number | null;
}

export interface DbtExposureRetentionBaseline {
  readonly inventoryId: string;
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
  readonly exposures: readonly DbtNormalizedExposure[];
  readonly materializations?: readonly DbtExposureRetentionMaterialization[];
}

export interface DbtExposureRetentionFitInput {
  readonly inventoryId: string;
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
  readonly exposures: readonly DbtNormalizedExposure[];
  readonly materializations: readonly DbtExposureRetentionMaterialization[];
  readonly sourceRetentionRequirements: readonly DbtSourceRetentionRequirement[];
  readonly baseline?: DbtExposureRetentionBaseline;
}

export interface DbtExposureRetentionWitness {
  readonly exposureId: string;
  readonly materializationId: string;
  readonly sourceId: string;
  /** Deterministic witness path from exposure through materialization to source. */
  readonly nodeIds: readonly string[];
  /** Number of distinct simple paths grouped into this witness tuple. */
  readonly pathCount: number;
  readonly materializationKind: 'table' | 'incremental';
  readonly retentionDays: number;
  readonly maxRetentionDays: number;
  readonly classificationIds: readonly string[];
  readonly classificationInventoryId: string;
  readonly evidenceLevel: 'model_inferred';
}

export type DbtExposureRetentionFitDiagnostic =
  | {
      readonly code: 'unresolved-node';
      readonly exposureId: string;
      readonly modelId: string;
      readonly nodeId: string;
    }
  | {
      readonly code: 'incomplete-input';
      readonly exposureId: string;
      readonly modelId: string;
      readonly nodeId: string;
    }
  | {
      readonly code: 'cycle';
      readonly exposureId: string;
      readonly modelId: string;
      readonly cycle: readonly string[];
    }
  | {
      readonly code: 'traversal-limit';
      readonly exposureId: string;
      readonly modelId: string;
    }
  | {
      readonly code: 'missing-materialization-metadata';
      readonly exposureId: string;
      readonly modelId: string;
    }
  | {
      readonly code: 'missing-materialization-retention';
      readonly exposureId: string;
      readonly modelId: string;
      readonly sourceId: string;
    }
  | {
      readonly code: 'missing-source-retention';
      readonly exposureId: string;
      readonly modelId: string;
      readonly sourceId: string;
    };

export interface DbtExposureRetentionFitResult {
  readonly inventoryId: string;
  readonly evidenceLevel: 'model_inferred';
  readonly status: 'exceeds' | 'inconclusive' | 'within-limit';
  readonly incomplete: boolean;
  readonly witnesses: readonly DbtExposureRetentionWitness[];
  readonly diagnostics: readonly DbtExposureRetentionFitDiagnostic[];
}

interface ParsedGraph {
  readonly nodes: Map<string, DbtManifestNode>;
  readonly sources: Set<string>;
}

const PERSISTENT_KINDS = new Set<DbtMaterializationKind>(['table', 'incremental']);
const VALID_KINDS = new Set<string>(['ephemeral', 'view', 'table', 'incremental']);

/**
 * Links caller-normalized downstream dbt exposures to explicit retention requirements
 * on classified upstream sources. Finds newly reachable persistent materializations
 * whose supplied retention exceeds a source's limit without inventing retention rules,
 * querying a warehouse, or initiating deletion.
 */
export function projectDbtExposureRetentionFit(
  input: DbtExposureRetentionFitInput,
): DbtExposureRetentionFitResult {
  const invalid = () => new Error('invalid dbt exposure retention fit input');
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !idOk(input.inventoryId) ||
    !Array.isArray(input.materializations) ||
    !Array.isArray(input.sourceRetentionRequirements) ||
    input.materializations.length + input.sourceRetentionRequirements.length > RECORD_LIMIT
  )
    throw invalid();

  const graph = parseGraph(input.nodes, input.sources, invalid);
  const exposures = parseExposures(input.inventoryId, input.exposures, invalid);
  const materializations = parseMaterializations(
    input.inventoryId,
    input.materializations,
    invalid,
  );
  const requirements = parseRequirements(
    input.inventoryId,
    input.sourceRetentionRequirements,
    invalid,
  );

  const baselineReachable = new Set<string>();
  if (input.baseline !== undefined) {
    if (
      !input.baseline ||
      typeof input.baseline !== 'object' ||
      Array.isArray(input.baseline) ||
      !idOk(input.baseline.inventoryId)
    )
      throw invalid();
    const baseGraph = parseGraph(input.baseline.nodes, input.baseline.sources, invalid);
    const baseExposures = parseExposures(
      input.baseline.inventoryId,
      input.baseline.exposures,
      invalid,
    );
    const baseMaterializations =
      input.baseline.materializations !== undefined
        ? parseMaterializations(
            input.baseline.inventoryId,
            input.baseline.materializations,
            invalid,
          )
        : materializations;

    collectBaselinePersistentTriples(
      baseGraph,
      baseExposures,
      baseMaterializations,
      baselineReachable,
    );
  }

  const candidateGroups = new Map<
    string,
    {
      witness: DbtExposureRetentionWitness;
      seenPaths: Set<string>;
    }
  >();
  const diagnosticMap = new Map<string, DbtExposureRetentionFitDiagnostic>();
  const addDiagnostic = (diagnostic: DbtExposureRetentionFitDiagnostic) => {
    diagnosticMap.set(diagnosticKey(diagnostic), diagnostic);
  };

  for (const exposure of [...exposures].sort((a, b) => compareId(a.exposureId, b.exposureId))) {
    const directModelIds = [...exposure.modelIds].sort(compareId);
    let steps = 0;

    for (const directModelId of directModelIds) {
      if (graph.sources.has(directModelId)) {
        addDiagnostic({
          code: 'unresolved-node',
          exposureId: exposure.exposureId,
          modelId: directModelId,
          nodeId: directModelId,
        });
        continue;
      }
      const rootNode = graph.nodes.get(directModelId);
      if (!rootNode || rootNode.resource_type !== 'model') {
        addDiagnostic({
          code: 'unresolved-node',
          exposureId: exposure.exposureId,
          modelId: directModelId,
          nodeId: directModelId,
        });
        continue;
      }

      const reportedCycles = new Set<string>();
      const missingMatReported = new Set<string>();
      const active = new Map<string, number>();
      const route: string[] = [];
      const stack: { id: string; children?: readonly string[]; nextChild: number }[] = [
        { id: directModelId, nextChild: 0 },
      ];

      while (stack.length) {
        const frame = stack[stack.length - 1]!;
        if (frame.children === undefined) {
          if (++steps > TRAVERSAL_LIMIT) {
            addDiagnostic({
              code: 'traversal-limit',
              exposureId: exposure.exposureId,
              modelId: directModelId,
            });
            stack.pop();
            continue;
          }

          if (graph.sources.has(frame.id)) {
            const requirement = requirements.get(frame.id);
            if (requirement && requirement.classificationIds.length > 0) {
              for (const routeNodeId of route) {
                const node = graph.nodes.get(routeNodeId);
                if (!node || node.resource_type !== 'model') continue;
                const mat = materializations.get(routeNodeId);
                if (!mat || !PERSISTENT_KINDS.has(mat.kind)) continue;

                const groupKey = JSON.stringify([exposure.exposureId, routeNodeId, frame.id]);
                if (baselineReachable.has(groupKey)) continue;

                const hasMatRetention =
                  mat.retentionDays !== undefined && mat.retentionDays !== null;
                const hasSourceLimit =
                  requirement.maxRetentionDays !== undefined &&
                  requirement.maxRetentionDays !== null;

                if (!hasMatRetention) {
                  addDiagnostic({
                    code: 'missing-materialization-retention',
                    exposureId: exposure.exposureId,
                    modelId: routeNodeId,
                    sourceId: frame.id,
                  });
                }
                if (!hasSourceLimit) {
                  addDiagnostic({
                    code: 'missing-source-retention',
                    exposureId: exposure.exposureId,
                    modelId: routeNodeId,
                    sourceId: frame.id,
                  });
                }
                if (
                  hasMatRetention &&
                  hasSourceLimit &&
                  mat.retentionDays > requirement.maxRetentionDays
                ) {
                  const fullPath = [exposure.exposureId, ...route, frame.id];
                  const pathKey = fullPath.join('\0');
                  const existing = candidateGroups.get(groupKey);
                  if (!existing) {
                    candidateGroups.set(groupKey, {
                      seenPaths: new Set([pathKey]),
                      witness: {
                        exposureId: exposure.exposureId,
                        materializationId: routeNodeId,
                        sourceId: frame.id,
                        nodeIds: fullPath,
                        pathCount: 1,
                        materializationKind: mat.kind as 'table' | 'incremental',
                        retentionDays: mat.retentionDays,
                        maxRetentionDays: requirement.maxRetentionDays,
                        classificationIds: requirement.classificationIds,
                        classificationInventoryId: input.inventoryId,
                        evidenceLevel: 'model_inferred',
                      },
                    });
                  } else if (!existing.seenPaths.has(pathKey)) {
                    existing.seenPaths.add(pathKey);
                    const bestNodeIds =
                      compareId(pathKey, existing.witness.nodeIds.join('\0')) < 0
                        ? fullPath
                        : existing.witness.nodeIds;
                    existing.witness = {
                      ...existing.witness,
                      nodeIds: bestNodeIds,
                      pathCount: existing.seenPaths.size,
                    };
                  }
                }
              }
            }
            stack.pop();
            continue;
          }

          const cycleAt = active.get(frame.id);
          if (cycleAt !== undefined) {
            const cycle = [...route.slice(cycleAt), frame.id];
            const key = [...new Set(cycle)].sort(compareId).join('|');
            if (!reportedCycles.has(key)) {
              reportedCycles.add(key);
              addDiagnostic({
                code: 'cycle',
                exposureId: exposure.exposureId,
                modelId: directModelId,
                cycle,
              });
            }
            stack.pop();
            continue;
          }

          const node = graph.nodes.get(frame.id);
          if (!node) {
            addDiagnostic({
              code: 'unresolved-node',
              exposureId: exposure.exposureId,
              modelId: directModelId,
              nodeId: frame.id,
            });
            stack.pop();
            continue;
          }

          if (node.resource_type === 'model' && !materializations.has(frame.id)) {
            if (!missingMatReported.has(frame.id)) {
              missingMatReported.add(frame.id);
              addDiagnostic({
                code: 'missing-materialization-metadata',
                exposureId: exposure.exposureId,
                modelId: frame.id,
              });
            }
          }

          if (node.depends_on?.nodes === undefined) {
            addDiagnostic({
              code: 'incomplete-input',
              exposureId: exposure.exposureId,
              modelId: directModelId,
              nodeId: frame.id,
            });
            stack.pop();
            continue;
          }

          active.set(frame.id, route.length);
          route.push(frame.id);
          frame.children = [...node.depends_on.nodes].sort(compareId);
        } else if (frame.nextChild < frame.children.length) {
          stack.push({ id: frame.children[frame.nextChild++]!, nextChild: 0 });
        } else {
          active.delete(frame.id);
          route.pop();
          stack.pop();
        }
      }
    }
  }

  const witnesses = [...candidateGroups.values()]
    .map((group) => group.witness)
    .sort(
      (a, b) =>
        compareId(a.exposureId, b.exposureId) ||
        compareId(a.materializationId, b.materializationId) ||
        compareId(a.sourceId, b.sourceId),
    );
  const diagnostics = [...diagnosticMap.values()].sort(compareDiagnostic);
  const incomplete = diagnostics.length > 0;
  const status: DbtExposureRetentionFitResult['status'] =
    witnesses.length > 0 ? 'exceeds' : incomplete ? 'inconclusive' : 'within-limit';

  return {
    inventoryId: input.inventoryId,
    evidenceLevel: 'model_inferred',
    status,
    incomplete,
    witnesses,
    diagnostics,
  };
}

function collectBaselinePersistentTriples(
  graph: ParsedGraph,
  exposures: readonly DbtNormalizedExposure[],
  materializations: Map<string, DbtExposureRetentionMaterialization>,
  target: Set<string>,
): void {
  for (const exposure of exposures) {
    let steps = 0;
    for (const directModelId of exposure.modelIds) {
      if (graph.sources.has(directModelId)) continue;
      const rootNode = graph.nodes.get(directModelId);
      if (!rootNode || rootNode.resource_type !== 'model') continue;

      const active = new Set<string>();
      const route: string[] = [];
      const stack: { id: string; children?: readonly string[]; nextChild: number }[] = [
        { id: directModelId, nextChild: 0 },
      ];

      while (stack.length) {
        const frame = stack[stack.length - 1]!;
        if (frame.children === undefined) {
          if (++steps > TRAVERSAL_LIMIT) {
            stack.pop();
            continue;
          }
          if (graph.sources.has(frame.id)) {
            for (const routeNodeId of route) {
              const mat = materializations.get(routeNodeId);
              if (mat && PERSISTENT_KINDS.has(mat.kind)) {
                target.add(JSON.stringify([exposure.exposureId, routeNodeId, frame.id]));
              }
            }
            stack.pop();
            continue;
          }
          if (active.has(frame.id)) {
            stack.pop();
            continue;
          }
          const node = graph.nodes.get(frame.id);
          if (!node || node.depends_on?.nodes === undefined) {
            stack.pop();
            continue;
          }
          active.add(frame.id);
          route.push(frame.id);
          frame.children = node.depends_on.nodes;
        } else if (frame.nextChild < frame.children.length) {
          stack.push({ id: frame.children[frame.nextChild++]!, nextChild: 0 });
        } else {
          active.delete(frame.id);
          route.pop();
          stack.pop();
        }
      }
    }
  }
}

function parseGraph(
  rawNodes: readonly DbtManifestNode[],
  rawSources: readonly DbtManifestSource[],
  invalid: () => Error,
): ParsedGraph {
  if (
    !Array.isArray(rawNodes) ||
    !Array.isArray(rawSources) ||
    rawNodes.length + rawSources.length > NODE_LIMIT
  )
    throw invalid();

  const nodes = new Map<string, DbtManifestNode>();
  const sources = new Set<string>();
  let edges = 0;

  for (const node of rawNodes) {
    if (
      !node ||
      typeof node !== 'object' ||
      Array.isArray(node) ||
      !idOk(node.unique_id) ||
      typeof node.resource_type !== 'string' ||
      !node.resource_type ||
      nodes.has(node.unique_id)
    )
      throw invalid();
    if (node.depends_on !== undefined) {
      if (!node.depends_on || typeof node.depends_on !== 'object' || Array.isArray(node.depends_on))
        throw invalid();
      if (node.depends_on.nodes !== undefined) {
        if (
          !Array.isArray(node.depends_on.nodes) ||
          node.depends_on.nodes.some((dep: unknown) => !idOk(dep)) ||
          new Set(node.depends_on.nodes).size !== node.depends_on.nodes.length
        )
          throw invalid();
        edges += node.depends_on.nodes.length;
        if (edges > EDGE_LIMIT) throw invalid();
      }
    }
    nodes.set(node.unique_id, node);
  }

  for (const source of rawSources) {
    if (
      !source ||
      typeof source !== 'object' ||
      Array.isArray(source) ||
      !idOk(source.unique_id) ||
      sources.has(source.unique_id) ||
      nodes.has(source.unique_id)
    )
      throw invalid();
    sources.add(source.unique_id);
  }

  return { nodes, sources };
}

function parseExposures(
  inventoryId: string,
  rawExposures: readonly DbtNormalizedExposure[],
  invalid: () => Error,
): readonly DbtNormalizedExposure[] {
  if (!Array.isArray(rawExposures) || rawExposures.length > EXPOSURE_LIMIT) throw invalid();
  const seen = new Set<string>();
  let linkCount = 0;
  for (const exposure of rawExposures) {
    if (
      !exposure ||
      typeof exposure !== 'object' ||
      Array.isArray(exposure) ||
      exposure.inventoryId !== inventoryId ||
      !idOk(exposure.exposureId) ||
      seen.has(exposure.exposureId) ||
      !Array.isArray(exposure.modelIds) ||
      exposure.modelIds.some((modelId: unknown) => !idOk(modelId)) ||
      new Set(exposure.modelIds).size !== exposure.modelIds.length
    )
      throw invalid();
    seen.add(exposure.exposureId);
    linkCount += exposure.modelIds.length;
    if (linkCount > EDGE_LIMIT) throw invalid();
  }
  return rawExposures;
}

function parseMaterializations(
  inventoryId: string,
  rawMaterializations: readonly DbtExposureRetentionMaterialization[],
  invalid: () => Error,
): Map<string, DbtExposureRetentionMaterialization> {
  if (!Array.isArray(rawMaterializations) || rawMaterializations.length > RECORD_LIMIT)
    throw invalid();
  const result = new Map<string, DbtExposureRetentionMaterialization>();
  for (const item of rawMaterializations) {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      item.inventoryId !== inventoryId ||
      !idOk(item.modelId) ||
      !VALID_KINDS.has(item.kind) ||
      result.has(item.modelId) ||
      (item.retentionDays !== undefined &&
        item.retentionDays !== null &&
        !daysOk(item.retentionDays))
    )
      throw invalid();
    result.set(item.modelId, item);
  }
  return result;
}

function parseRequirements(
  inventoryId: string,
  rawRequirements: readonly DbtSourceRetentionRequirement[],
  invalid: () => Error,
): Map<string, DbtSourceRetentionRequirement> {
  if (!Array.isArray(rawRequirements) || rawRequirements.length > RECORD_LIMIT) throw invalid();
  const result = new Map<string, DbtSourceRetentionRequirement>();
  let entryCount = 0;
  for (const item of rawRequirements) {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      item.inventoryId !== inventoryId ||
      !idOk(item.sourceId) ||
      !Array.isArray(item.classificationIds) ||
      result.has(item.sourceId) ||
      (item.maxRetentionDays !== undefined &&
        item.maxRetentionDays !== null &&
        !daysOk(item.maxRetentionDays))
    )
      throw invalid();
    const seen = new Set<string>();
    for (const classificationId of item.classificationIds) {
      if (!idOk(classificationId) || seen.has(classificationId) || ++entryCount > ENTRY_LIMIT)
        throw invalid();
      seen.add(classificationId);
    }
    result.set(item.sourceId, {
      ...item,
      classificationIds: [...seen].sort(compareId),
    });
  }
  return result;
}

function idOk(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}

function daysOk(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function diagnosticKey(d: DbtExposureRetentionFitDiagnostic): string {
  return JSON.stringify([
    d.code,
    d.exposureId,
    d.modelId,
    'nodeId' in d ? d.nodeId : '',
    'sourceId' in d ? d.sourceId : '',
    'cycle' in d ? d.cycle : [],
  ]);
}

function compareDiagnostic(
  a: DbtExposureRetentionFitDiagnostic,
  b: DbtExposureRetentionFitDiagnostic,
): number {
  return (
    compareId(a.code, b.code) ||
    compareId(a.exposureId, b.exposureId) ||
    compareId(a.modelId, b.modelId) ||
    compareId('nodeId' in a ? a.nodeId : '', 'nodeId' in b ? b.nodeId : '') ||
    compareId('sourceId' in a ? a.sourceId : '', 'sourceId' in b ? b.sourceId : '') ||
    compareId('cycle' in a ? a.cycle.join('\0') : '', 'cycle' in b ? b.cycle.join('\0') : '')
  );
}
