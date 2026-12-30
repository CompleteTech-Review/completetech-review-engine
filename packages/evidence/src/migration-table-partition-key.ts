/** Offline comparison of caller-decoded partition routing declarations. */
import type { MigrationSource } from './migration-column-delta.js';

export interface MigrationTablePartitionKeyTable {
  readonly schema: string;
  readonly table: string;
  /** Omitted means an observed ordinary table; present means a partitioned table. */
  readonly partitioning?: unknown;
}

export interface MigrationPartitionKeyInventory {
  readonly complete: boolean;
  readonly tables: readonly MigrationTablePartitionKeyTable[];
}

export interface MigrationTablePartitionKeyInput {
  readonly before: MigrationPartitionKeyInventory;
  readonly after: MigrationPartitionKeyInventory;
  readonly sources: readonly MigrationSource[];
}

export type MigrationTablePartitionKeyDiagnostic =
  | {
      readonly code: 'partition-strategy-changed';
      readonly schema: string;
      readonly table: string;
      readonly beforeStrategy: 'range' | 'list' | 'hash';
      readonly afterStrategy: 'range' | 'list' | 'hash';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'partition-columns-changed';
      readonly schema: string;
      readonly table: string;
      readonly strategy: 'range' | 'list' | 'hash';
      readonly beforeColumns: readonly string[];
      readonly afterColumns: readonly string[];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'partitioning-added' | 'partitioning-removed';
      readonly schema: string;
      readonly table: string;
      readonly strategy: 'range' | 'list' | 'hash';
      readonly columns: readonly string[];
      readonly sources: readonly MigrationSource[];
    };

export type MigrationTablePartitionKeyInconclusive =
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-inventory';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'missing-table-observation';
      readonly side: 'before' | 'after';
      readonly schema: string;
      readonly table: string;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'duplicate-table-identity' | 'unsupported-partition-declaration';
      readonly side: 'before' | 'after';
      readonly schema: string;
      readonly table: string;
      readonly sources: readonly MigrationSource[];
    };

const LIMIT = 10000;
const VERSION = '1.0.0';
const STRATEGIES = new Set(['range', 'list', 'hash']);

function validText(value: unknown, max = 256): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= max &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}

function key(schema: string, table: string): string {
  return JSON.stringify([schema, table]);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sourceList(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error('invalid sources');
  const result = value
    .map((source) => {
      if (
        !source ||
        typeof source !== 'object' ||
        Array.isArray(source) ||
        !validText(source.path, 512) ||
        !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
        source.path.split('/').some((part: string) => !part || part === '.' || part === '..') ||
        !Number.isSafeInteger(source.line) ||
        source.line < 1
      )
        throw new Error('invalid source');
      return { path: source.path, line: source.line };
    })
    .sort((a, b) => compareText(a.path, b.path) || a.line - b.line);
  for (let i = 1; i < result.length; i++)
    if (result[i]!.path === result[i - 1]!.path && result[i]!.line === result[i - 1]!.line)
      throw new Error('invalid source');
  return result;
}

type Parsed =
  | { schema: string; table: string; ordinary: true }
  | {
      schema: string;
      table: string;
      ordinary: false;
      strategy: 'range' | 'list' | 'hash';
      columns: readonly string[];
    }
  | { schema: string; table: string; ordinary: false; unsupported: true };

function inventory(
  value: MigrationPartitionKeyInventory,
  side: 'before' | 'after',
  sources: readonly MigrationSource[],
): {
  tables: Map<string, Parsed>;
  inconclusive: MigrationTablePartitionKeyInconclusive[];
} {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.tables) ||
    value.tables.length > LIMIT
  )
    throw new Error('invalid inventory');
  const tables = new Map<string, Parsed>();
  const inconclusive: MigrationTablePartitionKeyInconclusive[] = [];
  const duplicate = new Set<string>();
  for (const item of value.tables) {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      !validText(item.schema) ||
      !validText(item.table)
    )
      throw new Error('invalid table identity');
    const id = key(item.schema, item.table);
    if (tables.has(id) || duplicate.has(id)) {
      tables.delete(id);
      duplicate.add(id);
      continue;
    }
    if (item.partitioning === undefined) {
      tables.set(id, { schema: item.schema, table: item.table, ordinary: true });
      continue;
    }
    const spec = item.partitioning;
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
      tables.set(id, {
        schema: item.schema,
        table: item.table,
        ordinary: false,
        unsupported: true,
      });
      continue;
    }
    const record = spec as Record<string, unknown>;
    const supportedKeys = Object.keys(record).every(
      (name) => name === 'strategy' || name === 'columns',
    );
    const columns = record.columns;
    if (
      !supportedKeys ||
      !STRATEGIES.has(String(record.strategy)) ||
      !Array.isArray(columns) ||
      columns.length === 0 ||
      columns.length > 100 ||
      columns.some((column) => !validText(column)) ||
      new Set(columns).size !== columns.length
    ) {
      tables.set(id, {
        schema: item.schema,
        table: item.table,
        ordinary: false,
        unsupported: true,
      });
      continue;
    }
    tables.set(id, {
      schema: item.schema,
      table: item.table,
      ordinary: false,
      strategy: record.strategy as 'range' | 'list' | 'hash',
      columns: [...columns] as string[],
    });
  }
  for (const id of duplicate) {
    const [schema, table] = JSON.parse(id) as [string, string];
    inconclusive.push({
      code: 'inconclusive',
      reason: 'duplicate-table-identity',
      side,
      schema,
      table,
      sources,
    });
  }
  return { tables, inconclusive };
}

