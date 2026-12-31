/** Compares effective unique keys on retained incremental dbt models using caller-decoded manifest metadata. */
export const DBT_INCREMENTAL_KEY_DRIFT_VERSION = '1.0.0';

const MODEL_LIMIT = 5000;
const KEY_COLUMN_LIMIT = 100;
const TOTAL_KEY_COLUMNS_LIMIT = 20000;
const ID_LENGTH_LIMIT = 512;
const COLUMN_NAME_LENGTH_LIMIT = 128;
const MATERIALIZATION_LENGTH_LIMIT = 64;

const MODEL_ID_RE = /^model\.[A-Za-z0-9_][A-Za-z0-9_-]*\.[A-Za-z0-9_][A-Za-z0-9_-]*$/;
const COLUMN_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const KNOWN_NON_INCREMENTAL_MATERIALIZATIONS = new Set([
  'table',
  'view',
  'ephemeral',
  'materialized_view',
]);

export interface DbtIncrementalModelConfig {
  /** Caller-resolved effective materialization. null or undefined means unavailable. */
  readonly materialized?: string | null;
  /** Caller-resolved effective unique_key. null means explicitly absent; undefined means unavailable. */
  readonly unique_key?: string | readonly string[] | null;
  /** Set to false when inherited unique_key could not be resolved by the caller. */
  readonly unique_key_resolved?: boolean;
}

export interface DbtIncrementalModelRecord {
  readonly unique_id: string;
  readonly resource_type?: 'model';
  readonly package_name?: string;
  /** Caller-resolved effective config. undefined or null means unavailable. */
  readonly config?: DbtIncrementalModelConfig | null;
  /** Set to false when inherited config could not be resolved by the caller. */
  readonly config_resolved?: boolean;
}

export interface DbtIncrementalKeyManifest {
  readonly models: readonly DbtIncrementalModelRecord[];
}

export interface DbtIncrementalKeyDriftFinding {
  readonly code: 'unique-key-removed' | 'unique-key-changed';
  readonly model_id: string;
  readonly base_columns: readonly string[];
  readonly head_columns: readonly string[] | null;
  readonly evidenceLevel: 'model_inferred';
}

export type DbtIncrementalKeyDriftDiagnosticCode =
  | 'unavailable-effective-config'
  | 'unsupported-unique-key-expression'
  | 'unsupported-materialization';

export type DbtIncrementalKeyDriftDiagnosticReason =
  | 'missing-effective-config'
  | 'unresolved-config'
  | 'missing-materialization'
  | 'missing-unique-key'
  | 'unresolved-unique-key'
  | 'sql-expression'
  | 'unsupported-materialization';

export interface DbtIncrementalKeyDriftDiagnostic {
  readonly code: DbtIncrementalKeyDriftDiagnosticCode;
  readonly model_id: string;
  readonly side: 'base' | 'head';
  readonly reason: DbtIncrementalKeyDriftDiagnosticReason;
  readonly evidenceLevel: 'model_inferred';
}

type NormalizedKey =
  | { readonly state: 'columns'; readonly columns: readonly string[] }
  | { readonly state: 'removed' }
  | {
      readonly state: 'unavailable';
      readonly reason: 'missing-unique-key' | 'unresolved-unique-key';
    }
  | { readonly state: 'sql-expression' };

type NormalizedModel =
  | {
      readonly state: 'unavailable';
      readonly reason: 'missing-effective-config' | 'unresolved-config' | 'missing-materialization';
    }
  | { readonly state: 'unsupported-materialization' }
  | { readonly state: 'non-incremental' }
  | { readonly state: 'incremental'; readonly key: NormalizedKey };

const invalid = (detail?: string) =>
  new Error(
    detail
      ? `invalid dbt incremental key drift input: ${detail}`
      : 'invalid dbt incremental key drift input',
  );

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidModelId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= ID_LENGTH_LIMIT && MODEL_ID_RE.test(value);
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function isSimpleColumnName(value: string): boolean {
  return value.length <= COLUMN_NAME_LENGTH_LIMIT && COLUMN_IDENT_RE.test(value);
}

