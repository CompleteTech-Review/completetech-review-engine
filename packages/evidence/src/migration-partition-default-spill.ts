/** Offline comparison of caller-normalized integer range partitions to detect newly spilled default ranges. */
import type { MigrationSource } from './migration-column-delta.js';

export interface PartitionChildIdentity {
  readonly schema: string;
  readonly table: string;
}

export interface MigrationDefaultSpillPartition {
  readonly child: PartitionChildIdentity;
  /** Inclusive integer lower bound. Omitted for an explicit default partition only. */
  readonly lowerInclusive?: number;
  /** Exclusive integer upper bound. Omitted for an explicit default partition only. */
  readonly upperExclusive?: number;
  readonly default?: boolean;
}

export interface PartitionDefaultSpillInventory {
  readonly complete: boolean;
  readonly schema: string;
  readonly table: string;
  readonly partitionKey: string;
  readonly partitions: readonly MigrationDefaultSpillPartition[];
}

export interface MigrationPartitionDefaultSpillInput {
  readonly before: PartitionDefaultSpillInventory;
  readonly after: PartitionDefaultSpillInventory;
  readonly sources: readonly MigrationSource[];
}

export interface PartitionInterval {
  readonly lowerInclusive: string;
  readonly upperExclusive: string;
}

export type MigrationPartitionDefaultSpillDiagnostic =
  | {
      readonly code: 'partition-default-spill';
      readonly schema: string;
      readonly table: string;
      readonly partitionKey: string;
      readonly interval: PartitionInterval;
      readonly previousChild: PartitionChildIdentity;
      readonly defaultChild: PartitionChildIdentity;
      readonly defaultReplaced: boolean;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'partition-gap';
      readonly schema: string;
      readonly table: string;
      readonly partitionKey: string;
      readonly interval: PartitionInterval;
      readonly previousChild: PartitionChildIdentity;
      readonly sources: readonly MigrationSource[];
    };

export type MigrationPartitionDefaultSpillInconclusive =
  | { readonly code: 'inconclusive'; readonly reason: 'incomplete-inventory' }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'changed-parent-table' | 'changed-partition-key';
      readonly schema: string;
      readonly table: string;
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'ambiguous-child-identity';
      readonly side: 'before' | 'after';
      readonly schema: string;
      readonly table: string;
      readonly child: PartitionChildIdentity;
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'multiple-default-partitions';
      readonly side: 'before' | 'after';
      readonly schema: string;
      readonly table: string;
      readonly children: readonly PartitionChildIdentity[];
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'overlapping-partitions';
      readonly side: 'before' | 'after';
      readonly schema: string;
      readonly table: string;
      readonly interval: PartitionInterval;
      readonly children: readonly PartitionChildIdentity[];
    };

const LIMIT = 10000;
const VERSION = '1.0.0';

interface NormalizedRange {
  readonly key: string;
  readonly child: PartitionChildIdentity;
  readonly lower: bigint;
  readonly upper: bigint;
}

interface NormalizedInventory {
  readonly complete: boolean;
  readonly schema: string;
  readonly table: string;
  readonly partitionKey: string;
  readonly ranges: readonly NormalizedRange[];
  readonly duplicateChildren: readonly PartitionChildIdentity[];
  readonly defaultChildren: readonly PartitionChildIdentity[];
}

function validText(value: unknown, max = 256): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value &&
    value.length <= max &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}

function childKey(child: PartitionChildIdentity): string {
  return JSON.stringify([child.schema, child.table]);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareBigInts(a: bigint, b: bigint): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareChildren(a: PartitionChildIdentity, b: PartitionChildIdentity): number {
  return compareStrings(a.schema, b.schema) || compareStrings(a.table, b.table);
}

function validateChild(value: unknown): PartitionChildIdentity {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !validText((value as PartitionChildIdentity).schema) ||
    !validText((value as PartitionChildIdentity).table)
  ) {
    throw new Error('invalid child identity');
  }
  const child = value as PartitionChildIdentity;
  return { schema: child.schema, table: child.table };
}

