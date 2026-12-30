import type { MigrationSource } from './migration-column-delta.js';

export interface TableColumn {
  readonly name: string;
  readonly ordinal: number;
  readonly hidden?: boolean;
}
export interface TableProjection {
  readonly schema: string;
  readonly table: string;
  readonly complete: boolean;
  readonly columns: readonly TableColumn[];
}
export interface TableProjectionInventory {
  readonly complete: boolean;
  readonly tables: readonly TableProjection[];
}
export interface PositionalConsumer {
  readonly schema: string;
  readonly table: string;
  readonly kind: 'read' | 'write' | 'named';
  readonly width: number;
  readonly sources: readonly MigrationSource[];
}
export interface ConsumerInventory {
  readonly complete: boolean;
  readonly items: readonly PositionalConsumer[];
}
export interface MigrationColumnOrderContractInput {
  readonly before: TableProjectionInventory;
  readonly after: TableProjectionInventory;
  readonly consumers: ConsumerInventory;
  readonly sources: readonly MigrationSource[];
}
export type MigrationColumnOrderContractDiagnostic =
  | {
      readonly code: 'positional-column-moved';
      readonly schema: string;
      readonly table: string;
      readonly kind: 'read' | 'write';
      readonly column: string;
      readonly previousOrdinal: number;
      readonly currentOrdinal: number;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'incomplete-input';
      readonly side: 'before' | 'after' | 'consumers';
      readonly sources: readonly MigrationSource[];
    };

const VERSION = '1.0.0';
const MAX_TABLES = 1000;
const MAX_COLUMNS = 1000;
const MAX_CONSUMERS = 5000;
const MAX_SOURCES = 100;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function text(value: unknown, message: string): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 256 ||
    [...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    throw new Error(message);
  return value;
}
function key(schema: string, table: string): string {
  return JSON.stringify([schema, table]);
}
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function sources(value: unknown): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_SOURCES)
    throw new Error('invalid sources');
  const result = Array.from(value, (item: unknown) => {
    if (
      !record(item) ||
      typeof item.path !== 'string' ||
      item.path.length > 512 ||
      !/^[A-Za-z0-9_./-]+$/.test(item.path) ||
      item.path.split('/').some((part) => !part || part === '.' || part === '..') ||
      !Number.isSafeInteger(item.line) ||
      (item.line as number) < 1
    )
      throw new Error('invalid source');
    return { path: item.path, line: item.line as number };
  }).sort((a, b) => cmp(a.path, b.path) || a.line - b.line);
  for (let i = 1; i < result.length; i++)
    if (result[i]!.path === result[i - 1]!.path && result[i]!.line === result[i - 1]!.line)
      throw new Error('duplicate source');
  return result;
}
function mergeSources(
  ...groups: readonly (readonly MigrationSource[])[]
): readonly MigrationSource[] {
  const unique = new Map<string, MigrationSource>();
  for (const group of groups)
    for (const source of group) unique.set(JSON.stringify([source.path, source.line]), source);
  return [...unique.values()].sort((a, b) => cmp(a.path, b.path) || a.line - b.line);
}
function inventory(value: unknown): Map<string, TableProjection> {
  if (
    !record(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.tables) ||
    value.tables.length > MAX_TABLES
  )
    throw new Error('invalid inventory');
  const result = new Map<string, TableProjection>();
  for (const raw of value.tables) {
    if (
      !record(raw) ||
      typeof raw.complete !== 'boolean' ||
      !Array.isArray(raw.columns) ||
      raw.columns.length > MAX_COLUMNS
    )
      throw new Error('invalid table projection');
    const schema = text(raw.schema, 'invalid table projection');
    const table = text(raw.table, 'invalid table projection');
    const names = new Set<string>();
    const ordinals = new Set<number>();
    const columns = raw.columns
      .map((entry: unknown) => {
        if (!record(entry)) throw new Error('invalid column');
        const name = text(entry.name, 'invalid column');
        const ordinal = entry.ordinal;
        if (!Number.isSafeInteger(ordinal) || (ordinal as number) < 1)
          throw new Error('invalid ordinal');
        if (entry.hidden !== undefined && typeof entry.hidden !== 'boolean')
          throw new Error('invalid column');
        if (names.has(name)) throw new Error('duplicate column');
        if (ordinals.has(ordinal as number)) throw new Error('duplicate ordinal');
        names.add(name);
        ordinals.add(ordinal as number);
        return { name, ordinal: ordinal as number, hidden: entry.hidden === true };
      })
      .sort((a, b) => a.ordinal - b.ordinal);
    const id = key(schema, table);
    if (result.has(id)) throw new Error('duplicate table');
    result.set(id, { schema, table, complete: raw.complete, columns });
  }
  Object.defineProperty(result, 'inventoryComplete', { value: value.complete });
  return result;
}

