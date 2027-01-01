/** Compares caller-resolved dbt incremental key protections without running dbt. */
export const DBT_INCREMENTAL_KEY_NULLABILITY_VERSION = '1.0.0';

export interface DbtIncrementalKeyNullabilityModel {
  readonly unique_id: string;
  readonly materialization: string;
  /** Effective unique_key after caller-side dbt config resolution. */
  readonly unique_key?: string | readonly string[] | null;
  /** Complete inventory of model columns and declared not-null constraints. */
  readonly columns?: readonly { readonly name: string; readonly not_null: boolean }[];
  /** Complete direct test inventory, with effective enabled state. */
  readonly tests?: readonly {
    readonly unique_id: string;
    readonly column_name: string;
    readonly test_type: string;
    readonly enabled: boolean;
  }[];
}

export interface DbtIncrementalKeyNullabilityManifest {
  readonly models: readonly DbtIncrementalKeyNullabilityModel[];
  readonly complete: boolean;
}

export interface DbtIncrementalKeyNullabilityFinding {
  readonly code: 'key-component-protection-lost';
  readonly model_id: string;
  readonly column: string;
  readonly lost: readonly ('declared-not-null-constraint' | 'direct-not-null-test')[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtIncrementalKeyNullabilityDiagnostic {
  readonly code:
    | 'incomplete-inventory'
    | 'non-incremental-model'
    | 'missing-key-metadata'
    | 'expression-key'
    | 'key-changed'
    | 'incomplete-column-inventory'
    | 'incomplete-test-inventory'
    | 'missing-column-metadata'
    | 'missing-test-metadata';
  readonly model_id?: string;
  readonly side?: 'base' | 'head';
  readonly evidenceLevel: 'model_inferred';
}

type ProtectionModel = {
  materialization: string;
  key?: string[] | 'expression' | null;
  columns?: Map<string, boolean>;
  tests?: Map<string, boolean>;
};
const LIMIT = 5000;
const invalid = () => new Error('invalid dbt incremental key nullability input');
const plain = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const idOk = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length > 0 &&
  v.length <= 512 &&
  /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(v) &&
  v.split('/').every((p) => p && p !== '.' && p !== '..');
const columnOk = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(v);

function index(value: unknown): { complete: boolean; models: Map<string, ProtectionModel> } {
  if (
    !plain(value) ||
    typeof value['complete'] !== 'boolean' ||
    !Array.isArray(value['models']) ||
    value['models'].length > LIMIT
  )
    throw invalid();
  const models = new Map<string, ProtectionModel>();
  for (const raw of value['models']) {
    if (
      !plain(raw) ||
      !idOk(raw['unique_id']) ||
      models.has(raw['unique_id']) ||
      typeof raw['materialization'] !== 'string'
    )
      throw invalid();
    const model: ProtectionModel = { materialization: raw['materialization'] };
    const key = raw['unique_key'];
    if (key !== undefined && key !== null) {
      const parts = typeof key === 'string' ? [key] : Array.isArray(key) ? key : null;
      if (
        !parts ||
        !parts.length ||
        parts.some((part) => typeof part !== 'string' || !part.length || part.length > 512)
      )
        throw invalid();
      if (parts.some((part) => /[^A-Za-z0-9_]/.test(part as string))) model.key = 'expression';
      else {
        const normalized = (parts as string[]).map((part) => part.trim());
        if (
          normalized.some((part) => !columnOk(part)) ||
          new Set(normalized).size !== normalized.length
        )
          throw invalid();
        model.key = normalized.sort();
      }
    } else if (key === null) model.key = null;
    if (raw['columns'] !== undefined) {
      if (!Array.isArray(raw['columns'])) throw invalid();
      const columns = new Map<string, boolean>();
      for (const item of raw['columns']) {
        if (
          !plain(item) ||
          !columnOk(item['name']) ||
          typeof item['not_null'] !== 'boolean' ||
          columns.has(item['name'])
        )
          throw invalid();
        columns.set(item['name'], item['not_null']);
      }
      model.columns = columns;
    }
    if (raw['tests'] !== undefined) {
      if (!Array.isArray(raw['tests'])) throw invalid();
      const tests = new Map<string, boolean>();
      for (const item of raw['tests']) {
        if (
          !plain(item) ||
          !idOk(item['unique_id']) ||
          !columnOk(item['column_name']) ||
          typeof item['test_type'] !== 'string' ||
          typeof item['enabled'] !== 'boolean'
        )
          throw invalid();
        if (item['test_type'] === 'not_null' && item['enabled'])
          tests.set(item['column_name'], true);
      }
      model.tests = tests;
    }
    models.set(raw['unique_id'], model);
  }
  return { complete: value['complete'], models };
}

/** Finds protection losses for retained, unchanged, column-based incremental unique keys. */
export function compareDbtIncrementalKeyNullability(input: {
  readonly base: DbtIncrementalKeyNullabilityManifest;
  readonly head: DbtIncrementalKeyNullabilityManifest;
}): {
  readonly validatorVersion: typeof DBT_INCREMENTAL_KEY_NULLABILITY_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly status: 'complete' | 'inconclusive';
  readonly findings: readonly DbtIncrementalKeyNullabilityFinding[];
  readonly diagnostics: readonly DbtIncrementalKeyNullabilityDiagnostic[];
} {
  if (!plain(input)) throw invalid();
  const base = index(input.base);
  const head = index(input.head);
  const diagnostics: DbtIncrementalKeyNullabilityDiagnostic[] = [];
  const findings: DbtIncrementalKeyNullabilityFinding[] = [];
  if (!base.complete)
    diagnostics.push({
      code: 'incomplete-inventory',
      side: 'base',
      evidenceLevel: 'model_inferred',
    });
  if (!head.complete)
    diagnostics.push({
      code: 'incomplete-inventory',
      side: 'head',
      evidenceLevel: 'model_inferred',
    });
  for (const [modelId, before] of base.models) {
    const after = head.models.get(modelId);
    if (!after) continue;
    if (before.materialization !== 'incremental' || after.materialization !== 'incremental') {
      diagnostics.push({
        code: 'non-incremental-model',
        model_id: modelId,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (
      before.key === null ||
      before.key === undefined ||
      after.key === null ||
      after.key === undefined
    ) {
      diagnostics.push({
        code: 'missing-key-metadata',
        model_id: modelId,
        side: before.key === null || before.key === undefined ? 'base' : 'head',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (before.key === 'expression' || after.key === 'expression') {
      diagnostics.push({
        code: 'expression-key',
        model_id: modelId,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (before.key.join('\0') !== after.key.join('\0')) {
      diagnostics.push({ code: 'key-changed', model_id: modelId, evidenceLevel: 'model_inferred' });
      continue;
    }
    for (const column of after.key) {
      if (!before.columns || !after.columns) {
        diagnostics.push({
          code: 'incomplete-column-inventory',
          model_id: modelId,
          side: !before.columns ? 'base' : 'head',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      if (!before.tests || !after.tests) {
        diagnostics.push({
          code: 'incomplete-test-inventory',
          model_id: modelId,
          side: !before.tests ? 'base' : 'head',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      if (!before.columns.has(column) || !after.columns.has(column)) {
        diagnostics.push({
          code: 'missing-column-metadata',
          model_id: modelId,
          side: !before.columns.has(column) ? 'base' : 'head',
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      const lost: ('declared-not-null-constraint' | 'direct-not-null-test')[] = [];
      if (before.columns.get(column) && !after.columns.get(column))
        lost.push('declared-not-null-constraint');
      if (before.tests.get(column) && !after.tests.get(column)) lost.push('direct-not-null-test');
      if (lost.length)
        findings.push({
          code: 'key-component-protection-lost',
          model_id: modelId,
          column,
          lost,
          evidenceLevel: 'model_inferred',
        });
    }
  }
  findings.sort((a, b) => a.model_id.localeCompare(b.model_id) || a.column.localeCompare(b.column));
  diagnostics.sort(
    (a, b) =>
      (a.model_id ?? '').localeCompare(b.model_id ?? '') ||
      a.code.localeCompare(b.code) ||
      (a.side ?? '').localeCompare(b.side ?? ''),
  );
  return {
    validatorVersion: DBT_INCREMENTAL_KEY_NULLABILITY_VERSION,
    evidenceLevel: 'model_inferred',
    status: diagnostics.length ? 'inconclusive' : 'complete',
    findings,
    diagnostics,
  };
}
