/**
 * Compares effective merge update column sets on retained incremental dbt models
 * using caller-decoded manifest metadata. Does not parse SQL, query a warehouse,
 * run dbt, or make policy decisions.
 */
export const DBT_INCREMENTAL_UPDATE_COLUMN_LOSS_VERSION = '1.0.0';

const MODEL_LIMIT = 5000;
const KEY_COLUMN_LIMIT = 100;
const COLUMN_LIST_LIMIT = 1000;
const TOTAL_COLUMN_ENTRIES_LIMIT = 20000;
const ID_LENGTH_LIMIT = 512;
const SOURCE_REF_LENGTH_LIMIT = 512;
const COLUMN_NAME_LENGTH_LIMIT = 128;
const MATERIALIZATION_LENGTH_LIMIT = 64;
const STRATEGY_LENGTH_LIMIT = 64;

const MODEL_ID_RE = /^model\.[A-Za-z0-9_][A-Za-z0-9_-]*\.[A-Za-z0-9_][A-Za-z0-9_-]*$/;
const COLUMN_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SOURCE_REF_RE = /^[A-Za-z0-9_.-][A-Za-z0-9_./:-]*$/;

const KNOWN_NON_INCREMENTAL_MATERIALIZATIONS = new Set([
  'table',
  'view',
  'ephemeral',
  'materialized_view',
]);

export interface DbtIncrementalUpdateColumnConfig {
  /** Caller-resolved effective materialization. null or undefined means unavailable. */
  readonly materialized?: string | null;
  /** Caller-resolved effective incremental strategy. null or undefined means unavailable. */
  readonly incremental_strategy?: string | null;
  /** Set to false when inherited incremental_strategy could not be resolved by the caller. */
  readonly incremental_strategy_resolved?: boolean;
  /** Set to false when adapter-specific merge behavior could not be resolved by the caller. */
  readonly adapter_behavior_resolved?: boolean;
  /** Caller-resolved effective unique_key. null means explicitly absent; undefined means unavailable. */
  readonly unique_key?: string | readonly string[] | null;
  /** Set to false when inherited unique_key could not be resolved by the caller. */
  readonly unique_key_resolved?: boolean;
  /** Caller-resolved effective merge_update_columns allowlist. null means explicitly absent/unset. */
  readonly merge_update_columns?: readonly string[] | null;
  /** Set to false when inherited merge_update_columns could not be resolved by the caller. */
  readonly merge_update_columns_resolved?: boolean;
  /** Caller-resolved effective merge_exclude_columns denylist. null means explicitly absent/unset. */
  readonly merge_exclude_columns?: readonly string[] | null;
  /** Set to false when inherited merge_exclude_columns could not be resolved by the caller. */
  readonly merge_exclude_columns_resolved?: boolean;
}

export interface DbtIncrementalUpdateColumnModelRecord {
  readonly unique_id: string;
  readonly resource_type?: 'model';
  readonly package_name?: string;
  /** Optional relative source reference reported with model_inferred findings and diagnostics. */
  readonly source_ref?: string | null;
  /** Caller-resolved effective config. undefined or null means unavailable. */
  readonly config?: DbtIncrementalUpdateColumnConfig | null;
  /** Set to false when inherited config could not be resolved by the caller. */
  readonly config_resolved?: boolean;
  /** Actual caller-resolved output columns. undefined or null means unavailable. */
  readonly output_columns?: readonly string[] | null;
  /** Set to false when output columns could not be resolved by the caller. */
  readonly output_columns_resolved?: boolean;
  /** Caller-resolved classified column names. undefined or null means unavailable. */
  readonly classified_columns?: readonly string[] | null;
  /** Set to false when classification metadata could not be resolved by the caller. */
  readonly classified_columns_resolved?: boolean;
}

export interface DbtIncrementalUpdateColumnManifest {
  readonly models: readonly DbtIncrementalUpdateColumnModelRecord[];
}

export interface DbtIncrementalUpdateColumnSourceRef {
  readonly side: 'base' | 'head';
  readonly path: string;
  readonly evidenceLevel: 'model_inferred';
}

export type DbtIncrementalMergeMode = 'all' | 'include' | 'exclude';

export interface DbtIncrementalUpdateColumnLossFinding {
  readonly code: 'classified-column-update-lost';
  readonly model_id: string;
  readonly column: string;
  readonly base_mode: DbtIncrementalMergeMode;
  readonly head_mode: DbtIncrementalMergeMode;
  readonly evidenceLevel: 'model_inferred';
  readonly source_refs: readonly DbtIncrementalUpdateColumnSourceRef[];
}

