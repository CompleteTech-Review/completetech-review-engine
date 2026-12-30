/** Offline comparison of caller-normalized integer range partition inventories. */
import type { MigrationSource } from './migration-column-delta.js';

export interface MigrationPartition {
  readonly name: string;
  /** Inclusive integer lower bound. Omitted for an explicit default partition only. */
  readonly lowerInclusive?: number;
  /** Exclusive integer upper bound. Omitted for an explicit default partition only. */
  readonly upperExclusive?: number;
  readonly default?: boolean;
}

export interface PartitionTable {
  readonly schema: string;
  readonly table: string;
  readonly partitionKey: string;
  readonly partitions: readonly MigrationPartition[];
}

export interface MigrationPartitionGapsInput {
  readonly before: { readonly complete: boolean; readonly tables: readonly PartitionTable[] };
  readonly after: { readonly complete: boolean; readonly tables: readonly PartitionTable[] };
  readonly sources: readonly MigrationSource[];
}

export interface MigrationPartitionGapDiagnostic {
  readonly code: 'partition-gap';
  readonly schema: string;
  readonly table: string;
  readonly partitionKey: string;
  readonly lostRange: { readonly lowerInclusive: string; readonly upperExclusive: string };
  readonly sources: readonly MigrationSource[];
}

export type MigrationPartitionGapInconclusive =
  | { readonly code: 'inconclusive'; readonly reason: 'incomplete-inventory' }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'changed-partition-key' | 'default-coverage-unknown';
      readonly schema: string;
      readonly table: string;
    };

const LIMIT = 10000;
const VERSION = '1.0.0';
const SAFE_MIN = BigInt(Number.MIN_SAFE_INTEGER);
const SAFE_MAX = BigInt(Number.MAX_SAFE_INTEGER);
type Range = { lower: bigint; upper: bigint };

function validText(value: unknown, max = 256): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= max &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}

function tableKey(value: Pick<PartitionTable, 'schema' | 'table'>): string {
  return JSON.stringify([value.schema, value.table]);
}

function ranges(table: PartitionTable): {
  id: PartitionTable;
  ranges: Range[];
  hasDefault: boolean;
} {
  if (
    !table ||
    typeof table !== 'object' ||
    Array.isArray(table) ||
    !validText(table.schema) ||
    !validText(table.table) ||
    !validText(table.partitionKey) ||
    !Array.isArray(table.partitions) ||
    table.partitions.length > LIMIT
  )
    throw new Error('invalid table');
  const names = new Set<string>();
  const result: Range[] = [];
  let hasDefault = false;
  for (const partition of table.partitions) {
    if (
      !partition ||
      typeof partition !== 'object' ||
      Array.isArray(partition) ||
      !validText(partition.name) ||
      names.has(partition.name)
    )
      throw new Error('invalid partition');
    names.add(partition.name);
    if (partition.default === true) {
      if (
        hasDefault ||
        partition.lowerInclusive !== undefined ||
        partition.upperExclusive !== undefined
      )
        throw new Error('invalid default partition');
      hasDefault = true;
      continue;
    }
    if (partition.default !== undefined && partition.default !== false)
      throw new Error('invalid partition');
    if (
      !Number.isSafeInteger(partition.lowerInclusive) ||
      !Number.isSafeInteger(partition.upperExclusive) ||
      partition.lowerInclusive! >= partition.upperExclusive!
    )
      throw new Error('invalid range');
    result.push({
      lower: BigInt(partition.lowerInclusive!),
      upper: BigInt(partition.upperExclusive!),
    });
  }
  result.sort((a, b) => (a.lower < b.lower ? -1 : a.lower > b.lower ? 1 : 0));
  for (let index = 1; index < result.length; index++) {
    if (result[index]!.lower < result[index - 1]!.upper) throw new Error('overlapping ranges');
  }
  return {
    id: {
      schema: table.schema,
      table: table.table,
      partitionKey: table.partitionKey,
      partitions: [],
    },
    ranges: result,
    hasDefault,
  };
}

function inventory(
  value: MigrationPartitionGapsInput['before'],
): Map<string, ReturnType<typeof ranges>> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.tables) ||
    value.tables.length > LIMIT
  )
    throw new Error('invalid inventory');
  const result = new Map<string, ReturnType<typeof ranges>>();
  for (const table of value.tables) {
    const normalized = ranges(table);
    const id = tableKey(normalized.id);
    if (result.has(id)) throw new Error('duplicate table');
    result.set(id, normalized);
  }
  return result;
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
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < result.length; i++)
    if (result[i]!.path === result[i - 1]!.path && result[i]!.line === result[i - 1]!.line)
      throw new Error('invalid source');
  return result;
}

function lostRanges(previous: readonly Range[], next: readonly Range[]): Range[] {
  const lost: Range[] = [];
  for (const old of previous) {
    let cursor = old.lower;
    for (const current of next) {
      if (current.upper <= cursor) continue;
      if (current.lower >= old.upper) break;
      if (current.lower > cursor)
        lost.push({ lower: cursor, upper: current.lower < old.upper ? current.lower : old.upper });
      if (current.upper > cursor) cursor = current.upper;
      if (cursor >= old.upper) break;
    }
    if (cursor < old.upper) lost.push({ lower: cursor, upper: old.upper });
  }
  return lost;
}

/** Reports only previously covered integer values with no explicit destination. */
export function compareMigrationPartitionGaps(input: MigrationPartitionGapsInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationPartitionGapDiagnostic[];
  readonly inconclusive: readonly MigrationPartitionGapInconclusive[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  const diagnostics: MigrationPartitionGapDiagnostic[] = [];
  const inconclusive: MigrationPartitionGapInconclusive[] = [];
  if (!input.before.complete || !input.after.complete) {
    inconclusive.push({ code: 'inconclusive', reason: 'incomplete-inventory' });
  } else {
    for (const [id, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const next = after.get(id);
      if (!next) continue;
      if (previous.id.partitionKey !== next.id.partitionKey) {
        inconclusive.push({
          code: 'inconclusive',
          reason: 'changed-partition-key',
          schema: previous.id.schema,
          table: previous.id.table,
        });
        continue;
      }
      if (next.hasDefault) continue;
      if (previous.hasDefault) {
        inconclusive.push({
          code: 'inconclusive',
          reason: 'default-coverage-unknown',
          schema: previous.id.schema,
          table: previous.id.table,
        });
        continue;
      }
      for (const gap of lostRanges(previous.ranges, next.ranges)) {
        if (gap.lower < SAFE_MIN || gap.upper > SAFE_MAX) continue;
        diagnostics.push({
          code: 'partition-gap',
          schema: previous.id.schema,
          table: previous.id.table,
          partitionKey: previous.id.partitionKey,
          lostRange: { lowerInclusive: gap.lower.toString(), upperExclusive: gap.upper.toString() },
          sources,
        });
      }
    }
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
    inconclusive,
  };
}
