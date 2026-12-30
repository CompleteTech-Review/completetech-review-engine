import {
  projectDbtModelLineage,
  type DbtLineageDiagnostic,
  type DbtManifestNode,
  type DbtManifestSource,
} from './dbt-model-lineage.js';

const RECORD_LIMIT = 5000;
const LABELS_PER_RECORD_LIMIT = 100;
const TOTAL_LABEL_LIMIT = 20000;
const LABEL_LENGTH_LIMIT = 128;

export interface DbtClassificationLabels {
  readonly inventoryId: string;
  readonly sourceId?: string;
  readonly modelId?: string;
  readonly labels: readonly string[];
}
export interface DbtClassificationMissingLabel {
  readonly label: string;
  readonly sourceIds: readonly string[];
}
export interface DbtClassificationModelCoverage {
  readonly modelId: string;
  readonly missingLabels: readonly DbtClassificationMissingLabel[];
  readonly clean: boolean;
  readonly evidenceLevel: 'model_inferred';
}
export type DbtClassificationCoverageDiagnostic = Omit<DbtLineageDiagnostic, 'code'> & {
  readonly code: DbtLineageDiagnostic['code'] | 'unknown-model-metadata';
};

/**
 * Compare caller supplied source obligations with caller supplied model labels over resolved
 * dbt lineage paths. This helper does not decide classification policy or inspect SQL or data.
 */
export function projectDbtClassificationCoverage(input: {
  readonly inventoryId: string;
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
  readonly changedModelIds: readonly string[];
  readonly requiredLabelsBySource: readonly DbtClassificationLabels[];
  readonly observedLabelsByModel: readonly DbtClassificationLabels[];
}): {
  readonly inventoryId: string;
  readonly evidenceLevel: 'model_inferred';
  readonly models: readonly DbtClassificationModelCoverage[];
  readonly diagnostics: readonly DbtClassificationCoverageDiagnostic[];
} {
  const invalid = () => new Error('invalid dbt classification coverage input');
  const idOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  const labelOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= LABEL_LENGTH_LIMIT &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value);
  if (
    !input ||
    typeof input !== 'object' ||
    !idOk(input.inventoryId) ||
    !Array.isArray(input.nodes) ||
    !Array.isArray(input.sources) ||
    !Array.isArray(input.changedModelIds) ||
    !Array.isArray(input.requiredLabelsBySource) ||
    !Array.isArray(input.observedLabelsByModel) ||
    input.requiredLabelsBySource.length + input.observedLabelsByModel.length > RECORD_LIMIT
  )
    throw invalid();

  let labelCount = 0;
  const validateLabels = (
    records: readonly DbtClassificationLabels[],
    identity: 'sourceId' | 'modelId',
  ) => {
    const seen = new Set<string>();
    for (const record of records) {
      if (
        !record ||
        typeof record !== 'object' ||
        Array.isArray(record) ||
        record.inventoryId !== input.inventoryId ||
        !idOk(record[identity]) ||
        !Array.isArray(record.labels) ||
        record.labels.length > LABELS_PER_RECORD_LIMIT
      )
        throw invalid();
      const key = `${record.inventoryId}\0${record[identity]}`;
      if (seen.has(key)) throw invalid();
      seen.add(key);
      const labels = new Set<string>();
      for (const label of record.labels) {
        if (!labelOk(label) || labels.has(label)) throw invalid();
        labels.add(label);
        if (++labelCount > TOTAL_LABEL_LIMIT) throw invalid();
      }
    }
    return new Map(records.map((record) => [record[identity]!, new Set(record.labels)]));
  };
  const required = validateLabels(input.requiredLabelsBySource, 'sourceId');
  const observed = validateLabels(input.observedLabelsByModel, 'modelId');
  const lineage = projectDbtModelLineage({
    nodes: input.nodes,
    sources: input.sources,
    changedModelIds: input.changedModelIds,
  });

  const diagnostics: DbtClassificationCoverageDiagnostic[] = [...lineage.diagnostics];
  const models = [...input.changedModelIds]
    .sort()
    .map((modelId): DbtClassificationModelCoverage => {
      if (!observed.has(modelId))
        diagnostics.push({ code: 'unknown-model-metadata', model_id: modelId });
      const provenance = new Map<string, Set<string>>();
      const sourceIds = new Set(
        lineage.paths.filter((path) => path.model_id === modelId).map((path) => path.source_id),
      );
      for (const sourceId of sourceIds) {
        for (const label of required.get(sourceId) ?? []) {
          const contributors = provenance.get(label) ?? new Set<string>();
          contributors.add(sourceId);
          provenance.set(label, contributors);
        }
      }
      const observedLabels = observed.get(modelId) ?? new Set<string>();
      const missingLabels = [...provenance]
        .filter(([label]) => !observedLabels.has(label))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([label, ids]) => ({ label, sourceIds: [...ids].sort() }));
      const uncertain = diagnostics.some((diagnostic) => diagnostic.model_id === modelId);
      return {
        modelId,
        missingLabels,
        clean: missingLabels.length === 0 && !uncertain,
        evidenceLevel: 'model_inferred',
      };
    });
  return { inventoryId: input.inventoryId, evidenceLevel: 'model_inferred', models, diagnostics };
}
