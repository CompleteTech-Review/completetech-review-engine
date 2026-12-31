export const DBT_SEED_HEADER_CONTRACTS_VERSION = '1.0.0';

const RECORD_LIMIT = 5000;
const HEADER_LIMIT = 20000;
const REFERENCE_LIMIT = 20000;

export interface DbtSeedHeaderModel {
  readonly unique_id: string;
  readonly path: string;
}

export interface DbtSeedHeaderSeed {
  readonly unique_id: string;
  /** Complete, normalized column names from the caller's seed header. */
  readonly columns: readonly string[];
}

export interface DbtSeedColumnReference {
  readonly model_id: string;
  readonly seed_id: string;
  readonly column: string;
  readonly line: number;
}

export interface DbtSeedHeaderSnapshot {
  readonly models: readonly DbtSeedHeaderModel[];
  readonly seeds: readonly DbtSeedHeaderSeed[];
  readonly references: readonly DbtSeedColumnReference[];
}

export interface DbtSeedHeaderDiagnostic {
  readonly code: 'unresolved-column' | 'ambiguous-header';
  readonly model_id: string;
  readonly seed_id: string;
  readonly column: string;
  readonly model_path: string;
  readonly line: number;
  readonly evidenceLevel: 'model_inferred';
}

interface ValidatedSnapshot {
  readonly models: Map<string, DbtSeedHeaderModel>;
  readonly headers: Map<string, Map<string, number>>;
  readonly references: Map<string, DbtSeedColumnReference>;
}

const invalid = () => new Error('invalid dbt seed header input');
const idOk = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
  value.split('/').every((part) => part && part !== '.' && part !== '..');
const columnOk = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 128 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);
const canonical = (value: string) => value.toLowerCase();
const refKey = (modelId: string, seedId: string, column: string) =>
  `${modelId}\u0000${seedId}\u0000${canonical(column)}`;

function validateSnapshot(value: unknown): ValidatedSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const snapshot = value as Partial<DbtSeedHeaderSnapshot>;
  if (
    !Array.isArray(snapshot.models) ||
    !Array.isArray(snapshot.seeds) ||
    !Array.isArray(snapshot.references) ||
    snapshot.models.length + snapshot.seeds.length > RECORD_LIMIT ||
    snapshot.references.length > REFERENCE_LIMIT
  )
    throw invalid();

  const models = new Map<string, DbtSeedHeaderModel>();
  for (const model of snapshot.models) {
    if (
      !model ||
      typeof model !== 'object' ||
      Array.isArray(model) ||
      !idOk(model.unique_id) ||
      !model.unique_id.startsWith('model.') ||
      typeof model.path !== 'string' ||
      model.path.length === 0 ||
      model.path.length > 1024 ||
      model.path.startsWith('/') ||
      model.path.split('/').some((part: string) => part === '..') ||
      models.has(model.unique_id)
    )
      throw invalid();
    models.set(model.unique_id, model);
  }

  const headers = new Map<string, Map<string, number>>();
  let headerCount = 0;
  for (const seed of snapshot.seeds) {
    if (
      !seed ||
      typeof seed !== 'object' ||
      Array.isArray(seed) ||
      !idOk(seed.unique_id) ||
      !seed.unique_id.startsWith('seed.') ||
      !Array.isArray(seed.columns) ||
      headers.has(seed.unique_id)
    )
      throw invalid();
    const counts = new Map<string, number>();
    for (const column of seed.columns) {
      if (!columnOk(column)) throw invalid();
      const key = canonical(column);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (++headerCount > HEADER_LIMIT) throw invalid();
    }
    headers.set(seed.unique_id, counts);
  }

  const references = new Map<string, DbtSeedColumnReference>();
  for (const reference of snapshot.references) {
    if (
      !reference ||
      typeof reference !== 'object' ||
      Array.isArray(reference) ||
      !idOk(reference.model_id) ||
      !models.has(reference.model_id) ||
      !idOk(reference.seed_id) ||
      !headers.has(reference.seed_id) ||
      !columnOk(reference.column) ||
      !Number.isSafeInteger(reference.line) ||
      reference.line < 1
    )
      throw invalid();
    const key = refKey(reference.model_id, reference.seed_id, reference.column);
    if (references.has(key)) throw invalid();
    references.set(key, reference);
  }
  return { models, headers, references };
}

/** Compare complete caller-observed seed headers and explicit model/seed column references. */
export function compareDbtSeedHeaderContracts(input: {
  readonly before: DbtSeedHeaderSnapshot;
  readonly after: DbtSeedHeaderSnapshot;
}): {
  readonly validatorVersion: typeof DBT_SEED_HEADER_CONTRACTS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly DbtSeedHeaderDiagnostic[];
} {
  if (!input || typeof input !== 'object') throw invalid();
  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);
  const diagnostics: DbtSeedHeaderDiagnostic[] = [];
  for (const [key, reference] of after.references) {
    if (!before.references.has(key)) continue;
    const model = after.models.get(reference.model_id);
    const count = after.headers.get(reference.seed_id)?.get(canonical(reference.column)) ?? 0;
    const beforeCount =
      before.headers.get(reference.seed_id)?.get(canonical(reference.column)) ?? 0;
    if (!model || beforeCount !== 1 || count === 1) continue;
    diagnostics.push({
      code: count > 1 ? 'ambiguous-header' : 'unresolved-column',
      model_id: reference.model_id,
      seed_id: reference.seed_id,
      column: reference.column,
      model_path: model.path,
      line: reference.line,
      evidenceLevel: 'model_inferred',
    });
  }
  diagnostics.sort(
    (a, b) =>
      a.model_id.localeCompare(b.model_id) ||
      a.seed_id.localeCompare(b.seed_id) ||
      canonical(a.column).localeCompare(canonical(b.column)) ||
      a.code.localeCompare(b.code) ||
      a.model_path.localeCompare(b.model_path) ||
      a.line - b.line,
  );
  return {
    validatorVersion: DBT_SEED_HEADER_CONTRACTS_VERSION,
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
