/** Offline comparison of resolved operator classes on retained ordinary index keys. */
import type { MigrationSource } from './migration-column-delta.js';

export interface IndexOperatorClassIdentity {
  readonly schema?: string;
  readonly name?: string;
  /** How the caller resolved the identity; both forms compare by schema and name. */
  readonly resolution?: 'explicit' | 'default';
}

export interface IndexOperatorClassKey {
  readonly column?: string;
  readonly operatorClass?: IndexOperatorClassIdentity;
  readonly expression?: string;
}

export interface IndexOperatorClassDefinition {
  readonly schema?: string;
  readonly table?: string;
  readonly name?: string;
  readonly method?: string;
  /** Included columns are accepted as inventory context and never compared. */
  readonly includedColumns?: readonly string[];
  /** Ordered ordinary key columns only. Included columns do not belong here. */
  readonly keys?: readonly IndexOperatorClassKey[];
}

export interface IndexOperatorClassInventory {
  readonly complete: boolean;
  readonly indexes: readonly IndexOperatorClassDefinition[];
}

export interface MigrationIndexOperatorClassesInput {
  readonly before: IndexOperatorClassInventory;
  readonly after: IndexOperatorClassInventory;
  readonly sources: readonly MigrationSource[];
}

export type MigrationIndexOperatorClassesDiagnostic =
  | {
      readonly code: 'index-key-operator-class-changed';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly method: string;
      readonly column: string;
      readonly beforeOperatorClass: IndexOperatorClassIdentity;
      readonly afterOperatorClass: IndexOperatorClassIdentity;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-operator-class-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'index-operator-class-inconclusive';
      readonly side: 'before' | 'after' | 'both';
      readonly reason: 'missing-metadata' | 'expression-key' | 'ambiguous-identity';
      readonly schema?: string;
      readonly table?: string;
      readonly name?: string;
      readonly column?: string;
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

interface ResolvedIndex {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly method: string;
  readonly keys: readonly {
    readonly column: string;
    readonly operatorClass: IndexOperatorClassIdentity;
  }[];
}

function indexKey(schema: string, table: string, name: string): string {
  return JSON.stringify([schema, table, name]);
}

function readInventory(
  value: IndexOperatorClassInventory,
  side: 'before' | 'after',
  sources: readonly MigrationSource[],
) {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.indexes) ||
    value.indexes.length > LIMIT
  )
    throw new Error('invalid inventory');
  const entries = new Map<string, ResolvedIndex>();
  const blocked = new Set<string>();
  const inconclusive: Extract<
    MigrationIndexOperatorClassesDiagnostic,
    { code: 'index-operator-class-inconclusive' }
  >[] = [];
  for (const entry of value.indexes) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error('invalid index');
    const schema = text(entry.schema) ? entry.schema : undefined;
    const table = text(entry.table) ? entry.table : undefined;
    const name = text(entry.name) ? entry.name : undefined;
    const context = {
      ...(schema ? { schema } : {}),
      ...(table ? { table } : {}),
      ...(name ? { name } : {}),
    };
    const id = schema && table && name ? indexKey(schema, table, name) : undefined;
    let reason: 'missing-metadata' | 'expression-key' | 'ambiguous-identity' | undefined;
    let reasonColumn: string | undefined;
    if (
      !schema ||
      !table ||
      !name ||
      !text(entry.method) ||
      !Array.isArray(entry.keys) ||
      entry.keys.length === 0
    ) {
      reason = 'missing-metadata';
    }
    const normalized: { column: string; operatorClass: IndexOperatorClassIdentity }[] = [];
    const columns = new Set<string>();
    if (!reason && entry.keys) {
      for (const key of entry.keys) {
        if (!key || typeof key !== 'object' || Array.isArray(key)) {
          reason = 'missing-metadata';
          break;
        }
        if (key.expression !== undefined) {
          reason = text(key.expression) ? 'expression-key' : 'missing-metadata';
          break;
        }
        const opclass = key.operatorClass;
        if (
          !text(key.column) ||
          !opclass ||
          typeof opclass !== 'object' ||
          Array.isArray(opclass) ||
          !text(opclass.schema) ||
          !text(opclass.name) ||
          (opclass.resolution !== 'explicit' && opclass.resolution !== 'default')
        ) {
          reason = 'missing-metadata';
          reasonColumn = text(key.column) ? key.column : undefined;
          break;
        }
        if (columns.has(key.column)) {
          reason = 'ambiguous-identity';
          break;
        }
        columns.add(key.column);
        normalized.push({
          column: key.column,
          operatorClass: {
            schema: opclass.schema,
            name: opclass.name,
            resolution: opclass.resolution,
          },
        });
      }
    }
    if (reason) {
      if (id) blocked.add(id);
      inconclusive.push({
        code: 'index-operator-class-inconclusive',
        side,
        reason,
        ...context,
        ...(reasonColumn ? { column: reasonColumn } : {}),
        sources,
      });
      continue;
    }
    const key = id!;
    const resolved: ResolvedIndex = {
      schema: schema!,
      table: table!,
      name: name!,
      method: entry.method!,
      keys: normalized,
    };
    const existing = entries.get(key);
    if (existing) {
      entries.delete(key);
      blocked.add(key);
      if (
        !inconclusive.some(
          (d) =>
            d.reason === 'ambiguous-identity' &&
            d.schema === schema &&
            d.table === table &&
            d.name === name,
        )
      )
        inconclusive.push({
          code: 'index-operator-class-inconclusive',
          side,
          reason: 'ambiguous-identity',
          schema: schema!,
          table: table!,
          name: name!,
          sources,
        });
    } else if (!blocked.has(key)) entries.set(key, resolved);
  }
  return { entries, blocked, inconclusive };
}

