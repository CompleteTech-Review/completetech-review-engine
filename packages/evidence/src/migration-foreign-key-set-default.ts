/** Offline detection of newly conflicting ON DELETE SET DEFAULT combinations. */
import type {
  ForeignKeyIdentity,
  MigrationSource,
  ReferentialAction,
} from './migration-foreign-key-actions.js';

export type EffectiveDefault = 'null' | 'non-null' | 'unknown';

export interface SetDefaultColumn {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
  readonly nullable: boolean;
  readonly effectiveDefault: EffectiveDefault;
}

export interface SetDefaultTable {
  readonly schema: string;
  readonly table: string;
  /** False when triggers or other table behavior may alter this conclusion. */
  readonly triggerEffectsKnown: boolean;
}

export interface SetDefaultForeignKey extends ForeignKeyIdentity {
  readonly onDelete: ReferentialAction;
  /** Omitted means all local columns. Supported only for ON DELETE SET DEFAULT. */
  readonly onDeleteColumns?: readonly string[];
}

export interface MigrationForeignKeySetDefaultInput {
  readonly before: {
    readonly complete: boolean;
    readonly tables: readonly SetDefaultTable[];
    readonly columns: readonly SetDefaultColumn[];
    readonly foreignKeys: readonly SetDefaultForeignKey[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly tables: readonly SetDefaultTable[];
    readonly columns: readonly SetDefaultColumn[];
    readonly foreignKeys: readonly SetDefaultForeignKey[];
  };
  readonly sources: readonly MigrationSource[];
}

export interface MigrationForeignKeySetDefaultDiagnostic {
  readonly code: 'set-default-null-on-non-null-column';
  readonly foreignKey: ForeignKeyIdentity;
  readonly action: 'ON DELETE SET DEFAULT';
  readonly column: { readonly schema: string; readonly table: string; readonly column: string };
  readonly before: { readonly nullable: boolean; readonly effectiveDefault: EffectiveDefault };
  readonly after: { readonly nullable: false; readonly effectiveDefault: 'null' };
  readonly sources: readonly MigrationSource[];
}

const LIMIT = 10000;
const MAX_DIAGNOSTICS = 10000;
const MAX_COLUMNS = 64;
const VERSION = '1.0.0';
const ACTIONS = new Set<ReferentialAction>([
  'NO ACTION',
  'RESTRICT',
  'CASCADE',
  'SET NULL',
  'SET DEFAULT',
]);

function part(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 256 ||
    [...value].some((c) => {
      const n = c.charCodeAt(0);
      return n < 32 || n === 127;
    })
  )
    throw new Error('invalid identity');
  return value;
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function id(value: unknown): ForeignKeyIdentity {
  if (!object(value)) throw new Error('invalid identity');
  const columns = value.columns;
  const referencedColumns = value.referencedColumns;
  if (
    !Array.isArray(columns) ||
    !Array.isArray(referencedColumns) ||
    !columns.length ||
    columns.length > MAX_COLUMNS ||
    columns.length !== referencedColumns.length
  )
    throw new Error('invalid identity');
  const local = columns.map(part);
  const remote = referencedColumns.map(part);
  if (new Set(local).size !== local.length) throw new Error('invalid identity');
  return {
    schema: part(value.schema),
    table: part(value.table),
    constraint: part(value.constraint),
    columns: local,
    referencedSchema: part(value.referencedSchema),
    referencedTable: part(value.referencedTable),
    referencedColumns: remote,
  };
}

function key(...values: string[]): string {
  return JSON.stringify(values);
}
function fkName(value: ForeignKeyIdentity): string {
  return key(value.schema, value.table, value.constraint);
}
function fkFull(value: ForeignKeyIdentity): string {
  return JSON.stringify([
    value.schema,
    value.table,
    value.constraint,
    value.columns,
    value.referencedSchema,
    value.referencedTable,
    value.referencedColumns,
  ]);
}

function sourceList(value: unknown): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error('invalid input');
  const result = value
    .map((entry) => {
      if (
        !object(entry) ||
        typeof entry.path !== 'string' ||
        entry.path.length > 512 ||
        !/^[A-Za-z0-9_./-]+$/.test(entry.path) ||
        entry.path.split('/').some((p) => !p || p === '.' || p === '..') ||
        !Number.isSafeInteger(entry.line) ||
        (entry.line as number) < 1
      )
        throw new Error('invalid source');
      return { path: entry.path, line: entry.line as number };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < result.length; i++)
    if (result[i]!.path === result[i - 1]!.path && result[i]!.line === result[i - 1]!.line)
      throw new Error('invalid source');
  return result;
}

function snapshot(value: unknown) {
  if (
    !object(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.tables) ||
    !Array.isArray(value.columns) ||
    !Array.isArray(value.foreignKeys) ||
    value.tables.length > LIMIT ||
    value.columns.length > LIMIT ||
    value.foreignKeys.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const tables = new Map<string, SetDefaultTable>();
  for (const entry of value.tables) {
    if (!object(entry) || typeof entry.triggerEffectsKnown !== 'boolean')
      throw new Error('invalid table');
    const table = {
      schema: part(entry.schema),
      table: part(entry.table),
      triggerEffectsKnown: entry.triggerEffectsKnown,
    };
    const k = key(table.schema, table.table);
    if (tables.has(k)) throw new Error('duplicate table');
    tables.set(k, table);
  }
  const columns = new Map<string, SetDefaultColumn>();
  for (const entry of value.columns) {
    if (
      !object(entry) ||
      typeof entry.nullable !== 'boolean' ||
      !['null', 'non-null', 'unknown'].includes(String(entry.effectiveDefault))
    )
      throw new Error('invalid column');
    const column = {
      schema: part(entry.schema),
      table: part(entry.table),
      column: part(entry.column),
      nullable: entry.nullable,
      effectiveDefault: entry.effectiveDefault as EffectiveDefault,
    };
    const k = key(column.schema, column.table, column.column);
    if (!tables.has(key(column.schema, column.table)) || columns.has(k))
      throw new Error('invalid column');
    columns.set(k, column);
  }
  const foreignKeys = new Map<string, SetDefaultForeignKey>();
  for (const entry of value.foreignKeys) {
    const identity = id(entry);
    if (
      !object(entry) ||
      typeof entry.onDelete !== 'string' ||
      !ACTIONS.has(entry.onDelete as ReferentialAction)
    )
      throw new Error('invalid referential action');
    let onDeleteColumns: readonly string[] | undefined;
    if (entry.onDeleteColumns !== undefined) {
      if (
        entry.onDelete !== 'SET DEFAULT' ||
        !Array.isArray(entry.onDeleteColumns) ||
        !entry.onDeleteColumns.length ||
        entry.onDeleteColumns.length > identity.columns.length
      )
        throw new Error('invalid affected columns');
      onDeleteColumns = entry.onDeleteColumns.map(part);
      if (
        new Set(onDeleteColumns).size !== onDeleteColumns.length ||
        onDeleteColumns.some((column) => !identity.columns.includes(column))
      )
        throw new Error('invalid affected columns');
    }
    const fk = {
      ...identity,
      onDelete: entry.onDelete as ReferentialAction,
      ...(onDeleteColumns ? { onDeleteColumns } : {}),
    };
    if (
      !tables.has(key(fk.schema, fk.table)) ||
      !tables.has(key(fk.referencedSchema, fk.referencedTable)) ||
      fk.columns.some((column) => !columns.has(key(fk.schema, fk.table, column))) ||
      fk.referencedColumns.some(
        (column) => !columns.has(key(fk.referencedSchema, fk.referencedTable, column)),
      )
    )
      throw new Error('incomplete foreign key metadata');
    const k = fkName(fk);
    if (foreignKeys.has(k)) throw new Error('conflicting identity');
    foreignKeys.set(k, fk);
  }
  return { tables, columns, foreignKeys };
}

/** Compares complete caller-normalized metadata only; performs no SQL execution or I/O. */
export function analyzeMigrationForeignKeySetDefault(input: MigrationForeignKeySetDefaultInput) {
  if (!object(input)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = snapshot(input.before);
  const after = snapshot(input.after);
  const retained = [...before.foreignKeys].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const diagnostics: MigrationForeignKeySetDefaultDiagnostic[] = [];
  for (const [name, previous] of retained) {
    const next = after.foreignKeys.get(name);
    if (!next) continue;
    if (fkFull(previous) !== fkFull(next)) throw new Error('conflicting identity');
    if (next.onDelete !== 'SET DEFAULT') continue;
    const tableK = key(next.schema, next.table);
    if (
      !before.tables.get(tableK)?.triggerEffectsKnown ||
      !after.tables.get(tableK)?.triggerEffectsKnown
    )
      continue;
    const affected = next.onDeleteColumns ?? next.columns;
    for (const columnName of affected) {
      const colK = key(next.schema, next.table, columnName);
      const oldColumn = before.columns.get(colK);
      const newColumn = after.columns.get(colK);
      if (!oldColumn || !newColumn || newColumn.nullable || newColumn.effectiveDefault !== 'null')
        continue;
      const wasConflict =
        previous.onDelete === 'SET DEFAULT' &&
        (previous.onDeleteColumns ?? previous.columns).includes(columnName) &&
        !oldColumn.nullable &&
        oldColumn.effectiveDefault === 'null';
      if (wasConflict) continue;
      diagnostics.push({
        code: 'set-default-null-on-non-null-column',
        foreignKey: {
          schema: next.schema,
          table: next.table,
          constraint: next.constraint,
          columns: [...next.columns],
          referencedSchema: next.referencedSchema,
          referencedTable: next.referencedTable,
          referencedColumns: [...next.referencedColumns],
        },
        action: 'ON DELETE SET DEFAULT',
        column: { schema: next.schema, table: next.table, column: columnName },
        before: { nullable: oldColumn.nullable, effectiveDefault: oldColumn.effectiveDefault },
        after: { nullable: false, effectiveDefault: 'null' },
        sources,
      });
      if (diagnostics.length > MAX_DIAGNOSTICS) throw new Error('output limit exceeded');
    }
  }
  diagnostics.sort((a, b) => {
    const ak = `${fkFull(a.foreignKey)}\0${a.column.column}`;
    const bk = `${fkFull(b.foreignKey)}\0${b.column.column}`;
    return ak < bk ? -1 : ak > bk ? 1 : 0;
  });
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' as const },
    diagnostics,
  };
}
