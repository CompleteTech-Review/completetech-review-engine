/** Offline comparison of caller-normalized explicit time zone semantics on time and timestamp columns. */
import type { MigrationSource } from './migration-column-delta.js';
import {
  MAX_FRACTIONAL_SECOND_PRECISION,
  type TemporalFamily,
  type TimePrecisionIdentity,
  type TimeZoneSemantics,
} from './migration-time-precision.js';

export interface ColumnTimeZoneEntry extends TimePrecisionIdentity {
  /** Normalized temporal family (`time` or `timestamp`), or `null` when the source type is unknown. */
  readonly family: TemporalFamily | null;
  /** Explicit time zone semantics, or `null` when the source type or zone semantics are unknown. */
  readonly timeZone: TimeZoneSemantics | null;
  /** Optional effective fractional-second precision (0..9), or `null` when unspecified or unknown. */
  readonly precision?: number | null;
}

export interface MigrationColumnTimeZoneInput {
  readonly before: {
    readonly complete: boolean;
    readonly columns: readonly ColumnTimeZoneEntry[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly columns: readonly ColumnTimeZoneEntry[];
  };
  readonly sources: readonly MigrationSource[];
}

export type TimeZoneChangeDirection = 'added-time-zone' | 'removed-time-zone';

export type MigrationColumnTimeZoneDiagnostic =
  | {
      readonly code: 'time-zone-semantics-changed';
      readonly column: TimePrecisionIdentity;
      readonly family: TemporalFamily;
      readonly direction: TimeZoneChangeDirection;
      readonly before: {
        readonly timeZone: TimeZoneSemantics;
        readonly precision: number | null;
      };
      readonly after: {
        readonly timeZone: TimeZoneSemantics;
        readonly precision: number | null;
      };
      /** `true` when both precisions are known and differ, `false` when both are known and equal, `null` when either is unknown. */
      readonly precisionChanged: boolean | null;
      readonly observation: 'potential-zone-semantics-change';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'time-zone-column-missing';
      readonly column: TimePrecisionIdentity;
      readonly side: 'before' | 'after';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'time-zone-family-incompatible';
      readonly column: TimePrecisionIdentity;
      readonly before: {
        readonly family: TemporalFamily;
        readonly timeZone: TimeZoneSemantics;
      };
      readonly after: {
        readonly family: TemporalFamily;
        readonly timeZone: TimeZoneSemantics;
      };
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'time-zone-type-unknown';
      readonly column: TimePrecisionIdentity;
      readonly side: 'before' | 'after' | 'both';
      readonly before: {
        readonly family: TemporalFamily | null;
        readonly timeZone: TimeZoneSemantics | null;
      };
      readonly after: {
        readonly family: TemporalFamily | null;
        readonly timeZone: TimeZoneSemantics | null;
      };
      readonly sources: readonly MigrationSource[];
    };

interface NormalizedColumnEntry {
  readonly column: TimePrecisionIdentity;
  readonly family: TemporalFamily | null;
  readonly timeZone: TimeZoneSemantics | null;
  readonly precision: number | null;
}

const LIMIT = 10000;
const VERSION = '1.0.0';
const FAMILIES: ReadonlySet<string> = new Set<TemporalFamily>(['time', 'timestamp']);
const TIME_ZONES: ReadonlySet<string> = new Set<TimeZoneSemantics>([
  'with-time-zone',
  'without-time-zone',
]);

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

function identity(value: TimePrecisionIdentity): TimePrecisionIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  const { schema, table, column } = value;
  if (![schema, table, column].every((part) => text(part))) throw new Error('invalid identity');
  return { schema, table, column };
}

function key(value: TimePrecisionIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}

function compareIdentity(a: TimePrecisionIdentity, b: TimePrecisionIdentity): number {
  if (a.schema !== b.schema) return a.schema < b.schema ? -1 : 1;
  if (a.table !== b.table) return a.table < b.table ? -1 : 1;
  if (a.column !== b.column) return a.column < b.column ? -1 : 1;
  return 0;
}