/** Compares decoded parent routing definitions only; performs no SQL parsing or I/O. */
export function compareMigrationTablePartitionKey(input: MigrationTablePartitionKeyInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationTablePartitionKeyDiagnostic[];
  readonly inconclusive: readonly MigrationTablePartitionKeyInconclusive[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = inventory(input.before, 'before', sources);
  const after = inventory(input.after, 'after', sources);
  const diagnostics: MigrationTablePartitionKeyDiagnostic[] = [];
  const inconclusive = [...before.inconclusive, ...after.inconclusive];
  if (!input.before.complete || !input.after.complete) {
    const side =
      !input.before.complete && !input.after.complete
        ? 'both'
        : !input.before.complete
          ? 'before'
          : 'after';
    inconclusive.push({ code: 'inconclusive', reason: 'incomplete-inventory', side, sources });
  } else {
    const ids = [...new Set([...before.tables.keys(), ...after.tables.keys()])].sort(compareText);
    for (const id of ids) {
      const previous = before.tables.get(id);
      const next = after.tables.get(id);
      const current = previous ?? next!;
      if (!previous || !next) {
        inconclusive.push({
          code: 'inconclusive',
          reason: 'missing-table-observation',
          side: previous ? 'after' : 'before',
          schema: current.schema,
          table: current.table,
          sources,
        });
        continue;
      }
      if (previous.ordinary && next.ordinary) continue;
      if (previous.ordinary && !next.ordinary) {
        if ('unsupported' in next)
          inconclusive.push({
            code: 'inconclusive',
            reason: 'unsupported-partition-declaration',
            side: 'after',
            schema: next.schema,
            table: next.table,
            sources,
          });
        else
          diagnostics.push({
            code: 'partitioning-added',
            schema: next.schema,
            table: next.table,
            strategy: next.strategy,
            columns: next.columns,
            sources,
          });
        continue;
      }
      if (!previous.ordinary && next.ordinary) {
        if ('unsupported' in previous)
          inconclusive.push({
            code: 'inconclusive',
            reason: 'unsupported-partition-declaration',
            side: 'before',
            schema: previous.schema,
            table: previous.table,
            sources,
          });
        else
          diagnostics.push({
            code: 'partitioning-removed',
            schema: previous.schema,
            table: previous.table,
            strategy: previous.strategy,
            columns: previous.columns,
            sources,
          });
        continue;
      }
      if (previous.ordinary || next.ordinary) continue;
      if ('unsupported' in previous || 'unsupported' in next) {
        for (const side of ['before', 'after'] as const)
          inconclusive.push({
            code: 'inconclusive',
            reason: 'unsupported-partition-declaration',
            side,
            schema: previous.schema,
            table: previous.table,
            sources,
          });
        continue;
      }
      if (previous.strategy !== next.strategy)
        diagnostics.push({
          code: 'partition-strategy-changed',
          schema: previous.schema,
          table: previous.table,
          beforeStrategy: previous.strategy,
          afterStrategy: next.strategy,
          sources,
        });
      if (JSON.stringify(previous.columns) !== JSON.stringify(next.columns))
        diagnostics.push({
          code: 'partition-columns-changed',
          schema: previous.schema,
          table: previous.table,
          strategy: next.strategy,
          beforeColumns: previous.columns,
          afterColumns: next.columns,
          sources,
        });
    }
  }
  diagnostics.sort(
    (a, b) =>
      compareText(key(a.schema, a.table), key(b.schema, b.table)) || compareText(a.code, b.code),
  );
  inconclusive.sort((a, b) => compareText(JSON.stringify(a), JSON.stringify(b)));
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
    inconclusive,
  };
}
