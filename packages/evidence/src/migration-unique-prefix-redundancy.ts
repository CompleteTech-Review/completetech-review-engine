/** Offline evidence for newly added indexes that duplicate a unique leading lookup path. */
import type { MigrationSource } from './migration-column-delta.js';

export interface UniquePrefixKey {
  readonly column?: string;
  readonly collation?: string | null;
  readonly operatorClass?: string;
  readonly direction?: 'asc' | 'desc';
  readonly nulls?: 'first' | 'last';
}

export interface UniquePrefixIndexDefinition {
  readonly schema?: string;
  readonly table?: string;
  readonly name?: string;
  readonly unique?: boolean;
  readonly method?: string;
  readonly predicate?: 'unconditional' | 'partial';
  readonly keys?: readonly UniquePrefixKey[];
  readonly includedColumns?: readonly string[];
}

export interface UniquePrefixInventory {
  readonly complete: boolean;
  readonly tables: readonly { readonly schema: string; readonly table: string }[];
  readonly indexes: readonly UniquePrefixIndexDefinition[];
}

export interface MigrationUniquePrefixRedundancyInput {
  readonly before: UniquePrefixInventory;
  readonly after: UniquePrefixInventory;
  readonly sources: readonly MigrationSource[];
}

export type MigrationUniquePrefixRedundancyDiagnostic =
  | {
      readonly code: 'index-unique-prefix-redundancy';
      readonly schema: string;
      readonly table: string;
      readonly candidate: { readonly name: string; readonly trailingColumns: readonly string[] };
      readonly uniqueLookup: { readonly name: string; readonly columns: readonly string[] };
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'unique-prefix-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'unique-prefix-inconclusive';
      readonly side: 'before' | 'after';
      readonly reason: 'missing-metadata' | 'ambiguous-identity';
      readonly schema?: string;
      readonly table?: string;
      readonly name?: string;
      readonly sources: readonly MigrationSource[];
    };

const LIMIT = 10000;
const VERSION = '1.0.0';

function text(value: unknown, max = 256): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= max &&
    ![...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  );
}

function sourcesOf(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 100)
    throw new Error('invalid sources');
  const result = value
    .map((s) => {
      if (
        !s ||
        !text(s.path, 512) ||
        !/^[A-Za-z0-9_./-]+$/.test(s.path) ||
        s.path.split('/').some((p: string) => !p || p === '.' || p === '..') ||
        !Number.isSafeInteger(s.line) ||
        s.line < 1
      )
        throw new Error('invalid source');
      return { path: s.path, line: s.line };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < result.length; i++)
    if (result[i]!.path === result[i - 1]!.path && result[i]!.line === result[i - 1]!.line)
      throw new Error('invalid source');
  return result;
}

type Normalized = {
  schema: string;
  table: string;
  name: string;
  unique: boolean;
  method: string;
  predicate: 'unconditional' | 'partial';
  keys: readonly Required<UniquePrefixKey>[];
  includedColumns: readonly string[];
};
const identity = (i: Pick<Normalized, 'schema' | 'table' | 'name'>) =>
  JSON.stringify([i.schema, i.table, i.name]);
const tableIdentity = (schema: string, table: string) => JSON.stringify([schema, table]);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function read(
  value: UniquePrefixInventory,
  side: 'before' | 'after',
  sources: readonly MigrationSource[],
) {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.tables) ||
    value.tables.length > LIMIT ||
    !Array.isArray(value.indexes) ||
    value.indexes.length > LIMIT
  )
    throw new Error('invalid inventory');
  const tables = new Set<string>();
  for (const entry of value.tables) {
    if (!entry || !text(entry.schema) || !text(entry.table)) throw new Error('invalid inventory');
    const key = tableIdentity(entry.schema, entry.table);
    if (tables.has(key)) throw new Error('invalid inventory');
    tables.add(key);
  }
  const indexes = new Map<string, Normalized>();
  const blocked = new Set<string>();
  const inconclusive: Extract<
    MigrationUniquePrefixRedundancyDiagnostic,
    { code: 'unique-prefix-inconclusive' }
  >[] = [];
  for (const raw of value.indexes) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid index');
    const schema = text(raw.schema) ? raw.schema : undefined;
    const table = text(raw.table) ? raw.table : undefined;
    const name = text(raw.name) ? raw.name : undefined;
    const context = {
      ...(schema ? { schema } : {}),
      ...(table ? { table } : {}),
      ...(name ? { name } : {}),
    };
    let valid =
      !!schema &&
      !!table &&
      !!name &&
      typeof raw.unique === 'boolean' &&
      text(raw.method) &&
      raw.predicate !== undefined &&
      (raw.predicate === 'unconditional' || raw.predicate === 'partial') &&
      Array.isArray(raw.keys) &&
      raw.keys.length > 0;
    const keys: Required<UniquePrefixKey>[] = [];
    if (valid)
      for (const key of raw.keys!) {
        if (
          !key ||
          typeof key !== 'object' ||
          Array.isArray(key) ||
          !text(key.column) ||
          !(key.collation === null || text(key.collation)) ||
          !text(key.operatorClass) ||
          (key.direction !== 'asc' && key.direction !== 'desc') ||
          (key.nulls !== 'first' && key.nulls !== 'last')
        ) {
          valid = false;
          break;
        }
        keys.push({
          column: key.column,
          collation: key.collation,
          operatorClass: key.operatorClass,
          direction: key.direction,
          nulls: key.nulls,
        });
      }
    if (
      raw.includedColumns !== undefined &&
      (!Array.isArray(raw.includedColumns) || raw.includedColumns.some((c: unknown) => !text(c)))
    )
      valid = false;
    if (!valid) {
      if (schema && table && name) blocked.add(identity({ schema, table, name }));
      inconclusive.push({
        code: 'unique-prefix-inconclusive',
        side,
        reason: 'missing-metadata',
        ...context,
        sources,
      });
      continue;
    }
    const item: Normalized = {
      schema: schema!,
      table: table!,
      name: name!,
      unique: raw.unique!,
      method: raw.method!,
      predicate: raw.predicate as 'unconditional' | 'partial',
      keys,
      includedColumns: [...(raw.includedColumns ?? [])],
    };
    const key = identity(item);
    if (indexes.has(key) || blocked.has(key)) {
      indexes.delete(key);
      blocked.add(key);
      if (
        !inconclusive.some(
          (d) =>
            d.name === item.name &&
            d.schema === item.schema &&
            d.table === item.table &&
            d.reason === 'ambiguous-identity',
        )
      )
        inconclusive.push({
          code: 'unique-prefix-inconclusive',
          side,
          reason: 'ambiguous-identity',
          schema: item.schema,
          table: item.table,
          name: item.name,
          sources,
        });
    } else indexes.set(key, item);
  }
  return { indexes, blocked, inconclusive };
}

