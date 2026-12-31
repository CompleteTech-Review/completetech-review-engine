/** Offline comparison of caller-normalized generated column source dependencies. */
import type { ColumnIdentity, MigrationSource } from './migration-column-delta.js';
import type { TableIdentity, TableRename } from './migration-table-loss.js';

export interface ColumnRename {
  readonly from: ColumnIdentity;
  readonly to: ColumnIdentity;
}

export interface GeneratedColumnSourceDependency {
  readonly generatedColumn: ColumnIdentity;
  readonly sourceColumn: ColumnIdentity;
}

export interface MigrationColumnInventory {
  readonly complete: boolean;
  readonly columns: readonly ColumnIdentity[];
}

export interface GeneratedColumnDependencyInventory {
  readonly complete: boolean;
  readonly dependencies: readonly GeneratedColumnSourceDependency[];
}

export interface MigrationGeneratedSourceLossInput {
  readonly before: MigrationColumnInventory;
  readonly after: MigrationColumnInventory;
  readonly beforeDependencies: GeneratedColumnDependencyInventory;
  readonly afterDependencies: GeneratedColumnDependencyInventory;
  readonly tableRenames: readonly TableRename[];
  readonly columnRenames: readonly ColumnRename[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationGeneratedSourceLossDiagnostic {
  readonly code: 'missing-generated-source-column';
  readonly generatedColumn: ColumnIdentity;
  readonly renamedTo?: ColumnIdentity;
  readonly sourceColumn: ColumnIdentity;
  readonly sources: readonly MigrationSource[];
}

export interface MigrationGeneratedSourceLossResult {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationGeneratedSourceLossDiagnostic[];
}

const LIMIT = 10000;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_SOURCES = 100;
const MAX_SOURCE_PATH_LENGTH = 512;
const VERSION = '1.0.0';

function validatePart(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > MAX_IDENTIFIER_LENGTH ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  ) {
    throw new Error('invalid identity');
  }
  return value;
}

function tableIdentity(value: TableIdentity): TableIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid identity');
  }
  return {
    schema: validatePart(value.schema),
    table: validatePart(value.table),
  };
}

function columnIdentity(value: ColumnIdentity): ColumnIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid identity');
  }
  return {
    schema: validatePart(value.schema),
    table: validatePart(value.table),
    column: validatePart(value.column),
  };
}

function tableKey(value: TableIdentity): string {
  return JSON.stringify([value.schema, value.table]);
}

function columnKey(value: ColumnIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}

function dependencyKey(value: GeneratedColumnSourceDependency): string {
  return JSON.stringify([
    value.generatedColumn.schema,
    value.generatedColumn.table,
    value.generatedColumn.column,
    value.sourceColumn.schema,
    value.sourceColumn.table,
    value.sourceColumn.column,
  ]);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareColumns(a: ColumnIdentity, b: ColumnIdentity): number {
  return (
    compareStrings(a.schema, b.schema) ||
    compareStrings(a.table, b.table) ||
    compareStrings(a.column, b.column)
  );
}

function columnInventory(value: MigrationColumnInventory): Map<string, ColumnIdentity> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.columns) ||
    value.columns.length > LIMIT
  ) {
    throw new Error('invalid inventory');
  }
  if (!value.complete) throw new Error('incomplete inventory');
  const result = new Map<string, ColumnIdentity>();
  for (const entry of value.columns) {
    const id = columnIdentity(entry);
    const key = columnKey(id);
    if (result.has(key)) throw new Error('duplicate inventory column');
    result.set(key, id);
  }
  return result;
}

function tableSet(columns: Map<string, ColumnIdentity>): Set<string> {
  const result = new Set<string>();
  for (const column of columns.values()) {
    result.add(tableKey({ schema: column.schema, table: column.table }));
  }
  return result;
}

function dependencyInventory(
  value: GeneratedColumnDependencyInventory,
): Map<string, GeneratedColumnSourceDependency> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.dependencies) ||
    value.dependencies.length > LIMIT
  ) {
    throw new Error('invalid dependency inventory');
  }
  if (!value.complete) throw new Error('incomplete dependency inventory');
  const result = new Map<string, GeneratedColumnSourceDependency>();
  for (const entry of value.dependencies) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('invalid dependency');
    }
    const dependency: GeneratedColumnSourceDependency = {
      generatedColumn: columnIdentity(entry.generatedColumn),
      sourceColumn: columnIdentity(entry.sourceColumn),
    };
    const key = dependencyKey(dependency);
    if (result.has(key)) throw new Error('duplicate dependency');
    result.set(key, dependency);
  }
  return result;
}

function normalizeSources(input: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_SOURCES) {
    throw new Error('invalid input');
  }
  const sources = Array.from(input, (source: MigrationSource) => {
    if (
      !source ||
      typeof source !== 'object' ||
      Array.isArray(source) ||
      typeof source.path !== 'string' ||
      source.path.length > MAX_SOURCE_PATH_LENGTH ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((part) => !part || part === '.' || part === '..') ||
      !Number.isSafeInteger(source.line) ||
      source.line < 1
    ) {
      throw new Error('invalid source');
    }
    return { path: source.path, line: source.line };
  }).sort((a, b) => compareStrings(a.path, b.path) || a.line - b.line);
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line) {
      throw new Error('invalid source');
    }
  }
  return sources;
}

/**
 * Compares explicit, caller-normalized source column dependencies for retained
 * generated columns across complete before/after schema inventories. Performs
 * no SQL parsing, expression inspection, migration execution, or I/O.
 */
