/** Offline comparison of normalized FK actions against referencing column nullability. */
export type SetNullReferentialAction =
  'NO ACTION' | 'RESTRICT' | 'CASCADE' | 'SET NULL' | 'SET DEFAULT';

export interface ForeignKeySetNullDefinition {
  readonly schema: string;
  readonly table: string;
  readonly constraint: string;
  readonly columns: readonly string[];
  readonly referencedSchema: string;
  readonly referencedTable: string;
  readonly referencedColumns: readonly string[];
  readonly onDelete: SetNullReferentialAction;
  readonly onUpdate: SetNullReferentialAction;
  /** Omitted means every referencing column; supported by dialects with SET NULL column lists. */
  readonly onDeleteColumns?: readonly string[];
  readonly onUpdateColumns?: readonly string[];
}

export interface MigrationForeignKeySetNullInput {
  readonly before: MigrationForeignKeySetNullInventory;
  readonly after: MigrationForeignKeySetNullInventory;
  readonly sources: readonly { readonly path: string; readonly line: number }[];
}

export interface MigrationForeignKeySetNullInventory {
  readonly complete: boolean;
  readonly columnsComplete: boolean;
  readonly foreignKeys: readonly ForeignKeySetNullDefinition[];
  readonly columns: readonly {
    readonly schema: string;
    readonly table: string;
    readonly column: string;
    readonly nullable: boolean | 'unknown';
  }[];
}

export type MigrationForeignKeySetNullDiagnostic =
  | {
      readonly code: 'potential-set-null-conflict';
      readonly operation: 'delete' | 'update';
      readonly foreignKey: ForeignKeySetNullDefinition;
      readonly affectedColumns: readonly string[];
      readonly sources: readonly { readonly path: string; readonly line: number }[];
    }
  | {
      readonly code: 'set-null-nullability-unknown';
      readonly operation: 'delete' | 'update';
      readonly foreignKey: ForeignKeySetNullDefinition;
      readonly unresolvedColumns: readonly string[];
      readonly sources: readonly { readonly path: string; readonly line: number }[];
    };

