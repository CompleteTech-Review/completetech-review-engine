/** Offline comparison of effective nullability for retained composite MATCH FULL foreign keys. */
export type ColumnNullability = 'nullable' | 'nonnullable' | 'unknown';
export type ForeignKeyMatchType = 'FULL' | 'SIMPLE';

export interface CompositeForeignKeyColumn {
  readonly name: string;
  readonly nullability: ColumnNullability;
}

export interface CompositeForeignKeyDefinition {
  readonly table: { readonly schema: string; readonly table: string };
  readonly constraint: string;
  readonly match: ForeignKeyMatchType;
  readonly columns: readonly CompositeForeignKeyColumn[];
}

export interface MigrationCompositeNullabilitySource {
  readonly path: string;
  readonly line: number;
}

export interface MigrationCompositeNullabilityInput {
  readonly before: {
    readonly complete: boolean;
    readonly foreignKeys: readonly CompositeForeignKeyDefinition[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly foreignKeys: readonly CompositeForeignKeyDefinition[];
  };
  readonly sources: readonly MigrationCompositeNullabilitySource[];
}

export interface CompositeForeignKeyNullabilityDiagnostic {
  readonly code: 'composite-match-full-nullability-tightened';
  readonly table: { readonly schema: string; readonly table: string };
  readonly constraint: string;
  readonly match: 'FULL';
  readonly columns: readonly string[];
  readonly tightenedColumns: readonly string[];
  readonly affectedNullableColumns: readonly string[];
  readonly sources: readonly MigrationCompositeNullabilitySource[];
}

const LIMIT = 10000;
const MAX_SOURCES = 100;
const VERSION = '1.0.0';
const NULLABILITIES = new Set<ColumnNullability>(['nullable', 'nonnullable', 'unknown']);
const MATCH_TYPES = new Set<ForeignKeyMatchType>(['FULL', 'SIMPLE']);

function part(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 256 ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  )
    throw new Error('invalid foreign key');
  return value;
}

function qualifiedTable(value: CompositeForeignKeyDefinition['table']) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid foreign key');
  return { schema: part(value.schema), table: part(value.table) };
}

function normalizeForeignKey(value: CompositeForeignKeyDefinition): CompositeForeignKeyDefinition {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid foreign key');
  const table = qualifiedTable(value.table);
  const constraint = part(value.constraint);
  if (typeof value.match !== 'string' || !MATCH_TYPES.has(value.match as ForeignKeyMatchType))
    throw new Error('invalid foreign key');
  if (!Array.isArray(value.columns) || value.columns.length === 0 || value.columns.length > LIMIT)
    throw new Error('invalid foreign key columns');
  const seen = new Set<string>();
  const columns = Array.from(value.columns, (column) => {
    if (!column || typeof column !== 'object' || Array.isArray(column))
      throw new Error('invalid foreign key');
    const name = part(column.name);
    if (seen.has(name)) throw new Error('duplicate foreign key column');
    if (
      typeof column.nullability !== 'string' ||
      !NULLABILITIES.has(column.nullability as ColumnNullability)
    )
      throw new Error('invalid foreign key');
    seen.add(name);
    return { name, nullability: column.nullability };
  });
  return { table, constraint, match: value.match, columns };
}

function constraintKey(value: CompositeForeignKeyDefinition): string {
  return JSON.stringify([value.table.schema, value.table.table, value.constraint]);
}

function sameOrderedMembership(
  before: readonly CompositeForeignKeyColumn[],
  after: readonly CompositeForeignKeyColumn[],
): boolean {
  if (before.length !== after.length) return false;
  for (let i = 0; i < before.length; i++) {
    if (before[i]!.name !== after[i]!.name) return false;
  }
  return true;
}

function normalizeSources(
  value: MigrationCompositeNullabilityInput['sources'],
): readonly MigrationCompositeNullabilitySource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SOURCES)
    throw new Error('invalid source');
  const sources = Array.from(value, (source) => {
    if (
      !source ||
      typeof source.path !== 'string' ||
      source.path.length > 512 ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path
        .split('/')
        .some((segment: string) => !segment || segment === '.' || segment === '..') ||
      !Number.isSafeInteger(source.line) ||
      source.line < 1
    )
      throw new Error('invalid source');
    return { path: source.path, line: source.line };
  }).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line)
      throw new Error('invalid source');
  }
  return sources;
}

function inventory(
  value: MigrationCompositeNullabilityInput['before'],
): Map<string, CompositeForeignKeyDefinition> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.foreignKeys) ||
    value.foreignKeys.length > LIMIT
  )
    throw new Error('invalid inventory');
  const result = new Map<string, CompositeForeignKeyDefinition>();
  for (const entry of value.foreignKeys) {
    const foreignKey = normalizeForeignKey(entry);
    const key = constraintKey(foreignKey);
    if (result.has(key)) throw new Error('duplicate foreign key constraint');
    result.set(key, foreignKey);
  }
  return result;
}

/** Input locations, column nullability and inventory completeness must be established by the caller. */
export function compareMigrationCompositeNullability(input: MigrationCompositeNullabilityInput): {
  readonly conclusive: boolean;
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly CompositeForeignKeyNullabilityDiagnostic[];
} {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const sources = normalizeSources(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  let conclusive = input.before.complete && input.after.complete;
  const diagnostics: CompositeForeignKeyNullabilityDiagnostic[] = [];
  if (conclusive) {
    for (const [key, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const current = after.get(key);
      if (!current) continue;
      if (previous.match !== current.match) continue;
      if (previous.match !== 'FULL') continue;
      if (previous.columns.length < 2) continue;
      if (!sameOrderedMembership(previous.columns, current.columns)) continue;
      if (
        previous.columns.some((column) => column.nullability === 'unknown') ||
        current.columns.some((column) => column.nullability === 'unknown')
      ) {
        conclusive = false;
        continue;
      }
      const wasAllNullable = previous.columns.every((column) => column.nullability === 'nullable');
      if (!wasAllNullable) continue;
      const tightenedColumns: string[] = [];
      const affectedNullableColumns: string[] = [];
      for (const column of current.columns) {
        if (column.nullability === 'nonnullable') tightenedColumns.push(column.name);
        else affectedNullableColumns.push(column.name);
      }
      if (tightenedColumns.length === 0 || affectedNullableColumns.length === 0) continue;
      diagnostics.push({
        code: 'composite-match-full-nullability-tightened',
        table: current.table,
        constraint: current.constraint,
        match: 'FULL',
        columns: current.columns.map((column) => column.name),
        tightenedColumns,
        affectedNullableColumns,
        sources,
      });
    }
  }
  return {
    conclusive,
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
