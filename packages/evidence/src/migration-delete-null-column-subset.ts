/** Offline comparison of PostgreSQL ON DELETE SET NULL column subsets on retained foreign keys. */
import type {
  ForeignKeyDefinition,
  ForeignKeyIdentity,
  MigrationSource,
  ReferentialAction,
} from './migration-foreign-key-actions.js';

export type { ForeignKeyDefinition, ForeignKeyIdentity, MigrationSource, ReferentialAction };

export interface ForeignKeyDeleteNullDefinition extends ForeignKeyDefinition {
  /**
   * Optional explicit PostgreSQL `ON DELETE SET NULL (column, ...)` column list.
   * When omitted, PostgreSQL clears all referencing columns (`columns`).
   * Only valid when `onDelete` is `'SET NULL'`.
   */
  readonly onDeleteSetNullColumns?: readonly string[];
}

export interface MigrationDeleteNullColumnSubsetInput {
  readonly before: {
    readonly complete: boolean;
    readonly foreignKeys: readonly ForeignKeyDeleteNullDefinition[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly foreignKeys: readonly ForeignKeyDeleteNullDefinition[];
  };
  readonly sources: readonly MigrationSource[];
}

export interface MigrationDeleteNullColumnSubsetDiagnostic {
  readonly code: 'changed-on-delete-set-null-columns';
  readonly foreignKey: ForeignKeyIdentity;
  readonly beforeColumns: readonly string[];
  readonly afterColumns: readonly string[];
  readonly beforeExplicit: boolean;
  readonly afterExplicit: boolean;
  readonly newlyClearedColumns: readonly string[];
  readonly preservedColumns: readonly string[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationDeleteNullColumnSubsetResult {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationDeleteNullColumnSubsetDiagnostic[];
}

const LIMIT = 10000;
const MAX_DIAGNOSTICS = 10000;
const MAX_COLUMNS = 64;
const MAX_SOURCES = 100;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_SOURCE_PATH_LENGTH = 512;
const VERSION = '1.0.0';
const REFERENTIAL_ACTIONS = new Set<ReferentialAction>([
  'NO ACTION',
  'RESTRICT',
  'CASCADE',
  'SET NULL',
  'SET DEFAULT',
]);

interface NormalizedEntry extends ForeignKeyDefinition {
  readonly identity: ForeignKeyIdentity;
  readonly onDeleteSetNullColumns: readonly string[] | undefined;
}

function validatePart(part: unknown): string {
  if (
    typeof part !== 'string' ||
    !part.trim() ||
    part.length > MAX_IDENTIFIER_LENGTH ||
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

function validateSetNullColumns(
  value: unknown,
  onDelete: ReferentialAction,
  memberColumns: readonly string[],
): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (onDelete !== 'SET NULL') throw new Error('invalid set null columns');
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_COLUMNS)
    throw new Error('invalid set null columns');
  const members = new Set(memberColumns);
  const seen = new Set<string>();
  const result: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const raw = value[i];
    if (typeof raw !== 'string') throw new Error('invalid set null columns');
    const column = validatePart(raw);
    if (seen.has(column)) throw new Error('duplicate set null column');
    if (!members.has(column)) throw new Error('nonmember set null column');
    seen.add(column);
    result.push(column);
  }
  return result;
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

function readInventory(
  value: MigrationDeleteNullColumnSubsetInput['before'],
): Map<string, NormalizedEntry> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.foreignKeys) ||
    value.foreignKeys.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const result = new Map<string, NormalizedEntry>();
  for (let i = 0; i < value.foreignKeys.length; i++) {
    const entry = value.foreignKeys[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error('invalid inventory');
    const id = identity(entry);
    const onDelete = validateAction(entry.onDelete);
    const onUpdate = validateAction(entry.onUpdate);
    const onDeleteSetNullColumns = validateSetNullColumns(
      entry.onDeleteSetNullColumns,
      onDelete,
      id.columns,
    );
    const key = nameKey(id);
    if (result.has(key)) throw new Error('conflicting identity');
    result.set(key, { ...id, identity: id, onDelete, onUpdate, onDeleteSetNullColumns });
  }
  return result;
}

function readSources(value: unknown): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SOURCES)
    throw new Error('invalid input');
  const sources = Array.from(value, (source: MigrationSource) => {
    if (
      !source ||
      typeof source.path !== 'string' ||
      source.path.length > MAX_SOURCE_PATH_LENGTH ||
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
  return sources;
}

function orderByConstraint(
  memberColumns: readonly string[],
  selected: ReadonlySet<string>,
): readonly string[] {
  return memberColumns.filter((column) => selected.has(column));
}

/** Source references and inventory completeness must be established by the caller. */
export function compareMigrationDeleteNullColumnSubset(
  input: MigrationDeleteNullColumnSubsetInput,
): MigrationDeleteNullColumnSubsetResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const sources = readSources(input.sources);
  const before = readInventory(input.before);
  const after = readInventory(input.after);
  const retained: Array<{
    readonly sortKey: string;
    readonly previous: NormalizedEntry;
    readonly next: NormalizedEntry;
  }> = [];
  for (const [key, previous] of before) {
    const next = after.get(key);
    if (!next) continue;
    const beforeFull = fullKey(previous.identity);
    const afterFull = fullKey(next.identity);
    if (beforeFull !== afterFull) throw new Error('conflicting identity');
    retained.push({ sortKey: beforeFull, previous, next });
  }
  retained.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  const diagnostics: MigrationDeleteNullColumnSubsetDiagnostic[] = [];
  for (const { previous, next } of retained) {
    if (previous.onDelete !== 'SET NULL' || next.onDelete !== 'SET NULL') continue;
    const memberColumns = previous.identity.columns;
    const beforeSet = new Set(previous.onDeleteSetNullColumns ?? memberColumns);
    const afterSet = new Set(next.onDeleteSetNullColumns ?? memberColumns);
    const newlyClearedColumns = orderByConstraint(
      memberColumns,
      new Set([...afterSet].filter((column) => !beforeSet.has(column))),
    );
    const preservedColumns = orderByConstraint(
      memberColumns,
      new Set([...beforeSet].filter((column) => !afterSet.has(column))),
    );
    if (newlyClearedColumns.length === 0 && preservedColumns.length === 0) continue;
    diagnostics.push({
      code: 'changed-on-delete-set-null-columns',
      foreignKey: identity(previous.identity),
      beforeColumns: orderByConstraint(memberColumns, beforeSet),
      afterColumns: orderByConstraint(memberColumns, afterSet),
      beforeExplicit: previous.onDeleteSetNullColumns !== undefined,
      afterExplicit: next.onDeleteSetNullColumns !== undefined,
      newlyClearedColumns,
      preservedColumns,
      sources,
    });
    if (diagnostics.length > MAX_DIAGNOSTICS) throw new Error('output limit exceeded');
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