const LIMIT = 10000;
const MAX_DIAGNOSTICS = 10000;
const MAX_COLUMNS = 64;
const VERSION = '1.0.0';
const ACTIONS = new Set<SetNullReferentialAction>([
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
    [...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    throw new Error('invalid identity');
  return value;
}
function strings(value: unknown, unique: boolean): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_COLUMNS)
    throw new Error('invalid identity');
  const result = Array.from(value, part);
  if (unique && new Set(result).size !== result.length) throw new Error('invalid identity');
  return result;
}
function normalizeFk(value: unknown): ForeignKeySetNullDefinition {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid foreign key');
  const raw = value as Record<string, unknown>;
  const columns = strings(raw.columns, true);
  const referencedColumns = strings(raw.referencedColumns, false);
  if (columns.length !== referencedColumns.length) throw new Error('invalid identity');
  if (
    typeof raw.onDelete !== 'string' ||
    !ACTIONS.has(raw.onDelete as SetNullReferentialAction) ||
    typeof raw.onUpdate !== 'string' ||
    !ACTIONS.has(raw.onUpdate as SetNullReferentialAction)
  )
    throw new Error('invalid referential action');
  const subset = (v: unknown) => {
    if (v === undefined) return undefined;
    const selected = strings(v, true);
    if (selected.some((column) => !columns.includes(column)))
      throw new Error('invalid SET NULL column subset');
    return selected;
  };
  const onDeleteColumns = subset(raw.onDeleteColumns);
  const onUpdateColumns = subset(raw.onUpdateColumns);
  return {
    schema: part(raw.schema),
    table: part(raw.table),
    constraint: part(raw.constraint),
    columns,
    referencedSchema: part(raw.referencedSchema),
    referencedTable: part(raw.referencedTable),
    referencedColumns,
    onDelete: raw.onDelete as SetNullReferentialAction,
    onUpdate: raw.onUpdate as SetNullReferentialAction,
    ...(onDeleteColumns ? { onDeleteColumns } : {}),
    ...(onUpdateColumns ? { onUpdateColumns } : {}),
  };
}
function nameKey(fk: ForeignKeySetNullDefinition): string {
  return JSON.stringify([fk.schema, fk.table, fk.constraint]);
}
function bindingKey(fk: ForeignKeySetNullDefinition): string {
  return JSON.stringify([
    fk.columns,
    fk.referencedSchema,
    fk.referencedTable,
    fk.referencedColumns,
  ]);
}
function inventory(value: MigrationForeignKeySetNullInventory) {
  if (
    !value ||
    value.complete !== true ||
    value.columnsComplete !== true ||
    !Array.isArray(value.foreignKeys) ||
    value.foreignKeys.length > LIMIT ||
    !Array.isArray(value.columns) ||
    value.columns.length > LIMIT
  )
    throw new Error('incomplete or invalid inventory');
  const fks = new Map<string, ForeignKeySetNullDefinition>();
  for (const raw of value.foreignKeys) {
    const fk = normalizeFk(raw);
    const key = nameKey(fk);
    if (fks.has(key)) throw new Error('duplicate foreign key identity');
    fks.set(key, fk);
  }
  const columns = new Map<string, boolean | 'unknown'>();
  for (const raw of value.columns) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid column');
    const id = [part(raw.schema), part(raw.table), part(raw.column)];
    if (typeof raw.nullable !== 'boolean' && raw.nullable !== 'unknown')
      throw new Error('invalid nullability');
    const key = JSON.stringify(id);
    if (columns.has(key)) throw new Error('duplicate column identity');
    columns.set(key, raw.nullable);
  }
  return { fks, columns };
}
function sources(value: MigrationForeignKeySetNullInput['sources']) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error('invalid input');
  const refs = Array.from(value, (ref) => {
    if (
      !ref ||
      typeof ref.path !== 'string' ||
      ref.path.length > 512 ||
      !/^[A-Za-z0-9_./-]+$/.test(ref.path) ||
      ref.path.split('/').some((p: string) => !p || p === '.' || p === '..') ||
      !Number.isSafeInteger(ref.line) ||
      ref.line < 1
    )
      throw new Error('invalid source');
    return { path: ref.path, line: ref.line };
  }).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < refs.length; i++)
    if (refs[i]!.path === refs[i - 1]!.path && refs[i]!.line === refs[i - 1]!.line)
      throw new Error('invalid source');
  return refs;
}
function evaluation(
  fk: ForeignKeySetNullDefinition,
  op: 'delete' | 'update',
  columns: Map<string, boolean | 'unknown'>,
) {
  const action = op === 'delete' ? fk.onDelete : fk.onUpdate;
  if (action !== 'SET NULL') return { conflict: [] as string[], unknown: [] as string[] };
  const selected = op === 'delete' ? fk.onDeleteColumns : fk.onUpdateColumns;
  const affected = selected ?? fk.columns;
  const conflict: string[] = [];
  const unknown: string[] = [];
  for (const column of affected) {
    const nullable = columns.get(JSON.stringify([fk.schema, fk.table, column]));
    if (nullable === false) conflict.push(column);
    else if (nullable === 'unknown' || nullable === undefined) unknown.push(column);
  }
  return { conflict, unknown };
}

/** Reports new potential SET NULL incompatibilities; it does not inspect row data or execute migrations. */
export function compareMigrationForeignKeySetNull(input: MigrationForeignKeySetNullInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationForeignKeySetNullDiagnostic[];
} {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const refs = sources(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  const diagnostics: MigrationForeignKeySetNullDiagnostic[] = [];
  for (const [key, previous] of [...before.fks].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const current = after.fks.get(key);
    if (!current) continue;
    if (bindingKey(previous) !== bindingKey(current)) throw new Error('conflicting identity');
    for (const operation of ['delete', 'update'] as const) {
      const oldState = evaluation(previous, operation, before.columns);
      const newState = evaluation(current, operation, after.columns);
      if (oldState.conflict.length) continue;
      if (newState.conflict.length)
        diagnostics.push({
          code: 'potential-set-null-conflict',
          operation,
          foreignKey: current,
          affectedColumns: newState.conflict,
          sources: refs,
        });
      else if (newState.unknown.length && (oldState.unknown.length || newState.unknown.length))
        diagnostics.push({
          code: 'set-null-nullability-unknown',
          operation,
          foreignKey: current,
          unresolvedColumns: newState.unknown,
          sources: refs,
        });
      if (diagnostics.length > MAX_DIAGNOSTICS) throw new Error('output limit exceeded');
    }
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
