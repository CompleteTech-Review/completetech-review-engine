/** Compares caller-resolved dbt model materializations without inspecting SQL or running dbt. */
export const DBT_MODEL_MATERIALIZATION_VERSION = '1.0.0';
const MODEL_LIMIT = 5000;
const MODEL_ID_RE = /^model\.[A-Za-z0-9_][A-Za-z0-9_-]*\.[A-Za-z0-9_][A-Za-z0-9_-]*$/;
const PERSISTED = new Set(['table', 'view', 'incremental']);

export interface DbtModelMaterializationRecord {
  readonly unique_id: string;
  readonly resource_type?: 'model';
  readonly package_name?: string;
  readonly name?: string;
  /** Caller-resolved effective dbt config.materialized value. */
  readonly materialized?: string;
  /** False means project/package inheritance was not resolved. */
  readonly materialization_resolved?: boolean;
  readonly enabled?: boolean;
}

export interface DbtModelMaterializationManifest {
  readonly models: readonly DbtModelMaterializationRecord[];
}

export interface DbtModelMaterializationFinding {
  readonly code: 'persisted-to-ephemeral' | 'ephemeral-to-persisted';
  readonly model_id: string;
  readonly package_name: string;
  readonly name: string;
  readonly before_materialization: string;
  readonly after_materialization: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtModelMaterializationDiagnostic {
  readonly code:
    'unavailable-effective-materialization' | 'unsupported-materialization' | 'disabled-model';
  readonly model_id: string;
  readonly side: 'base' | 'head';
  readonly materialized?: string;
  readonly evidenceLevel: 'model_inferred';
}

interface NormalizedModel {
  readonly packageName: string;
  readonly name: string;
  readonly materialized?: string;
  readonly resolved: boolean;
  readonly enabled: boolean;
}

const invalid = (detail?: string) =>
  new Error(
    detail
      ? `invalid dbt model materialization input: ${detail}`
      : 'invalid dbt model materialization input',
  );

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function indexManifest(manifest: unknown): Map<string, NormalizedModel> {
  if (!isPlainObject(manifest) || !Array.isArray(manifest['models'])) {
    throw invalid('expected manifest models array');
  }
  const records = manifest['models'];
  if (records.length > MODEL_LIMIT) throw invalid('model limit exceeded');
  const index = new Map<string, NormalizedModel>();
  for (const item of records) {
    if (!isPlainObject(item)) throw invalid('malformed model record');
    const {
      unique_id,
      resource_type,
      package_name,
      name,
      materialized,
      materialization_resolved,
      enabled,
    } = item;
    if (typeof unique_id !== 'string' || unique_id.length > 512 || !MODEL_ID_RE.test(unique_id)) {
      throw invalid('invalid model unique_id');
    }
    if (resource_type !== undefined && resource_type !== 'model')
      throw invalid('invalid resource_type');
    const idParts = unique_id.split('.');
    const idPackage = idParts[1]!;
    const idName = idParts[2]!;
    if (package_name !== undefined && package_name !== idPackage) {
      throw invalid('package_name does not match unique_id');
    }
    if (name !== undefined && name !== idName) throw invalid('name does not match unique_id');
    if (
      materialized !== undefined &&
      (typeof materialized !== 'string' || !/^[a-z][a-z0-9_]*$/.test(materialized))
    ) {
      throw invalid('invalid materialized value');
    }
    if (materialization_resolved !== undefined && typeof materialization_resolved !== 'boolean') {
      throw invalid('invalid materialization_resolved flag');
    }
    if (enabled !== undefined && typeof enabled !== 'boolean')
      throw invalid('invalid enabled flag');
    if (index.has(unique_id)) throw new Error(`duplicate dbt model unique_id: ${unique_id}`);
    index.set(unique_id, {
      packageName: idPackage,
      name: idName,
      ...(typeof materialized === 'string' ? { materialized } : {}),
      resolved: materialization_resolved !== false && materialized !== undefined,
      enabled: enabled !== false,
    });
  }
  return index;
}

/** Compares retained models by package-qualified ID using effective materialization settings. */
export function compareDbtModelMaterialization(input: {
  readonly base: DbtModelMaterializationManifest;
  readonly head: DbtModelMaterializationManifest;
}): {
  readonly validatorVersion: typeof DBT_MODEL_MATERIALIZATION_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtModelMaterializationFinding[];
  readonly diagnostics: readonly DbtModelMaterializationDiagnostic[];
} {
  if (!isPlainObject(input)) throw invalid();
  const base = indexManifest(input.base);
  const head = indexManifest(input.head);
  const findings: DbtModelMaterializationFinding[] = [];
  const diagnostics: DbtModelMaterializationDiagnostic[] = [];
  for (const [modelId, before] of [...base].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const after = head.get(modelId);
    if (!after) continue;
    let excluded = false;
    for (const [side, model] of [
      ['base', before],
      ['head', after],
    ] as const) {
      if (!model.enabled) {
        diagnostics.push({
          code: 'disabled-model',
          model_id: modelId,
          side,
          evidenceLevel: 'model_inferred',
        });
        excluded = true;
      } else if (!model.resolved || model.materialized === undefined) {
        diagnostics.push({
          code: 'unavailable-effective-materialization',
          model_id: modelId,
          side,
          evidenceLevel: 'model_inferred',
        });
        excluded = true;
      } else if (model.materialized !== 'ephemeral' && !PERSISTED.has(model.materialized)) {
        diagnostics.push({
          code: 'unsupported-materialization',
          model_id: modelId,
          side,
          materialized: model.materialized,
          evidenceLevel: 'model_inferred',
        });
        excluded = true;
      }
    }
    if (excluded) continue;
    const beforePersisted = PERSISTED.has(before.materialized!);
    const afterPersisted = PERSISTED.has(after.materialized!);
    if (beforePersisted === afterPersisted) continue;
    findings.push({
      code: beforePersisted ? 'persisted-to-ephemeral' : 'ephemeral-to-persisted',
      model_id: modelId,
      package_name: after.packageName,
      name: after.name,
      before_materialization: before.materialized!,
      after_materialization: after.materialized!,
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    validatorVersion: DBT_MODEL_MATERIALIZATION_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}
