/** Offline comparison of caller-normalized sibling integer range partitions. */
import type { MigrationSource } from './migration-column-delta.js';

export interface PartitionOverlapEntry {
  readonly name: string;
  /** Inclusive safe-integer lower bound, or null for an unbounded lower bound. Omitted for default partitions only. */
  readonly lowerInclusive?: number | null;
  /** Exclusive safe-integer upper bound, or null for an unbounded upper bound. Omitted for default partitions only. */
  readonly upperExclusive?: number | null;
  readonly default?: boolean;
}

export interface PartitionOverlapTable {
  readonly schema: string;
  readonly table: string;
  readonly partitionKeys: readonly string[];
  readonly partitions: readonly PartitionOverlapEntry[];
}

export interface MigrationPartitionOverlapsInput {
  readonly before: {
    readonly complete: boolean;
    readonly tables: readonly PartitionOverlapTable[];
  };
  readonly after: { readonly complete: boolean; readonly tables: readonly PartitionOverlapTable[] };
  readonly sources: readonly MigrationSource[];
}

export interface MigrationPartitionOverlapDiagnostic {
  readonly code: 'partition-overlap';
  readonly schema: string;
  readonly table: string;
  readonly partitionKey: string;
  readonly partitions: readonly [string, string];
  readonly intersection: { readonly lowerInclusive: string; readonly upperExclusive: string };
  readonly sources: readonly MigrationSource[];
}

export type MigrationPartitionOverlapInconclusive =
  | { readonly code: 'inconclusive'; readonly reason: 'incomplete-inventory' }
  | { readonly code: 'inconclusive'; readonly reason: 'output-limit-reached' }
  | {
      readonly code: 'inconclusive';
      readonly reason:
        | 'changed-partition-key'
        | 'composite-partition-key'
        | 'default-partition-unsupported'
        | 'unbounded-partition-unsupported'
        | 'pair-limit-reached';
      readonly schema: string;
      readonly table: string;
    };

const LIMIT = 10000;
const MAX_KEYS = 32;
const MAX_DIAGNOSTICS = 1000;
const MAX_PAIR_CHECKS = 100000;
const VERSION = '1.0.0';

type NamedRange = { readonly name: string; readonly lower: bigint; readonly upper: bigint };
type OverlapPair = {
  readonly partitions: readonly [string, string];
  readonly lower: bigint;
  readonly upper: bigint;
};
type NormalizedTable = {
  readonly schema: string;
  readonly table: string;
  readonly partitionKeys: readonly string[];
  readonly ranges: readonly NamedRange[];
  readonly hasDefault: boolean;
  readonly hasUnbounded: boolean;
};

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareBigInt(a: bigint, b: bigint): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validText(value: unknown, max = 256): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= max &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}

function tableKey(value: Pick<PartitionOverlapTable, 'schema' | 'table'>): string {
  return JSON.stringify([value.schema, value.table]);
}

function overlapKey(pair: OverlapPair): string {
  return JSON.stringify([
    pair.partitions[0],
    pair.partitions[1],
    pair.lower.toString(),
    pair.upper.toString(),
  ]);
}

function normalizeTable(table: PartitionOverlapTable): NormalizedTable {
  if (
    !table ||
    typeof table !== 'object' ||
    Array.isArray(table) ||
    !validText(table.schema) ||
    !validText(table.table) ||
    !Array.isArray(table.partitionKeys) ||
    table.partitionKeys.length === 0 ||
    table.partitionKeys.length > MAX_KEYS ||
    !Array.isArray(table.partitions) ||
    table.partitions.length > LIMIT
  )
    throw new Error('invalid table');

  const seenKeys = new Set<string>();
  const partitionKeys: string[] = [];
  for (const key of table.partitionKeys) {
    if (!validText(key) || seenKeys.has(key)) throw new Error('invalid table');
    seenKeys.add(key);
    partitionKeys.push(key);
  }

  const names = new Set<string>();
  const ranges: NamedRange[] = [];
  let hasDefault = false;
  let hasUnbounded = false;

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

    const lowerIsNull = partition.lowerInclusive === null;
    const upperIsNull = partition.upperExclusive === null;
    const lowerValid = lowerIsNull || Number.isSafeInteger(partition.lowerInclusive);
    const upperValid = upperIsNull || Number.isSafeInteger(partition.upperExclusive);
    if (!lowerValid || !upperValid) throw new Error('invalid range');

    if (lowerIsNull || upperIsNull) {
      hasUnbounded = true;
      continue;
    }

    const lower = partition.lowerInclusive as number;
    const upper = partition.upperExclusive as number;
    if (lower >= upper) throw new Error('invalid range');
    ranges.push({ name: partition.name, lower: BigInt(lower), upper: BigInt(upper) });
  }

  return {
    schema: table.schema,
    table: table.table,
    partitionKeys,
    ranges,
    hasDefault,
    hasUnbounded,
  };
}

function normalizeInventory(
  value: MigrationPartitionOverlapsInput['before'],
): Map<string, NormalizedTable> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.tables) ||
    value.tables.length > LIMIT
  )
    throw new Error('invalid inventory');
  const result = new Map<string, NormalizedTable>();
  for (const table of value.tables) {
    const normalized = normalizeTable(table);
    const id = tableKey(normalized);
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
    .sort((a, b) => compareText(a.path, b.path) || a.line - b.line);
  for (let i = 1; i < result.length; i++)
    if (result[i]!.path === result[i - 1]!.path && result[i]!.line === result[i - 1]!.line)
      throw new Error('invalid source');
  return result;
}

