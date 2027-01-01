/** Offline comparison of caller-normalized integer partition ownership layouts. */
import type { MigrationSource } from './migration-column-delta.js';

export interface MigrationPartitionParent {
  readonly schema: string;
  readonly table: string;
  readonly partitionKey: string;
}

export interface MigrationOwnershipPartition {
  /** Stable identity across the compared layouts; display names are intentionally excluded. */
  readonly id: string;
  readonly name?: string;
  readonly lowerInclusive: number;
  readonly upperExclusive: number;
}

export interface MigrationOwnershipTable extends MigrationPartitionParent {
  readonly partitions: readonly MigrationOwnershipPartition[];
}

export interface MigrationPartitionBoundaryOwnershipInput {
  readonly before: {
    readonly complete: boolean;
    readonly tables: readonly MigrationOwnershipTable[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly tables: readonly MigrationOwnershipTable[];
  };
  readonly sources: readonly MigrationSource[];
}

export interface MigrationPartitionOwnershipDiagnostic {
  readonly code: 'partition-owner-changed';
  readonly parent: MigrationPartitionParent;
  readonly interval: { readonly lowerInclusive: string; readonly upperExclusive: string };
  readonly previousOwner: string;
  readonly nextOwner: string;
  readonly sources: readonly MigrationSource[];
}

export type MigrationPartitionOwnershipInconclusive =
  | { readonly code: 'inconclusive'; readonly reason: 'incomplete-inventory' }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'changed-partition-key' | 'changed-coverage' | 'overlapping-ranges';
      readonly parent: { readonly schema: string; readonly table: string };
      readonly side?: 'before' | 'after';
      readonly intervals?: readonly {
        readonly lowerInclusive: string;
        readonly upperExclusive: string;
      }[];
    };

const LIMIT = 10000;
const VERSION = '1.0.0';
type Range = { id: string; lower: bigint; upper: bigint };
type NormalizedTable = MigrationOwnershipTable & { ranges: Range[] };

const stringOrder = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const bigintOrder = (a: bigint, b: bigint): number => (a < b ? -1 : a > b ? 1 : 0);
const parentKey = (p: Pick<MigrationPartitionParent, 'schema' | 'table'>): string =>
  JSON.stringify([p.schema, p.table]);

function validText(value: unknown, max = 256): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= max &&
    ![...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  );
}

function normalize(
  value: MigrationPartitionBoundaryOwnershipInput['before'],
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
    const key = parentKey(table);
    if (result.has(key)) throw new Error('duplicate parent');
    const ids = new Set<string>();
    const ranges: Range[] = [];
    for (const partition of table.partitions) {
      if (
        !partition ||
        typeof partition !== 'object' ||
        Array.isArray(partition) ||
        !validText(partition.id) ||
        ids.has(partition.id) ||
        (partition.name !== undefined && !validText(partition.name)) ||
        !Number.isSafeInteger(partition.lowerInclusive) ||
        !Number.isSafeInteger(partition.upperExclusive) ||
        partition.lowerInclusive >= partition.upperExclusive
      )
        throw new Error('invalid partition');
      ids.add(partition.id);
      ranges.push({
        id: partition.id,
        lower: BigInt(partition.lowerInclusive),
        upper: BigInt(partition.upperExclusive),
      });
    }
    ranges.sort(
      (a, b) =>
        bigintOrder(a.lower, b.lower) || bigintOrder(a.upper, b.upper) || stringOrder(a.id, b.id),
    );
    result.set(key, {
      schema: table.schema,
      table: table.table,
      partitionKey: table.partitionKey,
      partitions: table.partitions,
      ranges,
    });
  }
  return result;
}

function sources(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error('invalid sources');
  const normalized = value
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
    .sort((a, b) => stringOrder(a.path, b.path) || a.line - b.line);
  for (let i = 1; i < normalized.length; i++)
    if (
      normalized[i]!.path === normalized[i - 1]!.path &&
      normalized[i]!.line === normalized[i - 1]!.line
    )
      throw new Error('invalid sources');
  return normalized;
}

function overlaps(ranges: readonly Range[]): { lower: bigint; upper: bigint }[] {
  const result: { lower: bigint; upper: bigint }[] = [];
  let furthestUpper: bigint | undefined;
  for (const current of ranges) {
    if (furthestUpper !== undefined && current.lower < furthestUpper) {
      const lower = current.lower;
      const upper = current.upper < furthestUpper ? current.upper : furthestUpper;
      const last = result[result.length - 1];
      if (last && lower <= last.upper) last.upper = last.upper > upper ? last.upper : upper;
      else result.push({ lower, upper });
    }
    if (furthestUpper === undefined || current.upper > furthestUpper) furthestUpper = current.upper;
  }
  return result;
}

