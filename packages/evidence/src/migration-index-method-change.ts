/** Offline comparison of effective access methods for surviving normalized indexes. */
import type { MigrationSource } from './migration-column-delta.js';

export interface IndexMethodDefinition {
  readonly schema?: string;
  readonly table?: string;
  readonly name?: string;
  readonly method?: string;
  readonly keyColumns?: readonly string[];
}

export interface IndexMethodInventory {
  readonly complete: boolean;
  readonly indexes: readonly IndexMethodDefinition[];
}

export interface MigrationIndexMethodChangeInput {
  readonly before: IndexMethodInventory;
  readonly after: IndexMethodInventory;
  readonly beforeSources: readonly MigrationSource[];
  readonly afterSources: readonly MigrationSource[];
}

export type IndexMethodInconclusiveReason =
  'missing-metadata' | 'unknown-method' | 'key-definition-changed' | 'ambiguous-identity';

export type MigrationIndexMethodChangeDiagnostic =
  | {
      readonly code: 'index-method-changed';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly beforeMethod: string;
      readonly afterMethod: string;
      readonly keyColumns: readonly string[];
      readonly beforeSources: readonly MigrationSource[];
      readonly afterSources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-method-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly beforeSources: readonly MigrationSource[];
      readonly afterSources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-method-inconclusive';
      readonly side: 'before' | 'after' | 'both';
      readonly reason: IndexMethodInconclusiveReason;
      readonly schema?: string;
      readonly table?: string;
      readonly name?: string;
      readonly beforeSources: readonly MigrationSource[];
      readonly afterSources: readonly MigrationSource[];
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

function sources(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error('invalid sources');
  const normalized = Array.from(value, (source) => {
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
  for (let i = 1; i < normalized.length; i++) {
    if (
      normalized[i]!.path === normalized[i - 1]!.path &&
      normalized[i]!.line === normalized[i - 1]!.line
    )
      throw new Error('invalid source');
  }
  return normalized;
}

interface NormalizedIndex {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly method?: string;
  readonly keyColumns: readonly string[];
}

function key(schema: string, table: string, name: string): string {
  return JSON.stringify([schema, table, name]);
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function readInventory(
  value: IndexMethodInventory,
  side: 'before' | 'after',
  beforeSources: readonly MigrationSource[],
  afterSources: readonly MigrationSource[],
) {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.indexes) ||
    value.indexes.length > LIMIT
  )
    throw new Error('invalid inventory');
  const byKey = new Map<string, NormalizedIndex>();
  const blocked = new Set<string>();
  const inconclusive: Extract<
    MigrationIndexMethodChangeDiagnostic,
    { code: 'index-method-inconclusive' }
  >[] = [];
  const refs = { beforeSources, afterSources };
  for (const item of value.indexes) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('invalid index');
    const schema = text(item.schema) ? item.schema : undefined;
    const table = text(item.table) ? item.table : undefined;
    const name = text(item.name) ? item.name : undefined;
    const context = {
      ...(schema ? { schema } : {}),
      ...(table ? { table } : {}),
      ...(name ? { name } : {}),
    };
    let reason: IndexMethodInconclusiveReason | undefined;
    if (!schema || !table || !name) reason = 'missing-metadata';
    else if (
      !Array.isArray(item.keyColumns) ||
      item.keyColumns.length === 0 ||
      item.keyColumns.some((column: unknown) => !text(column))
    )
      reason = 'missing-metadata';
    else if (item.method !== undefined && !text(item.method)) reason = 'missing-metadata';
    else if (!text(item.method)) reason = 'unknown-method';
    if (reason) {
      if (schema && table && name) blocked.add(key(schema, table, name));
      inconclusive.push({ code: 'index-method-inconclusive', side, reason, ...context, ...refs });
      continue;
    }
    const identity = key(schema!, table!, name!);
    if (byKey.has(identity) || blocked.has(identity)) {
      byKey.delete(identity);
      if (!blocked.has(identity)) {
        blocked.add(identity);
        inconclusive.push({
          code: 'index-method-inconclusive',
          side,
          reason: 'ambiguous-identity',
          schema: schema!,
          table: table!,
          name: name!,
          ...refs,
        });
      }
      continue;
    }
    byKey.set(identity, {
      schema: schema!,
      table: table!,
      name: name!,
      method: (item.method as string).trim().toLowerCase(),
      keyColumns: [...(item.keyColumns as readonly string[])],
    });
  }
  return { byKey, blocked, inconclusive };
}

/** Compares known effective methods for surviving indexes with unchanged ordered keys. */
export function compareMigrationIndexMethodChange(input: MigrationIndexMethodChangeInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationIndexMethodChangeDiagnostic[];
} {
  if (!input) throw new Error('invalid input');
  const beforeSources = sources(input.beforeSources);
  const afterSources = sources(input.afterSources);
  const before = readInventory(input.before, 'before', beforeSources, afterSources);
  const after = readInventory(input.after, 'after', beforeSources, afterSources);
  const diagnostics: MigrationIndexMethodChangeDiagnostic[] = [];
  if (!input.before.complete || !input.after.complete) {
    const side =
      !input.before.complete && !input.after.complete
        ? 'both'
        : !input.before.complete
          ? 'before'
          : 'after';
    diagnostics.push({
      code: 'index-method-inventory-incomplete',
      side,
      beforeSources,
      afterSources,
    });
  }
  const inconclusive = [...before.inconclusive, ...after.inconclusive].sort((a, b) =>
    compareStrings(
      JSON.stringify([a.side, a.schema ?? '', a.table ?? '', a.name ?? '', a.reason]),
      JSON.stringify([b.side, b.schema ?? '', b.table ?? '', b.name ?? '', b.reason]),
    ),
  );
  diagnostics.push(...inconclusive);
  if (input.before.complete && input.after.complete) {
    const findings: Extract<
      MigrationIndexMethodChangeDiagnostic,
      { code: 'index-method-changed' }
    >[] = [];
    const unresolved: Extract<
      MigrationIndexMethodChangeDiagnostic,
      { code: 'index-method-inconclusive' }
    >[] = [];
    for (const [identity, beforeIndex] of before.byKey) {
      if (before.blocked.has(identity) || after.blocked.has(identity)) continue;
      const afterIndex = after.byKey.get(identity);
      if (!afterIndex) continue;
      const context = {
        schema: beforeIndex.schema,
        table: beforeIndex.table,
        name: beforeIndex.name,
        beforeSources,
        afterSources,
      };
      if (
        beforeIndex.keyColumns.length !== afterIndex.keyColumns.length ||
        beforeIndex.keyColumns.some((column, i) => column !== afterIndex.keyColumns[i])
      ) {
        unresolved.push({
          code: 'index-method-inconclusive',
          side: 'both',
          reason: 'key-definition-changed',
          ...context,
        });
      } else if (beforeIndex.method !== afterIndex.method) {
        findings.push({
          code: 'index-method-changed',
          ...context,
          beforeMethod: beforeIndex.method!,
          afterMethod: afterIndex.method!,
          keyColumns: beforeIndex.keyColumns,
        });
      }
    }
    unresolved.sort((a, b) =>
      compareStrings(
        JSON.stringify([a.schema, a.table, a.name, a.reason]),
        JSON.stringify([b.schema, b.table, b.name, b.reason]),
      ),
    );
    findings.sort((a, b) =>
      compareStrings(
        JSON.stringify([a.schema, a.table, a.name]),
        JSON.stringify([b.schema, b.table, b.name]),
      ),
    );
    diagnostics.push(...unresolved, ...findings);
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