function sweepOverlaps(
  ranges: readonly NamedRange[],
  onPair: (pair: OverlapPair) => boolean,
): { readonly truncated: boolean } {
  const sorted = [...ranges].sort(
    (a, b) =>
      compareBigInt(a.lower, b.lower) ||
      compareBigInt(a.upper, b.upper) ||
      compareText(a.name, b.name),
  );
  let active: NamedRange[] = [];
  let pairChecks = 0;

  for (const current of sorted) {
    active = active.filter((item) => item.upper > current.lower);
    for (const other of active) {
      pairChecks++;
      if (pairChecks > MAX_PAIR_CHECKS) return { truncated: true };
      const upper = other.upper < current.upper ? other.upper : current.upper;
      const partitions: readonly [string, string] =
        compareText(other.name, current.name) <= 0
          ? [other.name, current.name]
          : [current.name, other.name];
      if (!onPair({ partitions, lower: current.lower, upper })) {
        return { truncated: false };
      }
    }
    active.push(current);
  }
  return { truncated: false };
}

/** Reports only newly intersecting sibling integer range partition pairs per scoped parent. */
export function compareMigrationPartitionOverlaps(input: MigrationPartitionOverlapsInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationPartitionOverlapDiagnostic[];
  readonly inconclusive: readonly MigrationPartitionOverlapInconclusive[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  const diagnostics: MigrationPartitionOverlapDiagnostic[] = [];
  const inconclusive: MigrationPartitionOverlapInconclusive[] = [];

  if (!input.before.complete || !input.after.complete) {
    inconclusive.push({ code: 'inconclusive', reason: 'incomplete-inventory' });
  } else {
    let outputLimitReached = false;
    for (const [id, next] of [...after].sort(([a], [b]) => compareText(a, b))) {
      if (outputLimitReached) break;
      const previous = before.get(id);

      if (next.partitionKeys.length > 1 || (previous && previous.partitionKeys.length > 1)) {
        inconclusive.push({
          code: 'inconclusive',
          reason: 'composite-partition-key',
          schema: next.schema,
          table: next.table,
        });
        continue;
      }
      const partitionKey = next.partitionKeys[0]!;
      if (previous && previous.partitionKeys[0] !== partitionKey) {
        inconclusive.push({
          code: 'inconclusive',
          reason: 'changed-partition-key',
          schema: next.schema,
          table: next.table,
        });
        continue;
      }
      if (next.hasDefault || previous?.hasDefault) {
        inconclusive.push({
          code: 'inconclusive',
          reason: 'default-partition-unsupported',
          schema: next.schema,
          table: next.table,
        });
        continue;
      }
      if (next.hasUnbounded || previous?.hasUnbounded) {
        inconclusive.push({
          code: 'inconclusive',
          reason: 'unbounded-partition-unsupported',
          schema: next.schema,
          table: next.table,
        });
        continue;
      }

      const previousOverlaps = new Set<string>();
      if (previous) {
        const beforeSweep = sweepOverlaps(previous.ranges, (pair) => {
          previousOverlaps.add(overlapKey(pair));
          return true;
        });
        if (beforeSweep.truncated) {
          inconclusive.push({
            code: 'inconclusive',
            reason: 'pair-limit-reached',
            schema: next.schema,
            table: next.table,
          });
          continue;
        }
      }

      const afterSweep = sweepOverlaps(next.ranges, (pair) => {
        if (previousOverlaps.has(overlapKey(pair))) return true;
        if (diagnostics.length >= MAX_DIAGNOSTICS) {
          outputLimitReached = true;
          return false;
        }
        diagnostics.push({
          code: 'partition-overlap',
          schema: next.schema,
          table: next.table,
          partitionKey,
          partitions: pair.partitions,
          intersection: {
            lowerInclusive: pair.lower.toString(),
            upperExclusive: pair.upper.toString(),
          },
          sources,
        });
        return true;
      });
      if (afterSweep.truncated) {
        inconclusive.push({
          code: 'inconclusive',
          reason: 'pair-limit-reached',
          schema: next.schema,
          table: next.table,
        });
      }
    }
    if (outputLimitReached) {
      inconclusive.push({ code: 'inconclusive', reason: 'output-limit-reached' });
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareText(a.schema, b.schema) ||
      compareText(a.table, b.table) ||
      compareText(a.partitionKey, b.partitionKey) ||
      compareBigInt(BigInt(a.intersection.lowerInclusive), BigInt(b.intersection.lowerInclusive)) ||
      compareBigInt(BigInt(a.intersection.upperExclusive), BigInt(b.intersection.upperExclusive)) ||
      compareText(a.partitions[0], b.partitions[0]) ||
      compareText(a.partitions[1], b.partitions[1]),
  );

  inconclusive.sort(
    (a, b) =>
      compareText(a.reason, b.reason) ||
      compareText('schema' in a ? a.schema : '', 'schema' in b ? b.schema : '') ||
      compareText('table' in a ? a.table : '', 'table' in b ? b.table : ''),
  );

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
    inconclusive,
  };
}
