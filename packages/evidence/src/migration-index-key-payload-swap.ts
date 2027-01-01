import type { ColumnIdentity, MigrationSource } from './migration-column-delta.js';

export interface MigrationIndexDefinition {
  readonly schema: string;
  readonly table: string;
  readonly index: string;
  readonly keys: readonly MigrationIndexKey[];
  readonly include?: readonly ColumnIdentity[];
}

export type MigrationIndexKey =
  { readonly kind: 'column'; readonly column: ColumnIdentity } | { readonly kind: 'expression' };

export interface MigrationIndexKeyPayloadSwapInput {
  readonly before: {
    readonly complete: boolean;
    readonly indexes: readonly MigrationIndexDefinition[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly indexes: readonly MigrationIndexDefinition[];
  };
  readonly renames: readonly { readonly from: ColumnIdentity; readonly to: ColumnIdentity }[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationIndexKeyPayloadSwapDiagnostic {
  readonly code: 'index-key-moved-to-include';
  readonly index: { readonly schema: string; readonly table: string; readonly index: string };
  readonly firstLostKeyPosition: number;
  readonly retainedLeadingKeyPrefix: readonly ColumnIdentity[];
  readonly displacedKeys: readonly ColumnIdentity[];
  readonly sources: readonly MigrationSource[];
}

const LIMIT = 10000;
const VERSION = '1.0.0';

function name(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 256 ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  )
    throw new Error('invalid identity');
  return value;
}

function identity(value: ColumnIdentity): ColumnIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  return { schema: name(value.schema), table: name(value.table), column: name(value.column) };
}

function columnKey(value: ColumnIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}

function indexKey(value: Pick<MigrationIndexDefinition, 'schema' | 'table' | 'index'>): string {
  return JSON.stringify([value.schema, value.table, value.index]);
}

function normalizeInventory(
  value: MigrationIndexKeyPayloadSwapInput['before'],
): Map<string, MigrationIndexDefinition> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.indexes) ||
    value.indexes.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const result = new Map<string, MigrationIndexDefinition>();
  for (const entry of value.indexes) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !Array.isArray(entry.keys) ||
      entry.keys.length > LIMIT
    )
      throw new Error('invalid inventory');
    const schema = name(entry.schema);
    const table = name(entry.table);
    const index = name(entry.index);
    const id = { schema, table, index };
    const k = indexKey(id);
    if (result.has(k)) throw new Error('duplicate index');
    const rawKeys: readonly MigrationIndexKey[] = entry.keys;
    const keys = rawKeys.map((part: MigrationIndexKey): MigrationIndexKey => {
      if (!part || typeof part !== 'object' || Array.isArray(part)) throw new Error('invalid key');
      if (part.kind === 'expression') return { kind: 'expression' };
      if (part.kind !== 'column') throw new Error('invalid key');
      const column = identity(part.column);
      if (column.schema !== schema || column.table !== table) throw new Error('invalid key');
      return { kind: 'column', column };
    });
    const includeInput = entry.include ?? [];
    if (!Array.isArray(includeInput) || includeInput.length > LIMIT)
      throw new Error('invalid include');
    const include = (includeInput as readonly ColumnIdentity[]).map((part: ColumnIdentity) =>
      identity(part),
    );
    const seen = new Set<string>();
    for (const part of keys) {
      if (part.kind !== 'column') continue;
      const ck = columnKey(part.column);
      if (seen.has(ck)) throw new Error('duplicate index column');
      seen.add(ck);
    }
    for (const column of include) {
      if (column.schema !== schema || column.table !== table) throw new Error('invalid include');
      const ck = columnKey(column);
      if (seen.has(ck)) throw new Error('duplicate index column');
      seen.add(ck);
    }
    result.set(k, { ...id, keys, include });
  }
  return result;
}