export type DbtIncrementalUpdateColumnLossDiagnosticCode =
  | 'unavailable-effective-config'
  | 'unsupported-materialization'
  | 'unsupported-incremental-strategy'
  | 'conflicting-merge-column-lists'
  | 'unsupported-column-expression'
  | 'unstable-unique-key';

export type DbtIncrementalUpdateColumnLossDiagnosticReason =
  | 'missing-effective-config'
  | 'unresolved-config'
  | 'missing-materialization'
  | 'missing-incremental-strategy'
  | 'unresolved-incremental-strategy'
  | 'unresolved-adapter-behavior'
  | 'missing-unique-key'
  | 'unresolved-unique-key'
  | 'unique-key-changed'
  | 'unresolved-merge-update-columns'
  | 'unresolved-merge-exclude-columns'
  | 'missing-output-columns'
  | 'unresolved-output-columns'
  | 'missing-classified-columns'
  | 'unresolved-classified-columns'
  | 'both-include-and-exclude-present'
  | 'sql-expression'
  | 'unsupported-materialization'
  | 'unsupported-incremental-strategy';

export interface DbtIncrementalUpdateColumnLossDiagnostic {
  readonly code: DbtIncrementalUpdateColumnLossDiagnosticCode;
  readonly model_id: string;
  readonly side: 'base' | 'head';
  readonly reason: DbtIncrementalUpdateColumnLossDiagnosticReason;
  readonly evidenceLevel: 'model_inferred';
  readonly source_refs: readonly DbtIncrementalUpdateColumnSourceRef[];
}

type NormalizedKey =
  | { readonly state: 'columns'; readonly columns: readonly string[] }
  | { readonly state: 'removed' }
  | {
      readonly state: 'unavailable';
      readonly reason: 'missing-unique-key' | 'unresolved-unique-key';
    }
  | { readonly state: 'sql-expression' };

type NormalizedColumnList =
  | { readonly state: 'columns'; readonly columns: readonly string[] }
  | { readonly state: 'absent' }
  | { readonly state: 'unavailable' }
  | { readonly state: 'sql-expression' };

type NormalizedModel =
  | {
      readonly state: 'unavailable';
      readonly reason: DbtIncrementalUpdateColumnLossDiagnosticReason;
      readonly sourceRef: string | null;
    }
  | {
      readonly state: 'diagnostic';
      readonly code: DbtIncrementalUpdateColumnLossDiagnosticCode;
      readonly reason: DbtIncrementalUpdateColumnLossDiagnosticReason;
      readonly sourceRef: string | null;
    }
  | { readonly state: 'non-incremental'; readonly sourceRef: string | null }
  | {
      readonly state: 'merge';
      readonly sourceRef: string | null;
      readonly key: readonly string[];
      readonly mode: DbtIncrementalMergeMode;
      readonly outputColumns: ReadonlySet<string>;
      readonly classifiedColumns: ReadonlySet<string>;
      readonly updatedColumns: ReadonlySet<string>;
    };

const invalid = (detail?: string) =>
  new Error(
    detail
      ? `invalid dbt incremental update column loss input: ${detail}`
      : 'invalid dbt incremental update column loss input',
  );

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidModelId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= ID_LENGTH_LIMIT && MODEL_ID_RE.test(value);
}

function isValidSourceRef(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > SOURCE_REF_LENGTH_LIMIT) {
    return false;
  }
  if (value.startsWith('/') || !SOURCE_REF_RE.test(value)) {
    return false;
  }
  return value
    .split('/')
    .every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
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

