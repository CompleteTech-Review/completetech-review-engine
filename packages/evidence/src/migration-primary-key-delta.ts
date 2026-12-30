/** Offline comparison of caller-normalized declared primary-key inventories. */
import type { MigrationSource } from './migration-column-delta.js';

export interface PrimaryKeyDefinition {
  readonly schema?: string;
  readonly table?: string;
  readonly name?: string;
  readonly columns?: readonly string[];
  readonly expressions?: readonly string[];
}

export interface PrimaryKeyInventory {
  readonly complete: boolean;
  readonly tables: readonly { readonly schema: string; readonly table: string }[];
  readonly primaryKeys: readonly PrimaryKeyDefinition[];
}

export interface MigrationPrimaryKeyDeltaInput {
  readonly before: PrimaryKeyInventory;
  readonly after: PrimaryKeyInventory;
  readonly sources: readonly MigrationSource[];
}

export type MigrationPrimaryKeyDeltaDiagnostic =
  | {
      readonly code: 'primary-key-removed';
      readonly schema: string;
      readonly table: string;
      readonly columns: readonly string[];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'primary-key-membership-changed';
      readonly schema: string;
      readonly table: string;
      readonly beforeColumns: readonly string[];
      readonly afterColumns: readonly string[];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'primary-key-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'primary-key-inconclusive';
      readonly side: 'before' | 'after';
      readonly reason:
        | 'unsupported-expression'
        | 'unresolved-identity'
        | 'duplicate-column'
        | 'conflicting-declarations';
      readonly schema?: string;
      readonly table?: string;
      readonly sources: readonly MigrationSource[];
    };

const LIMIT = 10000;
const VERSION = '1.0.0';

function text(value: unknown, max = 256): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= max &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}

function tableKey(schema: string, table: string): string {
  return JSON.stringify([schema, table]);
}

function sourceList(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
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
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line)
      throw new Error('invalid source');
  }
  return sources;
}

interface NormalizedKey {
  readonly schema: string;
  readonly table: string;
  readonly columns: readonly string[];
}

function inventory(
  value: PrimaryKeyInventory,
  side: 'before' | 'after',
  sources: readonly MigrationSource[],
) {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.tables) ||
    !Array.isArray(value.primaryKeys) ||
    value.tables.length > LIMIT ||
    value.primaryKeys.length > LIMIT
  )
    throw new Error('invalid inventory');
  const tables = new Set<string>();
  for (const item of value.tables) {
    if (!item || !text(item.schema) || !text(item.table)) throw new Error('invalid inventory');
    const key = tableKey(item.schema, item.table);
    if (tables.has(key)) throw new Error('invalid inventory');
    tables.add(key);
  }
  const valid: NormalizedKey[] = [];
  const inconclusive: Extract<
    MigrationPrimaryKeyDeltaDiagnostic,
    { code: 'primary-key-inconclusive' }
  >[] = [];
  for (const item of value.primaryKeys) {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new Error('invalid primary key');
    const schema = text(item.schema) ? item.schema : undefined;
    const table = text(item.table) ? item.table : undefined;
    const context = { ...(schema ? { schema } : {}), ...(table ? { table } : {}) };
    let reason:
      | Extract<MigrationPrimaryKeyDeltaDiagnostic, { code: 'primary-key-inconclusive' }>['reason']
      | undefined;
    if (
      !schema ||
      !table ||
      !text(item.name) ||
      !Array.isArray(item.columns) ||
      !tables.has(tableKey(schema, table))
    )
      reason = 'unresolved-identity';
    else if ((item.expressions?.length ?? 0) > 0) reason = 'unsupported-expression';
    else if (item.columns.length === 0 || item.columns.some((column: unknown) => !text(column)))
      reason = 'unresolved-identity';
    else if (new Set(item.columns).size !== item.columns.length) reason = 'duplicate-column';
    if (reason) {
      inconclusive.push({ code: 'primary-key-inconclusive', side, reason, ...context, sources });
      continue;
    }
    valid.push({
      schema: schema!,
      table: table!,
      columns: [...(item.columns as readonly string[])].sort(),
    });
  }
  const byTable = new Map<string, NormalizedKey[]>();
  for (const key of valid)
    byTable.set(tableKey(key.schema, key.table), [
      ...(byTable.get(tableKey(key.schema, key.table)) ?? []),
      key,
    ]);
  const conflicting = new Set<string>();
  for (const [key, declarations] of byTable) {
    if (declarations.length > 1) {
      conflicting.add(key);
      const first = declarations[0]!;
      inconclusive.push({
        code: 'primary-key-inconclusive',
        side,
        reason: 'conflicting-declarations',
        schema: first.schema,
        table: first.table,
        sources,
      });
    }
  }
  return { tables, byTable, inconclusive, conflicting };
}

/** Compares declared key membership only; it does not parse SQL or inspect rows. */
export function compareMigrationPrimaryKeyDelta(input: MigrationPrimaryKeyDeltaInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationPrimaryKeyDeltaDiagnostic[];
} {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = inventory(input.before, 'before', sources);
  const after = inventory(input.after, 'after', sources);
  const diagnostics: MigrationPrimaryKeyDeltaDiagnostic[] = [];
  if (!input.before.complete || !input.after.complete) {
    const side =
      !input.before.complete && !input.after.complete
        ? 'both'
        : !input.before.complete
          ? 'before'
          : 'after';
    diagnostics.push({ code: 'primary-key-inventory-incomplete', side, sources });
  }
  const uncertain = [...before.inconclusive, ...after.inconclusive].sort((a, b) => {
    const x = JSON.stringify([a.side, a.schema ?? '', a.table ?? '', a.reason]);
    const y = JSON.stringify([b.side, b.schema ?? '', b.table ?? '', b.reason]);
    return x < y ? -1 : x > y ? 1 : 0;
  });
  diagnostics.push(...uncertain);
  if (input.before.complete && input.after.complete) {
    const unresolvedIdentity = uncertain.some((item) => item.reason === 'unresolved-identity');
    for (const table of [...before.tables].filter((key) => after.tables.has(key)).sort()) {
      if (before.conflicting.has(table) || after.conflicting.has(table)) continue;
      if (unresolvedIdentity) continue;
      if (
        [...before.inconclusive, ...after.inconclusive].some(
          (item) => !item.schema || !item.table || tableKey(item.schema, item.table) === table,
        )
      )
        continue;
      const previous = before.byTable.get(table)?.[0];
      const next = after.byTable.get(table)?.[0];
      if (!previous || !next) {
        if (previous)
          diagnostics.push({
            code: 'primary-key-removed',
            schema: previous.schema,
            table: previous.table,
            columns: previous.columns,
            sources,
          });
      } else if (JSON.stringify(previous.columns) !== JSON.stringify(next.columns)) {
        diagnostics.push({
          code: 'primary-key-membership-changed',
          schema: previous.schema,
          table: previous.table,
          beforeColumns: previous.columns,
          afterColumns: next.columns,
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
