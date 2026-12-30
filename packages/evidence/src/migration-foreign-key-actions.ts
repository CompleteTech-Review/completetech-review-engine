/** Offline comparison of caller-normalized complete foreign key inventories. */
export type ReferentialAction = 'NO ACTION' | 'RESTRICT' | 'CASCADE' | 'SET NULL' | 'SET DEFAULT';

export interface ForeignKeyIdentity {
  readonly schema: string;
  readonly table: string;
  readonly constraint: string;
  readonly columns: readonly string[];
  readonly referencedSchema: string;
  readonly referencedTable: string;
  readonly referencedColumns: readonly string[];
}

export interface ForeignKeyDefinition extends ForeignKeyIdentity {
  readonly onDelete: ReferentialAction;
  readonly onUpdate: ReferentialAction;
}

export interface MigrationSource {
  readonly path: string;
  readonly line: number;
}

export interface MigrationForeignKeyInput {
  readonly before: {
    readonly complete: boolean;
    readonly foreignKeys: readonly ForeignKeyDefinition[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly foreignKeys: readonly ForeignKeyDefinition[];
  };
  readonly sources: readonly MigrationSource[];
}

export interface MigrationForeignKeyDiagnostic {
  readonly code: 'changed-on-delete-action' | 'changed-on-update-action';
  readonly foreignKey: ForeignKeyIdentity;
  readonly before: ReferentialAction;
  readonly after: ReferentialAction;
  readonly sources: readonly MigrationSource[];
}

const LIMIT = 10000;
const MAX_DIAGNOSTICS = 10000;
const MAX_COLUMNS = 64;
const VERSION = '1.0.0';
const REFERENTIAL_ACTIONS = new Set<ReferentialAction>([
  'NO ACTION',
  'RESTRICT',
  'CASCADE',
  'SET NULL',
  'SET DEFAULT',
]);

function validatePart(part: unknown): string {
  if (
    typeof part !== 'string' ||
    !part.trim() ||
    part.length > 256 ||
    [...part].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  )
    throw new Error('invalid identity');
  return part;
}

function validateColumns(value: unknown, requireUnique: boolean): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_COLUMNS)
    throw new Error('invalid identity');
  const seen = requireUnique ? new Set<string>() : undefined;
  const result: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const column = validatePart(value[i]);
    if (seen) {
      if (seen.has(column)) throw new Error('invalid identity');
      seen.add(column);
    }
    result.push(column);
  }
  return result;
}

function identity(value: ForeignKeyIdentity): ForeignKeyIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  const schema = validatePart(value.schema);
  const table = validatePart(value.table);
  const constraint = validatePart(value.constraint);
  const columns = validateColumns(value.columns, true);
  const referencedSchema = validatePart(value.referencedSchema);
  const referencedTable = validatePart(value.referencedTable);
  const referencedColumns = validateColumns(value.referencedColumns, false);
  if (columns.length !== referencedColumns.length) throw new Error('invalid identity');
  return {
    schema,
    table,
    constraint,
    columns,
    referencedSchema,
    referencedTable,
    referencedColumns,
  };
}

function validateAction(value: unknown): ReferentialAction {
  if (typeof value !== 'string' || !REFERENTIAL_ACTIONS.has(value as ReferentialAction))
    throw new Error('invalid referential action');
  return value as ReferentialAction;
}

function nameKey(value: ForeignKeyIdentity): string {
  return JSON.stringify([value.schema, value.table, value.constraint]);
}

function fullKey(value: ForeignKeyIdentity): string {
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

function inventory(value: MigrationForeignKeyInput['before']): Map<string, ForeignKeyDefinition> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.foreignKeys) ||
    value.foreignKeys.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const result = new Map<string, ForeignKeyDefinition>();
  for (let i = 0; i < value.foreignKeys.length; i++) {
    const entry = value.foreignKeys[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error('invalid inventory');
    const id = identity(entry);
    const onDelete = validateAction(entry.onDelete);
    const onUpdate = validateAction(entry.onUpdate);
    const key = nameKey(id);
    if (result.has(key)) throw new Error('conflicting identity');
    result.set(key, { ...id, onDelete, onUpdate });
  }
  return result;
}

/** Source references and inventory completeness must be established by the caller. */
export function compareMigrationForeignKeyActions(input: MigrationForeignKeyInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationForeignKeyDiagnostic[];
} {
  if (
    !input ||
    !Array.isArray(input.sources) ||
    input.sources.length === 0 ||
    input.sources.length > 100
  )
    throw new Error('invalid input');
  const sources = Array.from(input.sources, (source: MigrationSource) => {
    if (
      !source ||
      typeof source.path !== 'string' ||
      source.path.length > 512 ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((part) => !part || part === '.' || part === '..') ||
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
  const before = inventory(input.before);
  const after = inventory(input.after);
  const retained: Array<{
    readonly sortKey: string;
    readonly previous: ForeignKeyDefinition;
    readonly next: ForeignKeyDefinition;
  }> = [];
  for (const [key, previous] of before) {
    const next = after.get(key);
    if (!next) continue;
    const beforeFull = fullKey(previous);
    const afterFull = fullKey(next);
    if (beforeFull !== afterFull) throw new Error('conflicting identity');
    retained.push({ sortKey: beforeFull, previous, next });
  }
  retained.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  const diagnostics: MigrationForeignKeyDiagnostic[] = [];
  for (const { previous, next } of retained) {
    const foreignKey = identity(previous);
    if (previous.onDelete !== next.onDelete) {
      diagnostics.push({
        code: 'changed-on-delete-action',
        foreignKey,
        before: previous.onDelete,
        after: next.onDelete,
        sources,
      });
    }
    if (previous.onUpdate !== next.onUpdate) {
      diagnostics.push({
        code: 'changed-on-update-action',
        foreignKey,
        before: previous.onUpdate,
        after: next.onUpdate,
        sources,
      });
    }
    if (diagnostics.length > MAX_DIAGNOSTICS) throw new Error('output limit exceeded');
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