function normalizeSources(input: readonly MigrationSource[]): MigrationSource[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > 100)
    throw new Error('invalid input');
  const sources = input
    .map((source) => {
      if (
        !source ||
        typeof source.path !== 'string' ||
        source.path.length > 512 ||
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

/**
 * Compares complete, caller-normalized index definitions without SQL execution or I/O.
 * Expressions have no inferred identity, so an index containing one is skipped.
 */
export function analyzeMigrationIndexKeyPayloadSwaps(input: MigrationIndexKeyPayloadSwapInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationIndexKeyPayloadSwapDiagnostic[];
} {
  if (!input || !Array.isArray(input.renames) || input.renames.length > LIMIT)
    throw new Error('invalid input');
  const sources = normalizeSources(input.sources);
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  const renames = new Map<string, ColumnIdentity>();
  const targets = new Set<string>();
  const beforeColumns = new Set<string>();
  const afterColumns = new Set<string>();
  for (const definition of before.values()) {
    for (const part of definition.keys)
      if (part.kind === 'column') beforeColumns.add(columnKey(part.column));
    for (const part of definition.include ?? []) beforeColumns.add(columnKey(part));
  }
  for (const definition of after.values()) {
    for (const part of definition.keys)
      if (part.kind === 'column') afterColumns.add(columnKey(part.column));
    for (const part of definition.include ?? []) afterColumns.add(columnKey(part));
  }
  for (const rename of input.renames) {
    if (!rename) throw new Error('conflicting rename');
    const from = identity(rename.from);
    const to = identity(rename.to);
    const a = columnKey(from);
    const b = columnKey(to);
    if (
      from.schema !== to.schema ||
      from.table !== to.table ||
      a === b ||
      !beforeColumns.has(a) ||
      !afterColumns.has(b) ||
      renames.has(a) ||
      targets.has(b)
    )
      throw new Error('conflicting rename');
    renames.set(a, to);
    targets.add(b);
  }
  for (const k of beforeColumns)
    if (!renames.has(k) && afterColumns.has(k) && targets.has(k))
      throw new Error('conflicting rename');

  const diagnostics: MigrationIndexKeyPayloadSwapDiagnostic[] = [];
  for (const [k, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const next = after.get(k);
    if (
      !next ||
      previous.keys.some((part) => part.kind === 'expression') ||
      next.keys.some((part) => part.kind === 'expression')
    )
      continue;
    const nextKeys = new Set(
      next.keys.map((part) =>
        columnKey((part as Extract<MigrationIndexKey, { kind: 'column' }>).column),
      ),
    );
    const nextInclude = new Set((next.include ?? []).map(columnKey));
    const previousColumns = previous.keys.map(
      (part) => (part as Extract<MigrationIndexKey, { kind: 'column' }>).column,
    );
    const lostAt = previousColumns.findIndex((column, position) => {
      const target = renames.get(columnKey(column)) ?? column;
      const prefixIsRetained = previousColumns
        .slice(0, position)
        .every((prefixColumn, prefixPosition) => {
          const prefixTarget = renames.get(columnKey(prefixColumn)) ?? prefixColumn;
          const nextPart = next.keys[prefixPosition];
          return (
            nextPart?.kind === 'column' && columnKey(nextPart.column) === columnKey(prefixTarget)
          );
        });
      return (
        prefixIsRetained && !nextKeys.has(columnKey(target)) && nextInclude.has(columnKey(target))
      );
    });
    if (lostAt < 0) continue;
    const displacedKeys = previousColumns.slice(lostAt).filter((column) => {
      const target = renames.get(columnKey(column)) ?? column;
      return !nextKeys.has(columnKey(target)) && nextInclude.has(columnKey(target));
    });
    diagnostics.push({
      code: 'index-key-moved-to-include',
      index: { schema: previous.schema, table: previous.table, index: previous.index },
      firstLostKeyPosition: lostAt + 1,
      retainedLeadingKeyPrefix: previousColumns.slice(0, lostAt),
      displacedKeys,
      sources,
    });
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