function normalizeUniqueKey(
  value: unknown,
  resolved: unknown,
  state: { totalColumns: number },
): NormalizedKey {
  if (resolved !== undefined && typeof resolved !== 'boolean') {
    throw invalid('invalid unique_key_resolved flag');
  }
  if (resolved === false) {
    return { state: 'unavailable', reason: 'unresolved-unique-key' };
  }
  if (value === undefined) {
    return { state: 'unavailable', reason: 'missing-unique-key' };
  }
  if (value === null) {
    return { state: 'removed' };
  }
  if (typeof value === 'string') {
    if (value.trim().length === 0) {
      throw invalid('empty unique_key string');
    }
    state.totalColumns += 1;
    if (state.totalColumns > TOTAL_KEY_COLUMNS_LIMIT) {
      throw invalid('total unique_key column limit exceeded');
    }
    if (!isSimpleColumnName(value)) {
      return { state: 'sql-expression' };
    }
    return { state: 'columns', columns: [value] };
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      throw invalid('empty unique_key array');
    }
    if (value.length > KEY_COLUMN_LIMIT) {
      throw invalid('unique_key column count limit exceeded');
    }
    const deduped = new Set<string>();
    let hasExpression = false;
    for (const entry of value) {
      if (typeof entry !== 'string' || entry.trim().length === 0) {
        throw invalid('malformed unique_key entry');
      }
      state.totalColumns += 1;
      if (state.totalColumns > TOTAL_KEY_COLUMNS_LIMIT) {
        throw invalid('total unique_key column limit exceeded');
      }
      if (!isSimpleColumnName(entry)) {
        hasExpression = true;
      } else {
        deduped.add(entry);
      }
    }
    if (hasExpression) {
      return { state: 'sql-expression' };
    }
    return { state: 'columns', columns: [...deduped].sort(compareId) };
  }
  throw invalid('malformed unique_key');
}

function normalizeModelRecord(
  record: unknown,
  state: { totalColumns: number },
): { readonly unique_id: string; readonly model: NormalizedModel } {
  if (!isPlainObject(record)) throw invalid('malformed model record');
  const { unique_id, resource_type, package_name, config, config_resolved } = record;
  if (!isValidModelId(unique_id)) throw invalid('invalid model unique_id');
  if (resource_type !== undefined && resource_type !== 'model') {
    throw invalid('invalid resource_type');
  }
  const packageSegment = unique_id.split('.')[1];
  if (package_name !== undefined) {
    if (typeof package_name !== 'string' || package_name !== packageSegment) {
      throw invalid('package_name does not match unique_id');
    }
  }
  if (config_resolved !== undefined && typeof config_resolved !== 'boolean') {
    throw invalid('invalid config_resolved flag');
  }
  if (config_resolved === false) {
    return { unique_id, model: { state: 'unavailable', reason: 'unresolved-config' } };
  }
  if (config === undefined || config === null) {
    return { unique_id, model: { state: 'unavailable', reason: 'missing-effective-config' } };
  }
  if (!isPlainObject(config)) throw invalid('malformed config object');

  const { materialized, unique_key, unique_key_resolved } = config;
  if (materialized === undefined || materialized === null) {
    return { unique_id, model: { state: 'unavailable', reason: 'missing-materialization' } };
  }
  if (
    typeof materialized !== 'string' ||
    materialized.length === 0 ||
    materialized.length > MATERIALIZATION_LENGTH_LIMIT
  ) {
    throw invalid('invalid materialized value');
  }
  if (KNOWN_NON_INCREMENTAL_MATERIALIZATIONS.has(materialized)) {
    return { unique_id, model: { state: 'non-incremental' } };
  }
  if (materialized !== 'incremental') {
    return { unique_id, model: { state: 'unsupported-materialization' } };
  }

  return {
    unique_id,
    model: {
      state: 'incremental',
      key: normalizeUniqueKey(unique_key, unique_key_resolved, state),
    },
  };
}