function optionalFamily(value: unknown): TemporalFamily | null {
  if (value === null) return null;
  if (typeof value === 'string' && FAMILIES.has(value)) return value as TemporalFamily;
  throw new Error('invalid temporal family');
}

function optionalTimeZone(value: unknown): TimeZoneSemantics | null {
  if (value === null) return null;
  if (typeof value === 'string' && TIME_ZONES.has(value)) return value as TimeZoneSemantics;
  throw new Error('invalid time zone semantics');
}

function optionalPrecision(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_FRACTIONAL_SECOND_PRECISION
  ) {
    return value;
  }
  throw new Error('invalid precision');
}

function inventory(
  value: MigrationColumnTimeZoneInput['before'],
): Map<string, NormalizedColumnEntry> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.columns) ||
    value.columns.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const result = new Map<string, NormalizedColumnEntry>();
  for (const entry of value.columns) {
    const column = identity(entry);
    const family = optionalFamily(entry.family);
    const timeZone = optionalTimeZone(entry.timeZone);
    const precision = optionalPrecision(entry.precision);
    const idKey = key(column);
    if (result.has(idKey)) throw new Error('invalid inventory');
    result.set(idKey, { column, family, timeZone, precision });
  }
  return result;
}

function sourceList(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error('invalid sources');
  const sources = Array.from(value, (source) => {
    if (
      !source ||
      typeof source !== 'object' ||
      Array.isArray(source) ||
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

/**
 * Compares explicit time zone semantics on retained time and timestamp columns
 * within the same temporal family. Reports transitions in either direction as
 * advisory static observations, distinguishing precision-only edits, missing
 * columns, incompatible families and unknown source types without assuming a
 * server timezone or predicting converted values.
 */
export function compareMigrationColumnTimeZone(input: MigrationColumnTimeZoneInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationColumnTimeZoneDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);

  const allEntries = new Map<string, TimePrecisionIdentity>();
  for (const [id, entry] of before) allEntries.set(id, entry.column);
  for (const [id, entry] of after) {
    if (!allEntries.has(id)) allEntries.set(id, entry.column);
  }

  const sortedIds = [...allEntries.entries()].sort(([, a], [, b]) => compareIdentity(a, b));
  const diagnostics: MigrationColumnTimeZoneDiagnostic[] = [];

  for (const [id, colId] of sortedIds) {
    const column = { ...colId };
    const previous = before.get(id);
    const next = after.get(id);

    if (!previous || !next) {
      diagnostics.push({
        code: 'time-zone-column-missing',
        column,
        side: previous ? 'after' : 'before',
        sources,
      });
      continue;
    }

    const beforeUnknown = previous.family === null || previous.timeZone === null;
    const afterUnknown = next.family === null || next.timeZone === null;
    if (beforeUnknown || afterUnknown) {
      diagnostics.push({
        code: 'time-zone-type-unknown',
        column,
        side: beforeUnknown && afterUnknown ? 'both' : beforeUnknown ? 'before' : 'after',
        before: { family: previous.family, timeZone: previous.timeZone },
        after: { family: next.family, timeZone: next.timeZone },
        sources,
      });
      continue;
    }

    if (previous.family !== next.family) {
      diagnostics.push({
        code: 'time-zone-family-incompatible',
        column,
        before: { family: previous.family!, timeZone: previous.timeZone! },
        after: { family: next.family!, timeZone: next.timeZone! },
        sources,
      });
      continue;
    }

    if (previous.timeZone !== next.timeZone) {
      const precisionChanged =
        previous.precision === null || next.precision === null
          ? null
          : previous.precision !== next.precision;
      diagnostics.push({
        code: 'time-zone-semantics-changed',
        column,
        family: previous.family!,
        direction: next.timeZone === 'with-time-zone' ? 'added-time-zone' : 'removed-time-zone',
        before: { timeZone: previous.timeZone!, precision: previous.precision },
        after: { timeZone: next.timeZone!, precision: next.precision },
        precisionChanged,
        observation: 'potential-zone-semantics-change',
        sources,
      });
    }
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