function normalizeInventory(value: PartitionDefaultSpillInventory): NormalizedInventory {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !validText(value.schema) ||
    !validText(value.table) ||
    !validText(value.partitionKey) ||
    !Array.isArray(value.partitions) ||
    value.partitions.length > LIMIT
  ) {
    throw new Error('invalid inventory');
  }
  const seen = new Set<string>();
  const duplicateSeen = new Set<string>();
  const duplicateChildren: PartitionChildIdentity[] = [];
  const defaultChildren: PartitionChildIdentity[] = [];
  const ranges: NormalizedRange[] = [];

  for (const partition of value.partitions) {
    if (!partition || typeof partition !== 'object' || Array.isArray(partition)) {
      throw new Error('invalid partition');
    }
    const child = validateChild(partition.child);
    const key = childKey(child);
    if (seen.has(key)) {
      if (!duplicateSeen.has(key)) {
        duplicateSeen.add(key);
        duplicateChildren.push(child);
      }
    } else {
      seen.add(key);
    }
    if (partition.default === true) {
      if (partition.lowerInclusive !== undefined || partition.upperExclusive !== undefined) {
        throw new Error('invalid default partition');
      }
      defaultChildren.push(child);
      continue;
    }
    if (partition.default !== undefined && partition.default !== false) {
      throw new Error('invalid partition');
    }
    if (
      !Number.isSafeInteger(partition.lowerInclusive) ||
      !Number.isSafeInteger(partition.upperExclusive) ||
      partition.lowerInclusive! >= partition.upperExclusive!
    ) {
      throw new Error('invalid range');
    }
    ranges.push({
      key,
      child,
      lower: BigInt(partition.lowerInclusive!),
      upper: BigInt(partition.upperExclusive!),
    });
  }

  ranges.sort(
    (a, b) =>
      compareBigInts(a.lower, b.lower) ||
      compareBigInts(a.upper, b.upper) ||
      compareStrings(a.key, b.key),
  );
  duplicateChildren.sort(compareChildren);
  defaultChildren.sort(compareChildren);

  return {
    complete: value.complete,
    schema: value.schema,
    table: value.table,
    partitionKey: value.partitionKey,
    ranges,
    duplicateChildren,
    defaultChildren,
  };
}

function sourceList(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) {
    throw new Error('invalid sources');
  }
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
      ) {
        throw new Error('invalid source');
      }
      return { path: source.path, line: source.line };
    })
    .sort((a, b) => compareStrings(a.path, b.path) || a.line - b.line);
  for (let i = 1; i < result.length; i++) {
    if (result[i]!.path === result[i - 1]!.path && result[i]!.line === result[i - 1]!.line) {
      throw new Error('invalid source');
    }
  }
  return result;
}

function findOverlaps(
  ranges: readonly NormalizedRange[],
  side: 'before' | 'after',
  schema: string,
  table: string,
): MigrationPartitionDefaultSpillInconclusive[] {
  const events: { coord: bigint; delta: 1 | -1; range: NormalizedRange }[] = [];
  for (const range of ranges) {
    events.push({ coord: range.lower, delta: 1, range });
    events.push({ coord: range.upper, delta: -1, range });
  }
  events.sort((a, b) => compareBigInts(a.coord, b.coord) || a.delta - b.delta);

  const active: NormalizedRange[] = [];
  const results: {
    lower: bigint;
    upper: bigint;
    sig: string;
    children: PartitionChildIdentity[];
  }[] = [];

  let idx = 0;
  while (idx < events.length) {
    const coord = events[idx]!.coord;
    while (idx < events.length && events[idx]!.coord === coord) {
      const ev = events[idx]!;
      if (ev.delta === 1) {
        active.push(ev.range);
      } else {
        const pos = active.indexOf(ev.range);
        if (pos !== -1) active.splice(pos, 1);
      }
      idx++;
    }
    if (idx < events.length && active.length > 1) {
      const nextCoord = events[idx]!.coord;
      if (nextCoord > coord) {
        const children = [...active.map((r) => r.child)].sort(compareChildren);
        const sig = JSON.stringify(children.map((c) => [c.schema, c.table]));
        const last = results[results.length - 1];
        if (last && last.upper === coord && last.sig === sig) {
          last.upper = nextCoord;
        } else {
          results.push({ lower: coord, upper: nextCoord, sig, children });
        }
      }
    }
  }

  return results.map((entry) => ({
    code: 'inconclusive' as const,
    reason: 'overlapping-partitions' as const,
    side,
    schema,
    table,
    interval: {
      lowerInclusive: entry.lower.toString(),
      upperExclusive: entry.upper.toString(),
    },
    children: entry.children,
  }));
}

function appendOrMergeDiagnostic(
  diagnostics: MigrationPartitionDefaultSpillDiagnostic[],
  next: MigrationPartitionDefaultSpillDiagnostic,
): void {
  const last = diagnostics[diagnostics.length - 1];
  if (
    last &&
    last.code === next.code &&
    last.interval.upperExclusive === next.interval.lowerInclusive &&
    childKey(last.previousChild) === childKey(next.previousChild)
  ) {
    diagnostics[diagnostics.length - 1] = {
      ...last,
      interval: {
        lowerInclusive: last.interval.lowerInclusive,
        upperExclusive: next.interval.upperExclusive,
      },
    };
    return;
  }
  diagnostics.push(next);
}

/**
 * Compares bounded half-open integer range-partition inventories for one unchanged parent table
 * and partition key to identify intervals newly routed to a default partition when an explicit
 * partition shrinks or disappears. Uses interval subtraction without enumerating keys.
 */