function sameCoverage(a: readonly Range[], b: readonly Range[]): boolean {
  const union = (ranges: readonly Range[]) => {
    const result: { lower: bigint; upper: bigint }[] = [];
    for (const r of ranges) {
      const last = result[result.length - 1];
      if (last && r.lower <= last.upper) last.upper = last.upper > r.upper ? last.upper : r.upper;
      else result.push({ lower: r.lower, upper: r.upper });
    }
    return result;
  };
  const left = union(a),
    right = union(b);
  return (
    left.length === right.length &&
    left.every((r, i) => r.lower === right[i]!.lower && r.upper === right[i]!.upper)
  );
}

function append(
  result: MigrationPartitionOwnershipDiagnostic[],
  next: MigrationPartitionOwnershipDiagnostic,
): void {
  const last = result[result.length - 1];
  if (
    last &&
    last.interval.upperExclusive === next.interval.lowerInclusive &&
    last.previousOwner === next.previousOwner &&
    last.nextOwner === next.nextOwner
  ) {
    result[result.length - 1] = {
      ...last,
      interval: {
        lowerInclusive: last.interval.lowerInclusive,
        upperExclusive: next.interval.upperExclusive,
      },
    };
  } else result.push(next);
}

/** Reports maximal spans whose stable partition owner changes under identical coverage. */
export function compareMigrationPartitionBoundaryOwnership(
  input: MigrationPartitionBoundaryOwnershipInput,
): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationPartitionOwnershipDiagnostic[];
  readonly inconclusive: readonly MigrationPartitionOwnershipInconclusive[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const sourceRefs = sources(input.sources);
  const before = normalize(input.before),
    after = normalize(input.after);
  const diagnostics: MigrationPartitionOwnershipDiagnostic[] = [];
  const inconclusive: MigrationPartitionOwnershipInconclusive[] = [];
  const provenance = { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' } as const;
  if (!input.before.complete || !input.after.complete)
    return {
      provenance,
      diagnostics,
      inconclusive: [{ code: 'inconclusive', reason: 'incomplete-inventory' }],
    };
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort(stringOrder);
  for (const key of keys) {
    const oldTable = before.get(key),
      newTable = after.get(key);
    const parent = oldTable ?? newTable!;
    if (!oldTable || !newTable || oldTable.partitionKey !== newTable.partitionKey) {
      inconclusive.push({
        code: 'inconclusive',
        reason: oldTable && newTable ? 'changed-partition-key' : 'changed-coverage',
        parent: { schema: parent.schema, table: parent.table },
      });
      continue;
    }
    const oldOverlaps = overlaps(oldTable.ranges),
      newOverlaps = overlaps(newTable.ranges);
    if (oldOverlaps.length || newOverlaps.length) {
      const side = oldOverlaps.length ? 'before' : 'after';
      const found = oldOverlaps.length ? oldOverlaps : newOverlaps;
      inconclusive.push({
        code: 'inconclusive',
        reason: 'overlapping-ranges',
        parent: { schema: parent.schema, table: parent.table },
        side,
        intervals: found.map((r) => ({
          lowerInclusive: r.lower.toString(),
          upperExclusive: r.upper.toString(),
        })),
      });
      continue;
    }
    if (!sameCoverage(oldTable.ranges, newTable.ranges)) {
      inconclusive.push({
        code: 'inconclusive',
        reason: 'changed-coverage',
        parent: { schema: parent.schema, table: parent.table },
      });
      continue;
    }
    const points = [
      ...new Set([
        ...oldTable.ranges.flatMap((r) => [r.lower, r.upper]),
        ...newTable.ranges.flatMap((r) => [r.lower, r.upper]),
      ]),
    ].sort(bigintOrder);
    let oi = 0,
      ni = 0;
    for (let i = 0; i + 1 < points.length; i++) {
      const lo = points[i]!,
        hi = points[i + 1]!;
      while (oi < oldTable.ranges.length && oldTable.ranges[oi]!.upper <= lo) oi++;
      while (ni < newTable.ranges.length && newTable.ranges[ni]!.upper <= lo) ni++;
      const oldOwner = oldTable.ranges[oi],
        newOwner = newTable.ranges[ni];
      if (!oldOwner || !newOwner || oldOwner.id === newOwner.id) continue;
      append(diagnostics, {
        code: 'partition-owner-changed',
        parent: { schema: parent.schema, table: parent.table, partitionKey: parent.partitionKey },
        interval: { lowerInclusive: lo.toString(), upperExclusive: hi.toString() },
        previousOwner: oldOwner.id,
        nextOwner: newOwner.id,
        sources: sourceRefs,
      });
    }
  }
  return { provenance, diagnostics, inconclusive };
}