function identityKey(value: IndexOperatorClassIdentity): string {
  return JSON.stringify([value.schema, value.name]);
}

/** Compares resolved operator classes for stable ordinary key columns in retained indexes. */
export function compareMigrationIndexOperatorClasses(input: MigrationIndexOperatorClassesInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationIndexOperatorClassesDiagnostic[];
} {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = readInventory(input.before, 'before', sources);
  const after = readInventory(input.after, 'after', sources);
  const diagnostics: MigrationIndexOperatorClassesDiagnostic[] = [];
  if (!input.before.complete || !input.after.complete)
    diagnostics.push({
      code: 'index-operator-class-inventory-incomplete',
      side:
        !input.before.complete && !input.after.complete
          ? 'both'
          : !input.before.complete
            ? 'before'
            : 'after',
      sources,
    });
  const inconclusive = [...before.inconclusive, ...after.inconclusive].sort((a, b) =>
    JSON.stringify([
      a.schema ?? '',
      a.table ?? '',
      a.name ?? '',
      a.column ?? '',
      a.side,
      a.reason,
    ]).localeCompare(
      JSON.stringify([
        b.schema ?? '',
        b.table ?? '',
        b.name ?? '',
        b.column ?? '',
        b.side,
        b.reason,
      ]),
    ),
  );
  diagnostics.push(...inconclusive);
  if (input.before.complete && input.after.complete) {
    const findings: Extract<
      MigrationIndexOperatorClassesDiagnostic,
      { code: 'index-key-operator-class-changed' }
    >[] = [];
    for (const [id, prior] of before.entries) {
      if (before.blocked.has(id) || after.blocked.has(id)) continue;
      const next = after.entries.get(id);
      if (!next || prior.method !== next.method) continue;
      const afterByColumn = new Map(next.keys.map((key) => [key.column, key]));
      for (const key of prior.keys) {
        const nextKey = afterByColumn.get(key.column);
        if (nextKey && identityKey(key.operatorClass) !== identityKey(nextKey.operatorClass))
          findings.push({
            code: 'index-key-operator-class-changed',
            schema: prior.schema,
            table: prior.table,
            name: prior.name,
            method: prior.method,
            column: key.column,
            beforeOperatorClass: key.operatorClass,
            afterOperatorClass: nextKey.operatorClass,
            sources,
          });
      }
    }
    findings.sort((a, b) =>
      JSON.stringify([a.schema, a.table, a.name, a.column]).localeCompare(
        JSON.stringify([b.schema, b.table, b.name, b.column]),
      ),
    );
    diagnostics.push(...findings);
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