function buildSourceRefs(
  baseRef: string | null,
  headRef: string | null,
): readonly DbtIncrementalUpdateColumnSourceRef[] {
  const refs: DbtIncrementalUpdateColumnSourceRef[] = [];
  if (baseRef !== null) {
    refs.push({ side: 'base', path: baseRef, evidenceLevel: 'model_inferred' });
  }
  if (headRef !== null) {
    refs.push({ side: 'head', path: headRef, evidenceLevel: 'model_inferred' });
  }
  return refs;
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
    if (state.totalColumns > TOTAL_COLUMN_ENTRIES_LIMIT) {
      throw invalid('total column entry limit exceeded');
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
      if (state.totalColumns > TOTAL_COLUMN_ENTRIES_LIMIT) {
        throw invalid('total column entry limit exceeded');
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

function normalizeColumnList(
  value: unknown,
  resolved: unknown,
  options: { readonly field: string; readonly allowEmpty: boolean },
  state: { totalColumns: number },
): NormalizedColumnList {
  if (resolved !== undefined && typeof resolved !== 'boolean') {
    throw invalid(`invalid ${options.field}_resolved flag`);
  }
  if (resolved === false) {
    return { state: 'unavailable' };
  }
  if (value === undefined || value === null) {
    return { state: 'absent' };
  }
  if (!Array.isArray(value)) {
    throw invalid(`malformed ${options.field}`);
  }
  if (!options.allowEmpty && value.length === 0) {
    throw invalid(`empty ${options.field} array`);
  }
  if (value.length > COLUMN_LIST_LIMIT) {
    throw invalid(`${options.field} count limit exceeded`);
  }
  const deduped = new Set<string>();
  let hasExpression = false;
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.trim().length === 0) {
      throw invalid(`malformed ${options.field} entry`);
    }
    state.totalColumns += 1;
    if (state.totalColumns > TOTAL_COLUMN_ENTRIES_LIMIT) {
      throw invalid('total column entry limit exceeded');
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

function normalizeModelRecord(
  record: unknown,
  state: { totalColumns: number },
): { readonly unique_id: string; readonly model: NormalizedModel } {
  if (!isPlainObject(record)) throw invalid('malformed model record');
  const {
    unique_id,
    resource_type,
    package_name,
    source_ref,
    config,
    config_resolved,
    output_columns,
    output_columns_resolved,
    classified_columns,
    classified_columns_resolved,
  } = record;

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

  let sourceRef: string | null = null;
  if (source_ref !== undefined && source_ref !== null) {
    if (!isValidSourceRef(source_ref)) {
      throw invalid('invalid source_ref');
    }
    sourceRef = source_ref;
  }

  if (config_resolved !== undefined && typeof config_resolved !== 'boolean') {
    throw invalid('invalid config_resolved flag');
  }
  if (config_resolved === false) {
    return { unique_id, model: { state: 'unavailable', reason: 'unresolved-config', sourceRef } };
  }
  if (config === undefined || config === null) {
    return {
      unique_id,
      model: { state: 'unavailable', reason: 'missing-effective-config', sourceRef },
    };
  }
  if (!isPlainObject(config)) throw invalid('malformed config object');

  const {
    materialized,
    incremental_strategy,
    incremental_strategy_resolved,
    adapter_behavior_resolved,
    unique_key,
    unique_key_resolved,
    merge_update_columns,
    merge_update_columns_resolved,
    merge_exclude_columns,
    merge_exclude_columns_resolved,
  } = config;

  if (materialized === undefined || materialized === null) {
    return {
      unique_id,
      model: { state: 'unavailable', reason: 'missing-materialization', sourceRef },
    };
  }
  if (
    typeof materialized !== 'string' ||
    materialized.length === 0 ||
    materialized.length > MATERIALIZATION_LENGTH_LIMIT
  ) {
    throw invalid('invalid materialized value');
  }
  if (KNOWN_NON_INCREMENTAL_MATERIALIZATIONS.has(materialized)) {
    return { unique_id, model: { state: 'non-incremental', sourceRef } };
  }
  if (materialized !== 'incremental') {
    return {
      unique_id,
      model: {
        state: 'diagnostic',
        code: 'unsupported-materialization',
        reason: 'unsupported-materialization',
        sourceRef,
      },
    };
  }

  if (
    incremental_strategy_resolved !== undefined &&
    typeof incremental_strategy_resolved !== 'boolean'
  ) {
    throw invalid('invalid incremental_strategy_resolved flag');
  }
  if (incremental_strategy_resolved === false) {
    return {
      unique_id,
      model: { state: 'unavailable', reason: 'unresolved-incremental-strategy', sourceRef },
    };
  }
  if (incremental_strategy === undefined || incremental_strategy === null) {
    return {
      unique_id,
      model: { state: 'unavailable', reason: 'missing-incremental-strategy', sourceRef },
    };
  }
  if (
    typeof incremental_strategy !== 'string' ||
    incremental_strategy.length === 0 ||
    incremental_strategy.length > STRATEGY_LENGTH_LIMIT
  ) {
    throw invalid('invalid incremental_strategy value');
  }
  if (incremental_strategy !== 'merge') {
    return {
      unique_id,
      model: {
        state: 'diagnostic',
        code: 'unsupported-incremental-strategy',
        reason: 'unsupported-incremental-strategy',
        sourceRef,
      },
    };
  }

  if (adapter_behavior_resolved !== undefined && typeof adapter_behavior_resolved !== 'boolean') {
    throw invalid('invalid adapter_behavior_resolved flag');
  }
  if (adapter_behavior_resolved === false) {
    return {
      unique_id,
      model: { state: 'unavailable', reason: 'unresolved-adapter-behavior', sourceRef },
    };
  }

  const key = normalizeUniqueKey(unique_key, unique_key_resolved, state);
  if (key.state === 'unavailable') {
    return { unique_id, model: { state: 'unavailable', reason: key.reason, sourceRef } };
  }
  if (key.state === 'removed') {
    return {
      unique_id,
      model: {
        state: 'diagnostic',
        code: 'unstable-unique-key',
        reason: 'missing-unique-key',
        sourceRef,
      },
    };
  }
  if (key.state === 'sql-expression') {
    return {
      unique_id,
      model: {
        state: 'diagnostic',
        code: 'unsupported-column-expression',
        reason: 'sql-expression',
        sourceRef,
      },
    };
  }

  const includeList = normalizeColumnList(
    merge_update_columns,
    merge_update_columns_resolved,
    { field: 'merge_update_columns', allowEmpty: false },
    state,
  );
  if (includeList.state === 'unavailable') {
    return {
      unique_id,
      model: { state: 'unavailable', reason: 'unresolved-merge-update-columns', sourceRef },
    };
  }
  if (includeList.state === 'sql-expression') {
    return {
      unique_id,
      model: {
        state: 'diagnostic',
        code: 'unsupported-column-expression',
        reason: 'sql-expression',
        sourceRef,
      },
    };
  }

  const excludeList = normalizeColumnList(
    merge_exclude_columns,
    merge_exclude_columns_resolved,
    { field: 'merge_exclude_columns', allowEmpty: false },
    state,
  );
  if (excludeList.state === 'unavailable') {
    return {
      unique_id,
      model: { state: 'unavailable', reason: 'unresolved-merge-exclude-columns', sourceRef },
    };
  }
  if (excludeList.state === 'sql-expression') {
    return {
      unique_id,
      model: {
        state: 'diagnostic',
        code: 'unsupported-column-expression',
        reason: 'sql-expression',
        sourceRef,
      },
    };
  }

  if (includeList.state === 'columns' && excludeList.state === 'columns') {
    return {
      unique_id,
      model: {
        state: 'diagnostic',
        code: 'conflicting-merge-column-lists',
        reason: 'both-include-and-exclude-present',
        sourceRef,
      },
    };
  }

  const outputs = normalizeColumnList(
    output_columns,
    output_columns_resolved,
    { field: 'output_columns', allowEmpty: true },
    state,
  );
  if (outputs.state === 'unavailable') {
    return {
      unique_id,
      model: { state: 'unavailable', reason: 'unresolved-output-columns', sourceRef },
    };
  }
  if (outputs.state === 'absent') {
    return {
      unique_id,
      model: { state: 'unavailable', reason: 'missing-output-columns', sourceRef },
    };
  }
  if (outputs.state === 'sql-expression') {
    return {
      unique_id,
      model: {
        state: 'diagnostic',
        code: 'unsupported-column-expression',
        reason: 'sql-expression',
        sourceRef,
      },
    };
  }

  const classified = normalizeColumnList(
    classified_columns,
    classified_columns_resolved,
    { field: 'classified_columns', allowEmpty: true },
    state,
  );
  if (classified.state === 'unavailable') {
    return {
      unique_id,
      model: { state: 'unavailable', reason: 'unresolved-classified-columns', sourceRef },
    };
  }
  if (classified.state === 'absent') {
    return {
      unique_id,
      model: { state: 'unavailable', reason: 'missing-classified-columns', sourceRef },
    };
  }
  if (classified.state === 'sql-expression') {
    return {
      unique_id,
      model: {
        state: 'diagnostic',
        code: 'unsupported-column-expression',
        reason: 'sql-expression',
        sourceRef,
      },
    };
  }

  const outputColumns = new Set(outputs.columns);
  const classifiedColumns = new Set(classified.columns);
  const updatedColumns = new Set<string>();

  let mode: DbtIncrementalMergeMode = 'all';
  if (includeList.state === 'columns') {
    mode = 'include';
    for (const column of includeList.columns) {
      if (outputColumns.has(column)) {
        updatedColumns.add(column);
      }
    }
  } else if (excludeList.state === 'columns') {
    mode = 'exclude';
    const excluded = new Set(excludeList.columns);
    for (const column of outputColumns) {
      if (!excluded.has(column)) {
        updatedColumns.add(column);
      }
    }
  } else {
    for (const column of outputColumns) {
      updatedColumns.add(column);
    }
  }

  return {
    unique_id,
    model: {
      state: 'merge',
      sourceRef,
      key: key.columns,
      mode,
      outputColumns,
      classifiedColumns,
      updatedColumns,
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
  sourceRefs: readonly DbtIncrementalUpdateColumnSourceRef[],
): DbtIncrementalUpdateColumnLossDiagnostic | null {
  if (model.state === 'unavailable') {
    return {
      code: 'unavailable-effective-config',
      model_id: modelId,
      side,
      reason: model.reason,
      evidenceLevel: 'model_inferred',
      source_refs: sourceRefs,
    };
  }
  if (model.state === 'diagnostic') {
    return {
      code: model.code,
      model_id: modelId,
      side,
      reason: model.reason,
      evidenceLevel: 'model_inferred',
      source_refs: sourceRefs,
    };
  }
  return null;
}

/**
 * Compares caller-decoded effective merge update column sets on retained incremental dbt models.
 * Reports classified non-key columns that were updated on base, still exist in head output,
 * and are no longer updated on head. Does not parse SQL, query a warehouse, run dbt, or make
 * policy decisions.
 */
export function compareDbtIncrementalUpdateColumnLoss(input: {
  readonly base: DbtIncrementalUpdateColumnManifest;
  readonly head: DbtIncrementalUpdateColumnManifest;
}): {
  readonly validatorVersion: typeof DBT_INCREMENTAL_UPDATE_COLUMN_LOSS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtIncrementalUpdateColumnLossFinding[];
  readonly diagnostics: readonly DbtIncrementalUpdateColumnLossDiagnostic[];
} {
  if (!isPlainObject(input)) throw invalid();
  const base = indexManifest(input.base);
  const head = indexManifest(input.head);

  const findings: DbtIncrementalUpdateColumnLossFinding[] = [];
  const diagnostics: DbtIncrementalUpdateColumnLossDiagnostic[] = [];

  for (const [modelId, baseModel] of base) {
    const headModel = head.get(modelId);
    if (!headModel) continue;

    if (baseModel.state === 'non-incremental' || headModel.state === 'non-incremental') {
      continue;
    }

    const sourceRefs = buildSourceRefs(baseModel.sourceRef, headModel.sourceRef);
    const baseDiag = modelDiagnostic(modelId, 'base', baseModel, sourceRefs);
    const headDiag = modelDiagnostic(modelId, 'head', headModel, sourceRefs);
    if (baseDiag || headDiag) {
      if (baseDiag) diagnostics.push(baseDiag);
      if (headDiag) diagnostics.push(headDiag);
      continue;
    }

    if (baseModel.state !== 'merge' || headModel.state !== 'merge') {
      continue;
    }

    if (!sameStringArray(baseModel.key, headModel.key)) {
      diagnostics.push({
        code: 'unstable-unique-key',
        model_id: modelId,
        side: 'head',
        reason: 'unique-key-changed',
        evidenceLevel: 'model_inferred',
        source_refs: sourceRefs,
      });
      continue;
    }

    const keyColumns = new Set(baseModel.key);
    for (const column of baseModel.updatedColumns) {
      if (keyColumns.has(column)) continue;
      if (!baseModel.classifiedColumns.has(column)) continue;
      if (!headModel.outputColumns.has(column)) continue;
      if (headModel.updatedColumns.has(column)) continue;

      findings.push({
        code: 'classified-column-update-lost',
        model_id: modelId,
        column,
        base_mode: baseModel.mode,
        head_mode: headModel.mode,
        evidenceLevel: 'model_inferred',
        source_refs: sourceRefs,
      });
    }
  }

  findings.sort(
    (a, b) =>
      compareId(a.model_id, b.model_id) ||
      compareId(a.column, b.column) ||
      compareId(a.code, b.code),
  );
  diagnostics.sort(
    (a, b) =>
      compareId(a.model_id, b.model_id) ||
      compareId(a.side, b.side) ||
      compareId(a.code, b.code) ||
      compareId(a.reason, b.reason),
  );

  return {
    validatorVersion: DBT_INCREMENTAL_UPDATE_COLUMN_LOSS_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}
