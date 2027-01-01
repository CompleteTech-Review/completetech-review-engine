/** Compares effective dbt merge keys with caller-supplied projected column inventories. */

const MODEL_LIMIT = 5000;
const COLUMN_LIMIT = 20000;
const MODEL_ID =
  /^model\.[A-Za-z0-9_][A-Za-z0-9_-]*\.[A-Za-z0-9_][A-Za-z0-9_-]*(?:\.v[1-9][0-9]*)?$/;
const COLUMN_ID = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface DbtKeyColumnRemovalModel {
  readonly unique_id: string;
  readonly config?: {
    readonly materialized?: string | null;
    readonly unique_key?: string | readonly string[] | null;
  } | null;
  readonly config_resolved?: boolean;
}

export interface DbtKeyColumnRemovalSide {
  readonly manifest: { readonly models: readonly DbtKeyColumnRemovalModel[] };
  /** columns: null means SQL projection is unknown; missing entry means unavailable metadata. */
  readonly projections: readonly {
    readonly unique_id: string;
    readonly columns: readonly string[] | null;
  }[];
}

export interface DbtKeyColumnRemovalFinding {
  readonly model_id: string;
  /** Zero-based position in the scalar or ordered composite unique_key. */
  readonly key_position: number;
  readonly column: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtKeyColumnRemovalDiagnostic {
  readonly code: 'inconclusive';
  readonly model_id: string;
  readonly side: 'base' | 'head';
  /** Zero-based key component position, or null when key metadata is unavailable. */
  readonly key_position: number | null;
  readonly reason:
    | 'projection-unavailable'
    | 'unknown-projection'
    | 'unavailable-effective-config'
    | 'sql-expression'
    | 'unsupported-materialization';
  readonly evidenceLevel: 'model_inferred';
}

type KeyState =
  | { kind: 'columns'; columns: readonly string[] }
  | { kind: 'unavailable' }
  | { kind: 'expression'; key_position: number };
type ModelState =
  { kind: 'other' } | { kind: 'unsupported' } | { kind: 'incremental'; key: KeyState };
const invalid = () => new Error('invalid dbt incremental key column removal input');
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const normalized = (s: string) => s.toLowerCase();

function parseSide(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const side = value as DbtKeyColumnRemovalSide;
  if (
    !side.manifest ||
    !Array.isArray(side.manifest.models) ||
    side.manifest.models.length > MODEL_LIMIT ||
    !Array.isArray(side.projections) ||
    side.projections.length > MODEL_LIMIT
  )
    throw invalid();
  const models = new Map<string, ModelState>();
  const projections = new Map<string, readonly string[] | null>();
  let count = 0;
  for (const record of side.manifest.models) {
    if (
      !record ||
      typeof record !== 'object' ||
      typeof record.unique_id !== 'string' ||
      !MODEL_ID.test(record.unique_id) ||
      record.unique_id.length > 512 ||
      models.has(normalized(record.unique_id))
    )
      throw invalid();
    let state: ModelState;
    if (record.config_resolved === false || record.config == null)
      state = { kind: 'incremental', key: { kind: 'unavailable' } };
    else {
      if (typeof record.config !== 'object' || Array.isArray(record.config)) throw invalid();
      const { materialized, unique_key } = record.config;
      if (materialized === undefined || materialized === null)
        state = { kind: 'incremental', key: { kind: 'unavailable' } };
      else if (typeof materialized !== 'string') throw invalid();
      else if (materialized !== 'incremental')
        state = ['table', 'view', 'ephemeral', 'materialized_view'].includes(materialized)
          ? { kind: 'other' }
          : { kind: 'unsupported' };
      else if (unique_key === undefined)
        state = { kind: 'incremental', key: { kind: 'unavailable' } };
      else if (unique_key === null) state = { kind: 'incremental', key: { kind: 'unavailable' } };
      else {
        const entries = typeof unique_key === 'string' ? [unique_key] : unique_key;
        if (!Array.isArray(entries) || entries.length === 0 || entries.length > 100)
          throw invalid();
        const columns: string[] = [];
        let expressionPosition: number | undefined;
        for (const [position, column] of entries.entries()) {
          if (typeof column !== 'string' || !column.trim()) throw invalid();
          if (++count > COLUMN_LIMIT) throw invalid();
          if (!COLUMN_ID.test(column) || column.length > 128) expressionPosition ??= position;
          else columns.push(column);
        }
        state = {
          kind: 'incremental',
          key:
            expressionPosition !== undefined
              ? { kind: 'expression', key_position: expressionPosition }
              : { kind: 'columns', columns },
        };
      }
    }
    models.set(normalized(record.unique_id), state);
  }
  for (const item of side.projections) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.unique_id !== 'string' ||
      !MODEL_ID.test(item.unique_id) ||
      item.unique_id.length > 512 ||
      projections.has(normalized(item.unique_id)) ||
      !(item.columns === null || Array.isArray(item.columns))
    )
      throw invalid();
    if (item.columns !== null) {
      const seen = new Set<string>();
      for (const col of item.columns) {
        if (
          typeof col !== 'string' ||
          !COLUMN_ID.test(col) ||
          col.length > 128 ||
          seen.has(normalized(col))
        )
          throw invalid();
        seen.add(normalized(col));
        if (++count > COLUMN_LIMIT) throw invalid();
      }
    }
    projections.set(normalized(item.unique_id), item.columns);
  }
  return { models, projections };
}

