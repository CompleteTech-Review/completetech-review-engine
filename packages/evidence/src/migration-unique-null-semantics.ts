/** Offline comparison of caller-resolved NULL treatment for retained unique keys. */
import type { MigrationSource } from './migration-column-delta.js';

export type UniqueNullTreatment = 'distinct' | 'not-distinct' | 'unknown';

export interface UniqueNullSemanticsConstraint {
  readonly schema?: string;
  readonly table?: string;
  readonly name?: string;
  readonly columns?: readonly string[];
  /** Resolved by the caller according to the source database's defaults. */
  readonly nulls?: UniqueNullTreatment;
}

export interface UniqueNullSemanticsInventory {
  readonly complete: boolean;
  readonly tables: readonly { readonly schema: string; readonly table: string }[];
  readonly constraints: readonly UniqueNullSemanticsConstraint[];
  /** Missing entries and `null` values mean nullability is not known. */
  readonly nullableColumns?: readonly {
    readonly schema: string;
    readonly table: string;
    readonly column: string;
    readonly nullable: boolean | null;
  }[];
}

export interface MigrationUniqueNullSemanticsInput {
  readonly before: UniqueNullSemanticsInventory;
  readonly after: UniqueNullSemanticsInventory;
  readonly beforeSources: readonly MigrationSource[];
  readonly afterSources: readonly MigrationSource[];
}

export type MigrationUniqueNullSemanticsDiagnostic =
  | {
      readonly code: 'unique-null-semantics-changed';
      readonly direction: 'distinct-to-not-distinct' | 'not-distinct-to-distinct';
      readonly schema: string;
      readonly table: string;
      readonly constraint: string;
      readonly columns: readonly string[];
      readonly nullableColumns: readonly string[];
      readonly beforeSources: readonly MigrationSource[];
      readonly afterSources: readonly MigrationSource[];
    }
  | {
      readonly code: 'unique-null-semantics-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
    };

const LIMIT = 10_000;
const MAX_KEY_COLUMNS = 1_000;
const MAX_NULLABLE_COLUMNS = 100_000;
const MAX_SOURCES = 100;
const VERSION = '1.0.0';

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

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

function identityPart(value: unknown): value is string {
  return text(value);
}

function sourceList(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SOURCES)
    throw new Error('invalid sources');
  const sources = value
    .map((source) => {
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
    })
    .sort((a, b) => compareText(a.path, b.path) || a.line - b.line);
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line)
      throw new Error('invalid source');
  }
  return sources;
}

interface NormalizedConstraint {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly columns: readonly string[];
  readonly nulls: UniqueNullTreatment;
}

function tableKey(schema: string, table: string): string {
  return JSON.stringify([schema, table]);
}

function constraintKey(value: NormalizedConstraint): string {
  return JSON.stringify([value.schema, value.table, value.name]);
}

function membershipKey(value: NormalizedConstraint): string {
  return JSON.stringify(value.columns);
}

function readInventory(value: UniqueNullSemanticsInventory) {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.tables) ||
    !Array.isArray(value.constraints) ||
    (value.nullableColumns !== undefined && !Array.isArray(value.nullableColumns)) ||
    value.tables.length > LIMIT ||
    value.constraints.length > LIMIT ||
    (value.nullableColumns?.length ?? 0) > MAX_NULLABLE_COLUMNS
  )
    throw new Error('invalid inventory');
  const tables = new Set<string>();
  for (const item of value.tables) {
    if (!item || !identityPart(item.schema) || !identityPart(item.table))
      throw new Error('invalid inventory');
    const key = tableKey(item.schema, item.table);
    if (tables.has(key)) throw new Error('invalid inventory');
    tables.add(key);
  }
  const nullable = new Map<string, boolean | null>();
  for (const item of value.nullableColumns ?? []) {
    if (
      !item ||
      !identityPart(item.schema) ||
      !identityPart(item.table) ||
      !identityPart(item.column) ||
      (item.nullable !== null && typeof item.nullable !== 'boolean')
    )
      throw new Error('invalid inventory');
    const key = JSON.stringify([item.schema, item.table, item.column]);
    if (nullable.has(key)) throw new Error('invalid inventory');
    nullable.set(key, item.nullable);
  }
  const constraints = new Map<string, NormalizedConstraint>();
  for (const item of value.constraints) {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new Error('invalid inventory');
    if (
      !identityPart(item.schema) ||
      !identityPart(item.table) ||
      !identityPart(item.name) ||
      !Array.isArray(item.columns) ||
      item.columns.length === 0 ||
      item.columns.length > MAX_KEY_COLUMNS ||
      item.columns.some((column: unknown) => !identityPart(column)) ||
      new Set(item.columns).size !== item.columns.length ||
      (item.nulls !== undefined &&
        item.nulls !== 'distinct' &&
        item.nulls !== 'not-distinct' &&
        item.nulls !== 'unknown')
    )
      throw new Error('invalid inventory');
    const normalized: NormalizedConstraint = {
      schema: item.schema,
      table: item.table,
      name: item.name,
      columns: [...item.columns].sort(compareText),
      nulls: item.nulls ?? 'unknown',
    };
    const key = constraintKey(normalized);
    if (constraints.has(key)) throw new Error('invalid inventory');
    constraints.set(key, normalized);
  }
  return { tables, constraints, nullable };
}

/** Compares resolved declared null treatments only; performs no SQL or row inspection. */
export function compareMigrationUniqueNullSemantics(input: MigrationUniqueNullSemanticsInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationUniqueNullSemanticsDiagnostic[];
} {
  if (!input) throw new Error('invalid input');
  const beforeSources = sourceList(input.beforeSources);
  const afterSources = sourceList(input.afterSources);
  const before = readInventory(input.before);
  const after = readInventory(input.after);
  const diagnostics: MigrationUniqueNullSemanticsDiagnostic[] = [];
  if (!input.before.complete || !input.after.complete) {
    diagnostics.push({
      code: 'unique-null-semantics-inventory-incomplete',
      side:
        !input.before.complete && !input.after.complete
          ? 'both'
          : !input.before.complete
            ? 'before'
            : 'after',
    });
  } else {
    const retainedTables = new Set([...before.tables].filter((key) => after.tables.has(key)));
    for (const [key, previous] of [...before.constraints].sort(([a], [b]) => compareText(a, b))) {
      if (!retainedTables.has(tableKey(previous.schema, previous.table))) continue;
      const next = after.constraints.get(key);
      if (!next || membershipKey(previous) !== membershipKey(next)) continue;
      if (previous.nulls === 'unknown' || next.nulls === 'unknown' || previous.nulls === next.nulls)
        continue;
      const nullability = previous.columns.map((column) => {
        const columnKey = JSON.stringify([previous.schema, previous.table, column]);
        return [before.nullable.get(columnKey), after.nullable.get(columnKey)] as const;
      });
      if (
        nullability.some(
          ([prior, current]) =>
            prior === undefined || prior === null || current === undefined || current === null,
        )
      )
        continue;
      const nullableColumns = previous.columns.filter((_, index) => {
        const [prior, current] = nullability[index]!;
        return prior === true || current === true;
      });
      if (nullableColumns.length === 0) continue;
      diagnostics.push({
        code: 'unique-null-semantics-changed',
        direction:
          previous.nulls === 'distinct' ? 'distinct-to-not-distinct' : 'not-distinct-to-distinct',
        schema: previous.schema,
        table: previous.table,
        constraint: previous.name,
        columns: previous.columns,
        nullableColumns,
        beforeSources,
        afterSources,
      });
    }
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
