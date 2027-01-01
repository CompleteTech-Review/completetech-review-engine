import {
  projectDbtModelLineage,
  type DbtLineageDiagnostic,
  type DbtManifestNode,
  type DbtManifestSource,
} from './dbt-model-lineage.js';

export const DBT_CLASSIFICATION_PROPAGATION_VERSION = '1.0.0';
const RECORD_LIMIT = 5000;
const RULE_LIMIT = 1000;
const LABELS_PER_RULE_LIMIT = 100;
const TOTAL_RULE_LABEL_LIMIT = 20000;
const LABEL_LENGTH_LIMIT = 128;

export interface DbtClassificationSourceLabel {
  readonly sourceId: string;
  readonly label: string;
}

export interface DbtClassificationModelLabel {
  readonly modelId: string;
  readonly label: string;
}

export interface DbtClassificationPropagationRule {
  readonly sourceLabel: string;
  readonly allowedDownstreamLabels: readonly string[];
}

export interface DbtClassificationPropagationMismatch {
  readonly model_id: string;
  readonly source_id: string;
  readonly source_label: string;
  readonly declared_label: string;
  readonly allowed_downstream_labels: readonly string[];
  readonly node_ids: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtClassificationPropagationGap {
  readonly code: 'missing-source-label' | 'missing-model-label' | 'unsupported-source-label';
  readonly model_id: string;
  readonly source_id?: string;
  readonly label?: string;
  readonly node_ids?: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtClassificationPropagationLineageDiagnostic extends DbtLineageDiagnostic {
  readonly evidenceLevel: 'model_inferred';
}

/**
 * Evaluate declared dbt model classifications against caller-authorized source labels and explicit
 * allowed downstream labels over resolved lineage paths. Does not impose a hierarchy, assume
 * transformations remove restrictions, inspect SQL or row values, or execute dbt.
 */
export function evaluateDbtClassificationPropagation(input: {
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
  readonly changedModelIds: readonly string[];
  readonly sourceLabels: readonly DbtClassificationSourceLabel[];
  readonly modelLabels: readonly DbtClassificationModelLabel[];
  readonly rules: readonly DbtClassificationPropagationRule[];
}): {
  readonly validatorVersion: typeof DBT_CLASSIFICATION_PROPAGATION_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly mismatches: readonly DbtClassificationPropagationMismatch[];
  readonly gaps: readonly DbtClassificationPropagationGap[];
  readonly incompleteLineage: readonly DbtClassificationPropagationLineageDiagnostic[];
} {
  const invalid = () => new Error('invalid dbt classification propagation input');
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
    !Array.isArray(input.nodes) ||
    !Array.isArray(input.sources) ||
    !Array.isArray(input.changedModelIds) ||
    !Array.isArray(input.sourceLabels) ||
    !Array.isArray(input.modelLabels) ||
    !Array.isArray(input.rules) ||
    input.sourceLabels.length + input.modelLabels.length > RECORD_LIMIT ||
    input.rules.length > RULE_LIMIT
  )
    throw invalid();

  const sourceLabelMap = new Map<string, string>();
  for (const record of input.sourceLabels) {
    if (
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      !idOk(record.sourceId) ||
      !labelOk(record.label) ||
      sourceLabelMap.has(record.sourceId)
    )
      throw invalid();
    sourceLabelMap.set(record.sourceId, record.label);
  }

  const modelLabelMap = new Map<string, string>();
  for (const record of input.modelLabels) {
    if (
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      !idOk(record.modelId) ||
      !labelOk(record.label) ||
      modelLabelMap.has(record.modelId)
    )
      throw invalid();
    modelLabelMap.set(record.modelId, record.label);
  }

  const ruleMap = new Map<string, readonly string[]>();
  let totalRuleLabels = 0;
  for (const rule of input.rules) {
    if (
      !rule ||
      typeof rule !== 'object' ||
      Array.isArray(rule) ||
      !labelOk(rule.sourceLabel) ||
      ruleMap.has(rule.sourceLabel) ||
      !Array.isArray(rule.allowedDownstreamLabels) ||
      rule.allowedDownstreamLabels.length > LABELS_PER_RULE_LIMIT
    )
      throw invalid();
    const seen = new Set<string>();
    for (const label of rule.allowedDownstreamLabels) {
      if (!labelOk(label) || seen.has(label)) throw invalid();
      seen.add(label);
      if (++totalRuleLabels > TOTAL_RULE_LABEL_LIMIT) throw invalid();
    }
    ruleMap.set(rule.sourceLabel, [...seen].sort(compareId));
  }

  const lineage = projectDbtModelLineage({
    nodes: input.nodes,
    sources: input.sources,
    changedModelIds: input.changedModelIds,
  });

  const witnesses = new Map<string, Map<string, readonly string[]>>();
  for (const path of lineage.paths) {
    let bySource = witnesses.get(path.model_id);
    if (!bySource) {
      bySource = new Map<string, readonly string[]>();
      witnesses.set(path.model_id, bySource);
    }
    const current = bySource.get(path.source_id);
    if (!current || comparePath(path.node_ids, current) < 0)
      bySource.set(path.source_id, path.node_ids);
  }

  const mismatches: DbtClassificationPropagationMismatch[] = [];
  const gaps: DbtClassificationPropagationGap[] = [];
  const sortedChangedModels = [...input.changedModelIds].sort(compareId);

  for (const modelId of sortedChangedModels) {
    const declaredLabel = modelLabelMap.get(modelId);
    if (declaredLabel === undefined) {
      gaps.push({
        code: 'missing-model-label',
        model_id: modelId,
        evidenceLevel: 'model_inferred',
      });
    }
    const bySource = witnesses.get(modelId);
    if (!bySource) continue;
    for (const sourceId of [...bySource.keys()].sort(compareId)) {
      const nodeIds = bySource.get(sourceId)!;
      const sourceLabel = sourceLabelMap.get(sourceId);
      if (sourceLabel === undefined) {
        gaps.push({
          code: 'missing-source-label',
          model_id: modelId,
          source_id: sourceId,
          node_ids: nodeIds,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      const allowedLabels = ruleMap.get(sourceLabel);
      if (allowedLabels === undefined) {
        gaps.push({
          code: 'unsupported-source-label',
          model_id: modelId,
          source_id: sourceId,
          label: sourceLabel,
          node_ids: nodeIds,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      if (declaredLabel === undefined) continue;
      if (!allowedLabels.includes(declaredLabel)) {
        mismatches.push({
          model_id: modelId,
          source_id: sourceId,
          source_label: sourceLabel,
          declared_label: declaredLabel,
          allowed_downstream_labels: allowedLabels,
          node_ids: nodeIds,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  const incompleteLineage: DbtClassificationPropagationLineageDiagnostic[] = [
    ...lineage.diagnostics,
  ]
    .sort(
      (a, b) =>
        compareId(a.code, b.code) ||
        compareId(a.model_id, b.model_id) ||
        compareId(a.node_id ?? '', b.node_id ?? '') ||
        comparePath(a.cycle ?? [], b.cycle ?? []),
    )
    .map((diagnostic) => ({ ...diagnostic, evidenceLevel: 'model_inferred' }));

  return {
    validatorVersion: DBT_CLASSIFICATION_PROPAGATION_VERSION,
    evidenceLevel: 'model_inferred',
    mismatches,
    gaps,
    incompleteLineage,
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