export function compareMigrationPartitionDefaultSpill(input: MigrationPartitionDefaultSpillInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationPartitionDefaultSpillDiagnostic[];
  readonly inconclusive: readonly MigrationPartitionDefaultSpillInconclusive[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid input');
  }
  const sources = sourceList(input.sources);
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  const provenance = { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' } as const;
  const diagnostics: MigrationPartitionDefaultSpillDiagnostic[] = [];
  const inconclusive: MigrationPartitionDefaultSpillInconclusive[] = [];

  if (!before.complete || !after.complete) {
    inconclusive.push({ code: 'inconclusive', reason: 'incomplete-inventory' });
    return { provenance, diagnostics, inconclusive };
  }
  if (before.schema !== after.schema || before.table !== after.table) {
    inconclusive.push({
      code: 'inconclusive',
      reason: 'changed-parent-table',
      schema: before.schema,
      table: before.table,
    });
    return { provenance, diagnostics, inconclusive };
  }
  if (before.partitionKey !== after.partitionKey) {
    inconclusive.push({
      code: 'inconclusive',
      reason: 'changed-partition-key',
      schema: before.schema,
      table: before.table,
    });
    return { provenance, diagnostics, inconclusive };
  }

  for (const child of before.duplicateChildren) {
    inconclusive.push({
      code: 'inconclusive',
      reason: 'ambiguous-child-identity',
      side: 'before',
      schema: before.schema,
      table: before.table,
      child,
    });
  }
  for (const child of after.duplicateChildren) {
    inconclusive.push({
      code: 'inconclusive',
      reason: 'ambiguous-child-identity',
      side: 'after',
      schema: before.schema,
      table: before.table,
      child,
    });
  }
  if (before.duplicateChildren.length > 0 || after.duplicateChildren.length > 0) {
    return { provenance, diagnostics, inconclusive };
  }

  if (before.defaultChildren.length > 1) {
    inconclusive.push({
      code: 'inconclusive',
      reason: 'multiple-default-partitions',
      side: 'before',
      schema: before.schema,
      table: before.table,
      children: before.defaultChildren,
    });
  }
  if (after.defaultChildren.length > 1) {
    inconclusive.push({
      code: 'inconclusive',
      reason: 'multiple-default-partitions',
      side: 'after',
      schema: before.schema,
      table: before.table,
      children: after.defaultChildren,
    });
  }
  if (before.defaultChildren.length > 1 || after.defaultChildren.length > 1) {
    return { provenance, diagnostics, inconclusive };
  }

  const beforeOverlaps = findOverlaps(before.ranges, 'before', before.schema, before.table);
  const afterOverlaps = findOverlaps(after.ranges, 'after', before.schema, before.table);
  if (beforeOverlaps.length > 0 || afterOverlaps.length > 0) {
    inconclusive.push(...beforeOverlaps, ...afterOverlaps);
    return { provenance, diagnostics, inconclusive };
  }

  const beforeDefault = before.defaultChildren[0];
  const afterDefault = after.defaultChildren[0];
  const defaultReplaced =
    beforeDefault !== undefined &&
    afterDefault !== undefined &&
    childKey(beforeDefault) !== childKey(afterDefault);

  const emitUncovered = (previousChild: PartitionChildIdentity, lower: bigint, upper: bigint) => {
    const interval: PartitionInterval = {
      lowerInclusive: lower.toString(),
      upperExclusive: upper.toString(),
    };
    if (afterDefault) {
      appendOrMergeDiagnostic(diagnostics, {
        code: 'partition-default-spill',
        schema: before.schema,
        table: before.table,
        partitionKey: before.partitionKey,
        interval,
        previousChild,
        defaultChild: afterDefault,
        defaultReplaced,
        sources,
      });
    } else {
      appendOrMergeDiagnostic(diagnostics, {
        code: 'partition-gap',
        schema: before.schema,
        table: before.table,
        partitionKey: before.partitionKey,
        interval,
        previousChild,
        sources,
      });
    }
  };

  let aIdx = 0;
  for (const prev of before.ranges) {
    let cursor = prev.lower;
    while (aIdx < after.ranges.length && after.ranges[aIdx]!.upper <= cursor) {
      aIdx++;
    }
    let scan = aIdx;
    while (scan < after.ranges.length && after.ranges[scan]!.lower < prev.upper) {
      const curr = after.ranges[scan]!;
      if (curr.lower > cursor) {
        emitUncovered(prev.child, cursor, curr.lower);
      }
      if (curr.upper > cursor) {
        cursor = curr.upper;
      }
      if (cursor >= prev.upper) break;
      scan++;
    }
    if (cursor < prev.upper) {
      emitUncovered(prev.child, cursor, prev.upper);
    }
  }

  return { provenance, diagnostics, inconclusive };
}
