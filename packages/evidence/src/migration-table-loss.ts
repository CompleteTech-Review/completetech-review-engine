/** Offline comparison of caller-normalized complete schema table inventories. */
import type { MigrationSource } from './migration-column-delta.js';

export interface TableIdentity {
  readonly schema: string;
  readonly table: string;
}

export interface TableRename {
  readonly from: TableIdentity;
  readonly to: TableIdentity;
}

export interface MigrationTableInventory {
  readonly complete: boolean;
  readonly tables: readonly TableIdentity[];
}

export interface MigrationTableLossInput {
  readonly before: MigrationTableInventory;
  readonly after: MigrationTableInventory;
  readonly renames: readonly TableRename[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationTableLossDiagnostic {
  readonly code: 'removed-table';
  readonly table: TableIdentity;
  readonly sources: readonly MigrationSource[];
}

export interface MigrationTableLossResult {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationTableLossDiagnostic[];
}

const LIMIT = 10000;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_SOURCES = 100;
const MAX_SOURCE_PATH_LENGTH = 512;
const VERSION = '1.0.0';

function identity(value: TableIdentity): TableIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  const { schema, table } = value;
  for (const part of [schema, table]) {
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
  }
  return { schema, table };
}

function key(value: TableIdentity): string {
  return JSON.stringify([value.schema, value.table]);
}

function compareTables(a: TableIdentity, b: TableIdentity): number {
  if (a.schema < b.schema) return -1;
  if (a.schema > b.schema) return 1;
  if (a.table < b.table) return -1;
  if (a.table > b.table) return 1;
  return 0;
}

function inventory(value: MigrationTableInventory): Map<string, TableIdentity> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.tables) ||
    value.tables.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const result = new Map<string, TableIdentity>();
  for (const entry of value.tables) {
    const id = identity(entry);
    const idKey = key(id);
    if (result.has(idKey)) throw new Error('invalid inventory');
    result.set(idKey, id);
  }
  return result;
}

/** Compares supplied table metadata only; performs no SQL parsing or I/O. */
export function compareMigrationTables(input: MigrationTableLossInput): MigrationTableLossResult {
  if (
    !input ||
    !Array.isArray(input.renames) ||
    input.renames.length > LIMIT ||
    !Array.isArray(input.sources) ||
    input.sources.length === 0 ||
    input.sources.length > MAX_SOURCES
  )
    throw new Error('invalid input');

  const sources = Array.from(input.sources, (source: MigrationSource) => {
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

  const before = inventory(input.before);
  const after = inventory(input.after);
  const renames = new Map<string, TableIdentity>();
  const targets = new Set<string>();
  for (const rename of input.renames) {
    if (!rename || typeof rename !== 'object' || Array.isArray(rename))
      throw new Error('invalid rename');
    const from = identity(rename.from);
    const to = identity(rename.to);
    const fromKey = key(from);
    const toKey = key(to);
    if (
      fromKey === toKey ||
      !before.has(fromKey) ||
      !after.has(toKey) ||
      renames.has(fromKey) ||
      targets.has(toKey)
    )
      throw new Error('conflicting rename');
    renames.set(fromKey, to);
    targets.add(toKey);
  }
  for (const [beforeKey] of before) {
    if (!renames.has(beforeKey) && after.has(beforeKey) && targets.has(beforeKey))
      throw new Error('conflicting rename');
  }

  const diagnostics: MigrationTableLossDiagnostic[] = [];
  for (const [beforeKey, previous] of before) {
    const renamedTo = renames.get(beforeKey);
    const expectedKey = renamedTo ? key(renamedTo) : beforeKey;
    if (!after.has(expectedKey)) {
      diagnostics.push({
        code: 'removed-table',
        table: identity(previous),
        sources,
      });
    }
  }
  diagnostics.sort((a, b) => compareTables(a.table, b.table));

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
