import {
  projectDbtClassificationCoverage,
  type DbtClassificationCoverageDiagnostic,
  type DbtClassificationLabels,
} from './dbt-classification-coverage.js';
import type { DbtManifestNode, DbtManifestSource } from './dbt-model-lineage.js';

const EXPOSURE_LIMIT = 5000;
const MODEL_LINK_LIMIT = 20000;

export interface DbtExposureClassificationInput {
  readonly inventoryId: string;
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
  readonly exposures: readonly DbtNormalizedExposure[];
  readonly requiredLabelsBySource: readonly DbtClassificationLabels[];
  readonly observedLabelsByModel: readonly DbtClassificationLabels[];
}

/** Caller-normalized exposure IDs and their direct model dependencies from one inventory. */
export interface DbtNormalizedExposure {
  readonly inventoryId: string;
  readonly exposureId: string;
  readonly modelIds: readonly string[];
}

export interface DbtExposureModelClassification {
  readonly modelId: string;
  readonly missingLabels: readonly {
    readonly label: string;
    readonly sourceIds: readonly string[];
  }[];
  readonly clean: boolean;
  readonly evidenceLevel: 'model_inferred';
}

export type DbtExposureClassificationDiagnostic =
  | (Omit<DbtClassificationCoverageDiagnostic, 'model_id' | 'node_id'> & {
      readonly modelId: string;
      readonly exposureId: string;
      readonly nodeId?: string;
    })
  | {
      readonly code: 'unresolved-node';
      readonly exposureId: string;
      readonly modelId: string;
      readonly nodeId: string;
    };

export interface DbtExposureClassification {
  readonly exposureId: string;
  readonly models: readonly DbtExposureModelClassification[];
  readonly diagnostics: readonly DbtExposureClassificationDiagnostic[];
  readonly affected: boolean;
  readonly evidenceLevel: 'model_inferred';
}

/**
 * Projects caller-normalized exposures over classification coverage from the same inventory.
 * This helper consumes dependency IDs only; it does not parse SQL or inspect data.
 */