/** No SQL parsing or dbt execution is performed; every conclusion is capped at model_inferred. */
export function compareDbtIncrementalKeyColumnRemoval(input: {
  readonly base: DbtKeyColumnRemovalSide;
  readonly head: DbtKeyColumnRemovalSide;
}): {
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtKeyColumnRemovalFinding[];
  readonly diagnostics: readonly DbtKeyColumnRemovalDiagnostic[];
} {
  if (!input || typeof input !== 'object') throw invalid();
  const base = parseSide(input.base);
  const head = parseSide(input.head);
  const findings: DbtKeyColumnRemovalFinding[] = [];
  const diagnostics: DbtKeyColumnRemovalDiagnostic[] = [];
  const diagnostic = (
    model_id: string,
    side: 'base' | 'head',
    reason: DbtKeyColumnRemovalDiagnostic['reason'],
    key_position: number | null = null,
  ) =>
    diagnostics.push({
      code: 'inconclusive',
      model_id,
      side,
      key_position,
      reason,
      evidenceLevel: 'model_inferred',
    });
  for (const [modelId, before] of base.models) {
    const after = head.models.get(modelId);
    if (!after || before.kind === 'other' || after.kind === 'other') continue;
    if (before.kind === 'unsupported' || after.kind === 'unsupported') {
      if (before.kind === 'unsupported') diagnostic(modelId, 'base', 'unsupported-materialization');
      if (after.kind === 'unsupported') diagnostic(modelId, 'head', 'unsupported-materialization');
      continue;
    }
    if (before.key.kind === 'unavailable' || after.key.kind === 'unavailable') {
      if (before.key.kind === 'unavailable')
        diagnostic(modelId, 'base', 'unavailable-effective-config');
      if (after.key.kind === 'unavailable')
        diagnostic(modelId, 'head', 'unavailable-effective-config');
      continue;
    }
    if (before.key.kind === 'expression' || after.key.kind === 'expression') {
      if (before.key.kind === 'expression')
        diagnostic(modelId, 'base', 'sql-expression', before.key.key_position);
      if (after.key.kind === 'expression')
        diagnostic(modelId, 'head', 'sql-expression', after.key.key_position);
      continue;
    }
    if (
      before.key.columns.length !== after.key.columns.length ||
      before.key.columns.some((col, i) => normalized(col) !== normalized(after.key.columns[i]!))
    )
      continue;
    const oldProjection = base.projections.get(modelId);
    const newProjection = head.projections.get(modelId);
    if (oldProjection === undefined || newProjection === undefined) {
      before.key.columns.forEach((_, position) => {
        if (oldProjection === undefined)
          diagnostic(modelId, 'base', 'projection-unavailable', position);
        if (newProjection === undefined)
          diagnostic(modelId, 'head', 'projection-unavailable', position);
      });
      continue;
    }
    if (oldProjection === null || newProjection === null) {
      before.key.columns.forEach((_, position) => {
        if (oldProjection === null) diagnostic(modelId, 'base', 'unknown-projection', position);
        if (newProjection === null) diagnostic(modelId, 'head', 'unknown-projection', position);
      });
      continue;
    }
    const oldColumns = new Set(oldProjection.map(normalized));
    const newColumns = new Set(newProjection.map(normalized));
    before.key.columns.forEach((column, key_position) => {
      if (oldColumns.has(normalized(column)) && !newColumns.has(normalized(column)))
        findings.push({ model_id: modelId, key_position, column, evidenceLevel: 'model_inferred' });
    });
  }
  findings.sort((a, b) => cmp(a.model_id, b.model_id) || a.key_position - b.key_position);
  diagnostics.sort(
    (a, b) => cmp(a.model_id, b.model_id) || cmp(a.side, b.side) || cmp(a.reason, b.reason),
  );
  return { evidenceLevel: 'model_inferred', findings, diagnostics };
}