/** Compare complete caller-normalized visible table orders against identified ordinal consumers. */
export function compareMigrationColumnOrderContract(input: MigrationColumnOrderContractInput): {
  readonly status: 'complete' | 'incomplete';
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationColumnOrderContractDiagnostic[];
} {
  if (
    !record(input) ||
    !record(input.consumers) ||
    !Array.isArray(input.consumers.items) ||
    input.consumers.items.length > MAX_CONSUMERS
  )
    throw new Error('invalid input');
  const refs = sources(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  const consumersComplete =
    typeof input.consumers.complete === 'boolean' && input.consumers.complete;
  const diagnostics: MigrationColumnOrderContractDiagnostic[] = [];
  const incomplete = new Set<'before' | 'after' | 'consumers'>();
  if (!(before as Map<string, TableProjection> & { inventoryComplete?: boolean }).inventoryComplete)
    incomplete.add('before');
  if (!(after as Map<string, TableProjection> & { inventoryComplete?: boolean }).inventoryComplete)
    incomplete.add('after');
  if (!consumersComplete) incomplete.add('consumers');
  if ([...before.values()].some((table) => !table.complete)) incomplete.add('before');
  if ([...after.values()].some((table) => !table.complete)) incomplete.add('after');
  const normalizedConsumers = input.consumers.items
    .map((item: unknown) => {
      if (!record(item)) throw new Error('invalid consumer');
      const schema = text(item.schema, 'invalid consumer');
      const table = text(item.table, 'invalid consumer');
      if (
        !['read', 'write', 'named'].includes(String(item.kind)) ||
        !Number.isSafeInteger(item.width) ||
        (item.width as number) < 1 ||
        (item.width as number) > MAX_COLUMNS
      )
        throw new Error('invalid consumer');
      const refsForConsumer = sources(item.sources);
      return {
        schema,
        table,
        kind: item.kind as PositionalConsumer['kind'],
        width: item.width as number,
        sources: refsForConsumer,
      };
    })
    .sort(
      (a, b) =>
        cmp(a.schema, b.schema) ||
        cmp(a.table, b.table) ||
        cmp(a.kind, b.kind) ||
        a.width - b.width,
    );
  const seenConsumers = new Set<string>();
  for (const consumer of normalizedConsumers) {
    if (consumer.kind === 'named') continue;
    const previous = before.get(key(consumer.schema, consumer.table));
    const next = after.get(key(consumer.schema, consumer.table));
    if (!previous || !previous.complete) incomplete.add('before');
    if (!next || !next.complete) incomplete.add('after');
  }
  for (const consumer of normalizedConsumers) {
    const consumerKey = JSON.stringify([
      consumer.schema,
      consumer.table,
      consumer.kind,
      consumer.width,
    ]);
    if (seenConsumers.has(consumerKey)) throw new Error('duplicate consumer');
    seenConsumers.add(consumerKey);
    if (consumer.kind === 'named') continue;
    if (incomplete.size > 0) continue;
    const id = key(consumer.schema, consumer.table);
    const previous = before.get(id);
    const next = after.get(id);
    if (!previous || !next || !previous.complete || !next.complete) {
      incomplete.add(!previous || !previous.complete ? 'before' : 'after');
      continue;
    }
    const previousVisible = previous.columns.filter((column) => !column.hidden);
    const nextVisible = next.columns.filter((column) => !column.hidden);
    const nextByName = new Map(nextVisible.map((column) => [column.name, column]));
    for (const column of previousVisible) {
      if (column.ordinal > consumer.width) continue;
      const current = nextByName.get(column.name);
      if (current && current.ordinal !== column.ordinal)
        diagnostics.push({
          code: 'positional-column-moved',
          schema: consumer.schema,
          table: consumer.table,
          kind: consumer.kind,
          column: column.name,
          previousOrdinal: column.ordinal,
          currentOrdinal: current.ordinal,
          sources: mergeSources(refs, consumer.sources),
        });
    }
  }
  for (const side of [...incomplete].sort())
    diagnostics.push({ code: 'incomplete-input', side, sources: refs });
  diagnostics.sort((a, b) => {
    if (a.code !== b.code) return a.code === 'incomplete-input' ? -1 : 1;
    if (a.code === 'incomplete-input' && b.code === 'incomplete-input') return cmp(a.side, b.side);
    if (a.code === 'positional-column-moved' && b.code === 'positional-column-moved')
      return (
        cmp(a.schema, b.schema) ||
        cmp(a.table, b.table) ||
        cmp(a.kind, b.kind) ||
        a.previousOrdinal - b.previousOrdinal ||
        cmp(a.column, b.column)
      );
    return 0;
  });
  return {
    status: incomplete.size ? 'incomplete' : 'complete',
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