function indexManifest(manifest: unknown): Map<string, NormalizedModel> {
  if (!isPlainObject(manifest) || !Array.isArray(manifest['models'])) {
    throw invalid('expected manifest models array');
  }
  const models = manifest['models'];
  if (models.length > MODEL_LIMIT) {
    throw invalid('model limit exceeded');
  }
  const state = { totalColumns: 0 };
  const index = new Map<string, NormalizedModel>();
  for (const record of models) {
    const normalized = normalizeModelRecord(record, state);
    if (index.has(normalized.unique_id)) {
      throw new Error(`duplicate dbt model unique_id: ${normalized.unique_id}`);
    }
    index.set(normalized.unique_id, normalized.model);
  }
  return index;
}

function modelDiagnostic(
  modelId: string,
  side: 'base' | 'head',
  model: NormalizedModel,
): DbtIncrementalKeyDriftDiagnostic | null {
  if (model.state === 'unavailable') {
    return {
      code: 'unavailable-effective-config',
      model_id: modelId,
      side,
      reason: model.reason,
      evidenceLevel: 'model_inferred',
    };
  }
  if (model.state === 'unsupported-materialization') {
    return {
      code: 'unsupported-materialization',
      model_id: modelId,
      side,
      reason: 'unsupported-materialization',
      evidenceLevel: 'model_inferred',
    };
  }
  if (model.state === 'incremental') {
    if (model.key.state === 'unavailable') {
      return {
        code: 'unavailable-effective-config',
        model_id: modelId,
        side,
        reason: model.key.reason,
        evidenceLevel: 'model_inferred',
      };
    }
    if (model.key.state === 'sql-expression') {
      return {
        code: 'unsupported-unique-key-expression',
        model_id: modelId,
        side,
        reason: 'sql-expression',
        evidenceLevel: 'model_inferred',
      };
    }
  }
  return null;
}

/**
 * Compares caller-decoded effective unique_key metadata for retained incremental dbt models.
 * Does not parse SQL, infer duplicate rows, connect to a warehouse, or run dbt.
 */
export function compareDbtIncrementalKeyDrift(input: {
  readonly base: DbtIncrementalKeyManifest;
  readonly head: DbtIncrementalKeyManifest;
}): {
  readonly validatorVersion: typeof DBT_INCREMENTAL_KEY_DRIFT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtIncrementalKeyDriftFinding[];
  readonly diagnostics: readonly DbtIncrementalKeyDriftDiagnostic[];
} {
  if (!isPlainObject(input)) throw invalid();
  const base = indexManifest(input.base);
  const head = indexManifest(input.head);

  const findings: DbtIncrementalKeyDriftFinding[] = [];
  const diagnostics: DbtIncrementalKeyDriftDiagnostic[] = [];

  for (const [modelId, baseModel] of base) {
    const headModel = head.get(modelId);
    if (!headModel) continue;

    if (baseModel.state === 'non-incremental' || headModel.state === 'non-incremental') {
      continue;
    }

    const baseDiag = modelDiagnostic(modelId, 'base', baseModel);
    const headDiag = modelDiagnostic(modelId, 'head', headModel);
    if (baseDiag || headDiag) {
      if (baseDiag) diagnostics.push(baseDiag);
      if (headDiag) diagnostics.push(headDiag);
      continue;
    }

    if (baseModel.state !== 'incremental' || headModel.state !== 'incremental') {
      continue;
    }

    if (baseModel.key.state !== 'columns') continue;

    if (headModel.key.state === 'removed') {
      findings.push({
        code: 'unique-key-removed',
        model_id: modelId,
        base_columns: baseModel.key.columns,
        head_columns: null,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    if (
      headModel.key.state === 'columns' &&
      !sameStringArray(baseModel.key.columns, headModel.key.columns)
    ) {
      findings.push({
        code: 'unique-key-changed',
        model_id: modelId,
        base_columns: baseModel.key.columns,
        head_columns: headModel.key.columns,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  findings.sort((a, b) => compareId(a.model_id, b.model_id) || compareId(a.code, b.code));
  diagnostics.sort(
    (a, b) =>
      compareId(a.model_id, b.model_id) ||
      compareId(a.side, b.side) ||
      compareId(a.code, b.code) ||
      compareId(a.reason, b.reason),
  );

  return {
    validatorVersion: DBT_INCREMENTAL_KEY_DRIFT_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}
