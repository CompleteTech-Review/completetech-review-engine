/** Offline comparison of usable ordinary B-tree coverage for caller-declared lookup keys. */
import type { MigrationSource } from './migration-column-delta.js';

export interface LookupKey {
  readonly schema: string;
  readonly table: string;
  readonly keyColumns: readonly string[];
}

export interface LookupIndexDefinition {
  readonly schema?: string;
  readonly table?: string;
  readonly name?: string;
  readonly method?: string;
  readonly keyColumns?: readonly string[];
  readonly includedColumns?: readonly string[];
  readonly unique?: boolean;
  readonly primary?: boolean;
  readonly partial?: boolean;
  readonly expressions?: readonly string[];
  readonly valid?: boolean;
  readonly ready?: boolean;
}

export interface LookupIndexInventory {
  readonly complete: boolean;
  readonly indexes: readonly LookupIndexDefinition[];
}

export interface MigrationIndexKeyCoverageInput {
  readonly before: LookupIndexInventory;
  readonly after: LookupIndexInventory;
  readonly lookups: readonly LookupKey[];
  readonly sources: readonly MigrationSource[];
}

export type MigrationIndexKeyCoverageDiagnostic =
  | {
      readonly code: 'lookup-index-prefix-lost';
      readonly schema: string;
      readonly table: string;
      readonly lookupKeyColumns: readonly string[];
      readonly formerIndexNames: readonly string[];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'lookup-index-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    };

const LIMIT = 10000;
const VERSION = '1.0.0';

function text(value: unknown, max = 256): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= max &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function sourceList(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error('invalid sources');
  const sources = Array.from(value, (source) => {
    if (
      !source ||
      !text(source.path, 512) ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((part: string) => !part || part === '.' || part === '..') ||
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

function lookupKey(lookup: LookupKey): string {
  return JSON.stringify([lookup.schema, lookup.table, lookup.keyColumns]);
}

function validColumns(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length > 0 && value.every((column) => text(column));
}

function usableIndexes(value: LookupIndexInventory): LookupIndexDefinition[] {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.indexes) ||
    value.indexes.length > LIMIT
  )
    throw new Error('invalid inventory');

  return value.indexes.filter((index) => {
    if (!index || typeof index !== 'object' || Array.isArray(index))
      throw new Error('invalid index');
    if (
      !text(index.schema) ||
      !text(index.table) ||
      !text(index.name) ||
      !text(index.method) ||
      !validColumns(index.keyColumns)
    )
      return false;
    if (
      index.includedColumns !== undefined &&
      (!Array.isArray(index.includedColumns) ||
        !index.includedColumns.every((column: unknown) => text(column)))
    )
      return false;
    if (
      index.expressions !== undefined &&
      (!Array.isArray(index.expressions) ||
        !index.expressions.every((expression: unknown) => text(expression)))
    )
      return false;
    return (
      index.method.toLowerCase() === 'btree' &&
      index.unique !== true &&
      index.primary !== true &&
      index.partial !== true &&
      (index.expressions?.length ?? 0) === 0 &&
      index.valid === true &&
      index.ready === true
    );
  });
}

function hasPrefix(keys: readonly string[], prefix: readonly string[]): boolean {
  return (
    prefix.length <= keys.length && prefix.every((column, position) => keys[position] === column)
  );
}

/**
 * Finds caller-declared lookup prefixes that had ordinary B-tree coverage before and
 * have none after. Index names do not define coverage identity.
 */
export function compareMigrationIndexKeyCoverage(input: MigrationIndexKeyCoverageInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationIndexKeyCoverageDiagnostic[];
} {
  if (!input || !Array.isArray(input.sources) || !Array.isArray(input.lookups))
    throw new Error('invalid input');
  const sources = sourceList(input.sources);
  if (input.lookups.length > LIMIT) throw new Error('invalid lookups');
  const normalizedLookups = input.lookups.map((lookup) => {
    if (!lookup || !text(lookup.schema) || !text(lookup.table) || !validColumns(lookup.keyColumns))
      throw new Error('invalid lookup');
    return { schema: lookup.schema, table: lookup.table, keyColumns: [...lookup.keyColumns] };
  });
  if (new Set(normalizedLookups.map(lookupKey)).size !== normalizedLookups.length)
    throw new Error('duplicate lookup');

  const before = usableIndexes(input.before);
  const after = usableIndexes(input.after);
  const diagnostics: MigrationIndexKeyCoverageDiagnostic[] = [];
  if (!input.before.complete || !input.after.complete) {
    const side =
      !input.before.complete && !input.after.complete
        ? 'both'
        : !input.before.complete
          ? 'before'
          : 'after';
    diagnostics.push({ code: 'lookup-index-inventory-incomplete', side, sources });
  } else {
    for (const lookup of normalizedLookups) {
      const matches = (index: LookupIndexDefinition) =>
        index.schema === lookup.schema &&
        index.table === lookup.table &&
        hasPrefix(index.keyColumns!, lookup.keyColumns);
      const formerIndexNames = before
        .filter(matches)
        .map((index) => index.name!)
        .sort();
      if (formerIndexNames.length > 0 && !after.some(matches)) {
        diagnostics.push({
          code: 'lookup-index-prefix-lost',
          schema: lookup.schema,
          table: lookup.table,
          lookupKeyColumns: lookup.keyColumns,
          formerIndexNames: [...new Set(formerIndexNames)],
          sources,
        });
      }
    }
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