export function analyzeMigrationGeneratedSourceLoss(
  input: MigrationGeneratedSourceLossInput,
): MigrationGeneratedSourceLossResult {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.tableRenames) ||
    input.tableRenames.length > LIMIT ||
    !Array.isArray(input.columnRenames) ||
    input.columnRenames.length > LIMIT
  ) {
    throw new Error('invalid input');
  }

  const sources = normalizeSources(input.sources);
  const before = columnInventory(input.before);
  const after = columnInventory(input.after);
  const beforeTables = tableSet(before);
  const afterTables = tableSet(after);
  const beforeDependencies = dependencyInventory(input.beforeDependencies);
  const afterDependencies = dependencyInventory(input.afterDependencies);

  for (const dependency of beforeDependencies.values()) {
    if (
      !before.has(columnKey(dependency.generatedColumn)) ||
      !before.has(columnKey(dependency.sourceColumn))
    ) {
      throw new Error('unknown dependency column');
    }
  }

  const tableRenames = new Map<string, TableIdentity>();
  const tableTargets = new Set<string>();
  for (const rename of input.tableRenames) {
    if (!rename || typeof rename !== 'object' || Array.isArray(rename)) {
      throw new Error('invalid table rename');
    }
    const from = tableIdentity(rename.from);
    const to = tableIdentity(rename.to);
    const fromKey = tableKey(from);
    const toKey = tableKey(to);
    if (
      fromKey === toKey ||
      !beforeTables.has(fromKey) ||
      !afterTables.has(toKey) ||
      tableRenames.has(fromKey) ||
      tableTargets.has(toKey)
    ) {
      throw new Error('conflicting table rename');
    }
    tableRenames.set(fromKey, to);
    tableTargets.add(toKey);
  }
  for (const beforeTableKey of beforeTables) {
    if (
      !tableRenames.has(beforeTableKey) &&
      afterTables.has(beforeTableKey) &&
      tableTargets.has(beforeTableKey)
    ) {
      throw new Error('conflicting table rename');
    }
  }

  const resolveTable = (column: ColumnIdentity): TableIdentity => {
    const key = tableKey({ schema: column.schema, table: column.table });
    return tableRenames.get(key) ?? { schema: column.schema, table: column.table };
  };

  const columnRenames = new Map<string, ColumnIdentity>();
  const columnTargets = new Set<string>();
  for (const rename of input.columnRenames) {
    if (!rename || typeof rename !== 'object' || Array.isArray(rename)) {
      throw new Error('invalid column rename');
    }
    const from = columnIdentity(rename.from);
    const to = columnIdentity(rename.to);
    const fromKey = columnKey(from);
    const toKey = columnKey(to);
    const expectedTable = resolveTable(from);
    if (
      fromKey === toKey ||
      expectedTable.schema !== to.schema ||
      expectedTable.table !== to.table ||
      !before.has(fromKey) ||
      !after.has(toKey) ||
      columnRenames.has(fromKey) ||
      columnTargets.has(toKey)
    ) {
      throw new Error('conflicting column rename');
    }
    columnRenames.set(fromKey, to);
    columnTargets.add(toKey);
  }
  for (const [beforeKey, beforeColumn] of before) {
    if (columnRenames.has(beforeKey)) continue;
    const mappedTable = resolveTable(beforeColumn);
    const mappedKey = columnKey({
      schema: mappedTable.schema,
      table: mappedTable.table,
      column: beforeColumn.column,
    });
    if (after.has(mappedKey) && columnTargets.has(mappedKey)) {
      throw new Error('conflicting column rename');
    }
  }

  const beforeGenerated = new Map<string, ColumnIdentity>();
  for (const dependency of beforeDependencies.values()) {
    const key = columnKey(dependency.generatedColumn);
    if (!beforeGenerated.has(key)) {
      beforeGenerated.set(key, dependency.generatedColumn);
    }
  }

  const retainedByAfterKey = new Map<
    string,
    { beforeColumn: ColumnIdentity; afterColumn: ColumnIdentity }
  >();
  for (const [beforeKey, beforeColumn] of beforeGenerated) {
    const explicitRename = columnRenames.get(beforeKey);
    const afterColumn: ColumnIdentity = explicitRename
      ? explicitRename
      : { ...resolveTable(beforeColumn), column: beforeColumn.column };
    const afterKey = columnKey(afterColumn);
    if (after.has(afterKey)) {
      retainedByAfterKey.set(afterKey, { beforeColumn, afterColumn });
    }
  }

  const diagnostics: MigrationGeneratedSourceLossDiagnostic[] = [];
  for (const dependency of afterDependencies.values()) {
    const retained = retainedByAfterKey.get(columnKey(dependency.generatedColumn));
    if (!retained) continue;
    const sourceKey = columnKey(dependency.sourceColumn);
    if (after.has(sourceKey)) continue;
    const beforeKey = columnKey(retained.beforeColumn);
    const afterKey = columnKey(retained.afterColumn);
    diagnostics.push({
      code: 'missing-generated-source-column',
      generatedColumn: { ...retained.beforeColumn },
      ...(beforeKey !== afterKey ? { renamedTo: { ...retained.afterColumn } } : {}),
      sourceColumn: { ...dependency.sourceColumn },
      sources: sources.map((source) => ({ ...source })),
    });
  }

  diagnostics.sort(
    (a, b) =>
      compareColumns(a.generatedColumn, b.generatedColumn) ||
      compareColumns(a.sourceColumn, b.sourceColumn),
  );

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
