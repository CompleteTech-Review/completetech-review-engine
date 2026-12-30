/** Offline comparison of caller-normalized ordinary index inventories. */
import type { MigrationSource } from './migration-column-delta.js';

export interface MigrationIndexDefinition {
  readonly schema?: string;
  readonly table?: string;
  readonly name?: string;
  readonly method?: string;
  readonly columns?: readonly string[];
  readonly unique?: boolean;
  readonly primary?: boolean;
  readonly partial?: boolean;
  readonly expressions?: readonly string[];
}

export interface MigrationIndexInventory {
  readonly complete: boolean;
  readonly tables: readonly { readonly schema: string; readonly table: string }[];
  readonly indexes: readonly MigrationIndexDefinition[];
}

export interface MigrationIndexRemovalsInput {
  readonly before: MigrationIndexInventory;
  readonly after: MigrationIndexInventory;
  readonly sources: readonly MigrationSource[];
}

export type MigrationIndexRemovalDiagnostic =
  | {
      readonly code: 'ordinary-index-removed';
      readonly schema: string;
      readonly table: string;
      readonly method: string;
      readonly columns: readonly string[];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-comparison-inconclusive';
      readonly side: 'before' | 'after';
      readonly reason: 'partial-index' | 'expression-key' | 'unresolved-identity';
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

interface NormalizedIndex {
  readonly schema: string;
  readonly table: string;
  readonly method: string;
  readonly columns: readonly string[];
}

function tableKey(schema: string, table: string): string {
  return JSON.stringify([schema, table]);
}

function coverageKey(index: NormalizedIndex): string {
  return JSON.stringify([index.schema, index.table, index.method, index.columns]);
}

function inventory(
  value: MigrationIndexInventory,
  side: 'before' | 'after',
  sources: readonly MigrationSource[],
) {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.tables) ||
    !Array.isArray(value.indexes) ||
    value.tables.length > LIMIT ||
    value.indexes.length > LIMIT
  )
    throw new Error('invalid inventory');
  const tables = new Set<string>();
  for (const item of value.tables) {
    if (!item || !text(item.schema) || !text(item.table)) throw new Error('invalid inventory');
    const key = tableKey(item.schema, item.table);
    if (tables.has(key)) throw new Error('invalid inventory');
    tables.add(key);
  }
  const supported: NormalizedIndex[] = [];
  const inconclusive: Extract<
    MigrationIndexRemovalDiagnostic,
    { code: 'index-comparison-inconclusive' }
  >[] = [];
  for (const index of value.indexes) {
    if (!index || typeof index !== 'object' || Array.isArray(index))
      throw new Error('invalid index');
    // Unique and primary indexes are not removal candidates, but still retain coverage after.
    if (side === 'before' && (index.unique === true || index.primary === true)) continue;
    const schema = text(index.schema) ? index.schema : undefined;
    const table = text(index.table) ? index.table : undefined;
    const context = { ...(schema ? { schema } : {}), ...(table ? { table } : {}) };
    let reason: 'partial-index' | 'expression-key' | 'unresolved-identity' | undefined;
    if (
      !schema ||
      !table ||
      !text(index.name) ||
      !text(index.method) ||
      !Array.isArray(index.columns)
    ) {
      reason = 'unresolved-identity';
    } else if (index.partial === true) {
      reason = 'partial-index';
    } else if ((index.expressions?.length ?? 0) > 0) {
      reason = 'expression-key';
    } else if (
      index.columns.length === 0 ||
      index.columns.some((column: unknown) => !text(column))
    ) {
      reason = 'unresolved-identity';
    }
    if (reason) {
      inconclusive.push({
        code: 'index-comparison-inconclusive',
        side,
        reason,
        ...context,
        sources,
      });
      continue;
    }
    supported.push({
      schema: schema!,
      table: table!,
      method: (index.method as string).toLowerCase(),
      columns: [...(index.columns as readonly string[])],
    });
  }
  return { supported, inconclusive, tables };
}

/** Compares ordinary index coverage only; it does not execute migrations or measure performance. */
export function compareMigrationIndexRemovals(input: MigrationIndexRemovalsInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationIndexRemovalDiagnostic[];
} {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = inventory(input.before, 'before', sources);
  const after = inventory(input.after, 'after', sources);
  const diagnostics: MigrationIndexRemovalDiagnostic[] = [];
  if (!input.before.complete || !input.after.complete) {
    const side =
      !input.before.complete && !input.after.complete
        ? 'both'
        : !input.before.complete
          ? 'before'
          : 'after';
    diagnostics.push({ code: 'index-inventory-incomplete', side, sources });
  }
  const unsupported = [...before.inconclusive, ...after.inconclusive].sort((a, b) => {
    const left = JSON.stringify([a.side, a.schema ?? '', a.table ?? '', a.reason]);
    const right = JSON.stringify([b.side, b.schema ?? '', b.table ?? '', b.reason]);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  diagnostics.push(...unsupported);

  if (input.before.complete && input.after.complete) {
    const retained = new Set([...before.tables].filter((item) => after.tables.has(item)));
    const blockedTables = new Set<string>();
    let unresolvedIdentity = false;
    for (const item of [...before.inconclusive, ...after.inconclusive]) {
      if (item.reason === 'unresolved-identity') unresolvedIdentity = true;
      else if (item.schema && item.table) blockedTables.add(tableKey(item.schema, item.table));
    }
    const existing = new Set(
      before.supported
        .filter((item) => retained.has(tableKey(item.schema, item.table)))
        .map(coverageKey),
    );
    const remaining = new Set(after.supported.map(coverageKey));
    const removed = new Map<string, NormalizedIndex>();
    for (const item of before.supported) {
      const table = tableKey(item.schema, item.table);
      const key = coverageKey(item);
      if (
        retained.has(table) &&
        !blockedTables.has(table) &&
        !unresolvedIdentity &&
        existing.has(key) &&
        !remaining.has(key)
      )
        removed.set(key, item);
    }
    for (const item of [...removed.values()].sort((a, b) =>
      coverageKey(a) < coverageKey(b) ? -1 : coverageKey(a) > coverageKey(b) ? 1 : 0,
    )) {
      diagnostics.push({
        code: 'ordinary-index-removed',
        schema: item.schema,
        table: item.table,
        method: item.method,
        columns: item.columns,
        sources,
      });
    }
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