function sameSemantics(a: Required<UniquePrefixKey>, b: Required<UniquePrefixKey>): boolean {
  return (
    a.column === b.column &&
    a.collation === b.collation &&
    a.operatorClass === b.operatorClass &&
    a.direction === b.direction &&
    a.nulls === b.nulls
  );
}

function prefixKey(index: Normalized, length: number): string {
  return JSON.stringify([
    index.schema,
    index.table,
    index.method,
    index.keys
      .slice(0, length)
      .map((key) => [key.column, key.collation, key.operatorClass, key.direction, key.nulls]),
  ]);
}

/** Finds newly added index candidates only when a complete inventory proves an exact unique-key prefix. */
export function compareMigrationUniquePrefixRedundancy(
  input: MigrationUniquePrefixRedundancyInput,
) {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const sources = sourcesOf(input.sources);
  const before = read(input.before, 'before', sources);
  const after = read(input.after, 'after', sources);
  const diagnostics: MigrationUniquePrefixRedundancyDiagnostic[] = [];
  if (!input.before.complete || !input.after.complete) {
    const side =
      !input.before.complete && !input.after.complete
        ? 'both'
        : !input.before.complete
          ? 'before'
          : 'after';
    diagnostics.push({ code: 'unique-prefix-inventory-incomplete', side, sources });
  } else {
    const retainedTables = new Set(
      [...input.before.tables.map((t) => tableIdentity(t.schema, t.table))].filter((table) =>
        input.after.tables.some((t) => tableIdentity(t.schema, t.table) === table),
      ),
    );
    const retainedUniquePrefixes = new Map<string, Normalized>();
    for (const index of after.indexes.values()) {
      const old = before.indexes.get(identity(index));
      if (
        !old ||
        !old.unique ||
        old.predicate !== 'unconditional' ||
        !index.unique ||
        index.predicate !== 'unconditional' ||
        index.method !== 'btree' ||
        old.method !== index.method ||
        old.keys.length !== index.keys.length ||
        !old.keys.every((key, n) => sameSemantics(key, index.keys[n]!))
      )
        continue;
      retainedUniquePrefixes.set(prefixKey(index, index.keys.length), index);
    }
    const findings: Extract<
      MigrationUniquePrefixRedundancyDiagnostic,
      { code: 'index-unique-prefix-redundancy' }
    >[] = [];
    for (const candidate of after.indexes.values()) {
      const id = identity(candidate);
      if (
        before.indexes.has(id) ||
        before.blocked.has(id) ||
        after.blocked.has(id) ||
        !retainedTables.has(tableIdentity(candidate.schema, candidate.table)) ||
        candidate.predicate !== 'unconditional' ||
        candidate.method !== 'btree'
      )
        continue;
      if (candidate.keys.length < 1) continue;
      let unique: Normalized | undefined;
      for (let length = 1; length <= candidate.keys.length; length++) {
        const match = retainedUniquePrefixes.get(prefixKey(candidate, length));
        if (match && (!unique || cmp(match.name, unique.name) < 0)) unique = match;
      }
      if (!unique) continue;
      findings.push({
        code: 'index-unique-prefix-redundancy',
        schema: candidate.schema,
        table: candidate.table,
        candidate: {
          name: candidate.name,
          trailingColumns: candidate.keys.slice(unique.keys.length).map((key) => key.column),
        },
        uniqueLookup: { name: unique.name, columns: unique.keys.map((key) => key.column) },
        sources,
      });
    }
    findings.sort((a, b) =>
      cmp(
        JSON.stringify([a.schema, a.table, a.candidate.name, a.uniqueLookup.name]),
        JSON.stringify([b.schema, b.table, b.candidate.name, b.uniqueLookup.name]),
      ),
    );
    diagnostics.push(...findings);
  }
  diagnostics.push(
    ...[...before.inconclusive, ...after.inconclusive].sort((a, b) =>
      cmp(
        JSON.stringify([a.side, a.schema ?? '', a.table ?? '', a.name ?? '', a.reason]),
        JSON.stringify([b.side, b.schema ?? '', b.table ?? '', b.name ?? '', b.reason]),
      ),
    ),
  );
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' as const },
    diagnostics,
  };
}