export function projectDbtExposureClassification(input: DbtExposureClassificationInput): {
  readonly inventoryId: string;
  readonly evidenceLevel: 'model_inferred';
  readonly exposures: readonly DbtExposureClassification[];
} {
  const invalid = () => new Error('invalid dbt exposure classification input');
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
    !Array.isArray(input.exposures) ||
    input.exposures.length > EXPOSURE_LIMIT
  )
    throw invalid();

  const nodeById = new Map<string, DbtManifestNode>();
  for (const node of input.nodes) {
    if (node && typeof node === 'object' && typeof node.unique_id === 'string')
      nodeById.set(node.unique_id, node);
  }
  const seenExposures = new Set<string>();
  let linkCount = 0;
  for (const exposure of input.exposures) {
    if (
      !exposure ||
      typeof exposure !== 'object' ||
      Array.isArray(exposure) ||
      exposure.inventoryId !== input.inventoryId ||
      !idOk(exposure.exposureId) ||
      seenExposures.has(exposure.exposureId) ||
      !Array.isArray(exposure.modelIds) ||
      exposure.modelIds.some((modelId: unknown) => !idOk(modelId)) ||
      new Set(exposure.modelIds).size !== exposure.modelIds.length
    )
      throw invalid();
    seenExposures.add(exposure.exposureId);
    linkCount += exposure.modelIds.length;
    if (linkCount > MODEL_LINK_LIMIT) throw invalid();
  }

  const modelIds = new Set<string>();
  const sourceIds = new Set(input.sources.map((source) => source.unique_id));
  for (const exposure of input.exposures) {
    const pending = [...exposure.modelIds];
    const visited = new Set<string>();
    while (pending.length) {
      const nodeId = pending.pop()!;
      if (visited.has(nodeId) || sourceIds.has(nodeId)) continue;
      visited.add(nodeId);
      const node = nodeById.get(nodeId);
      if (!node) continue;
      if (node.resource_type === 'model') modelIds.add(nodeId);
      for (const dependency of node.depends_on?.nodes ?? []) {
        if (!sourceIds.has(dependency) && !visited.has(dependency)) pending.push(dependency);
      }
    }
  }

  const coverage = projectDbtClassificationCoverage({
    inventoryId: input.inventoryId,
    nodes: input.nodes,
    sources: input.sources,
    changedModelIds: [...modelIds].sort(),
    requiredLabelsBySource: input.requiredLabelsBySource,
    observedLabelsByModel: input.observedLabelsByModel,
  });
  const coverageModels = new Map(coverage.models.map((model) => [model.modelId, model]));
  const diagnosticsByModel = new Map<string, DbtClassificationCoverageDiagnostic[]>();
  for (const diagnostic of coverage.diagnostics) {
    const current = diagnosticsByModel.get(diagnostic.model_id) ?? [];
    current.push(diagnostic);
    diagnosticsByModel.set(diagnostic.model_id, current);
  }

  const exposures = [...input.exposures]
    .sort((a, b) => compareId(a.exposureId, b.exposureId))
    .map((exposure): DbtExposureClassification => {
      const reachable = new Set<string>();
      const unresolved = new Set<string>();
      const pending = [...exposure.modelIds];
      const directModelIds = new Set(exposure.modelIds);
      const visited = new Set<string>();
      while (pending.length) {
        const nodeId = pending.pop()!;
        if (visited.has(nodeId)) continue;
        visited.add(nodeId);
        if (sourceIds.has(nodeId)) {
          if (directModelIds.has(nodeId)) unresolved.add(nodeId);
          continue;
        }
        const node = nodeById.get(nodeId);
        if (!node) {
          unresolved.add(nodeId);
          continue;
        }
        if (node.resource_type === 'model') reachable.add(nodeId);
        else if (directModelIds.has(nodeId)) unresolved.add(nodeId);
        for (const dependency of node.depends_on?.nodes ?? []) {
          if (!sourceIds.has(dependency) && !visited.has(dependency)) pending.push(dependency);
        }
      }
      const models = [...reachable]
        .sort(compareId)
        .map((modelId): DbtExposureModelClassification => {
          const covered = coverageModels.get(modelId)!;
          return {
            modelId,
            missingLabels: covered.missingLabels,
            clean: covered.clean,
            evidenceLevel: 'model_inferred',
          };
        });
      const diagnostics: DbtExposureClassificationDiagnostic[] = [];
      for (const modelId of [...reachable].sort(compareId)) {
        for (const diagnostic of diagnosticsByModel.get(modelId) ?? []) {
          const { model_id: _modelId, node_id: nodeId, ...details } = diagnostic;
          diagnostics.push({
            ...details,
            ...(nodeId === undefined ? {} : { nodeId }),
            modelId: diagnostic.model_id,
            exposureId: exposure.exposureId,
          });
        }
      }
      for (const modelId of [...unresolved].sort(compareId))
        diagnostics.push({
          code: 'unresolved-node',
          exposureId: exposure.exposureId,
          modelId,
          nodeId: modelId,
        });
      diagnostics.sort(compareDiagnostic);
      return {
        exposureId: exposure.exposureId,
        models,
        diagnostics,
        affected: models.some((model) => model.missingLabels.length > 0) || diagnostics.length > 0,
        evidenceLevel: 'model_inferred',
      };
    });
  return { inventoryId: input.inventoryId, evidenceLevel: 'model_inferred', exposures };
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareDiagnostic(
  a: DbtExposureClassificationDiagnostic,
  b: DbtExposureClassificationDiagnostic,
): number {
  return (
    compareId(a.modelId, b.modelId) ||
    compareId(a.code, b.code) ||
    compareId('nodeId' in a ? a.nodeId : '', 'nodeId' in b ? b.nodeId : '') ||
    compareId(
      'cycle' in a ? (a.cycle ?? []).join('\0') : '',
      'cycle' in b ? (b.cycle ?? []).join('\0') : '',
    )
  );
}
