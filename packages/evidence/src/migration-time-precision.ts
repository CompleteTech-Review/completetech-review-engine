/** Offline comparison of caller-normalized time and timestamp fractional-second precision. */
import type { MigrationSource } from './migration-column-delta.js';

export type TemporalFamily = 'time' | 'timestamp';

export type TimeZoneSemantics = 'with-time-zone' | 'without-time-zone';

export interface TimePrecisionIdentity {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
}

export interface TemporalPrecisionColumn extends TimePrecisionIdentity {
  /** Normalized temporal family: `time` or `timestamp`. */
  readonly family: TemporalFamily;
  /** Explicit time zone semantics for the column type. */
  readonly timeZone: TimeZoneSemantics;
  /** Caller-normalized effective fractional-second precision (0..9), or null when unknown. */
  readonly precision: number | null;
}

export interface MigrationTimePrecisionInput {
  readonly before: {
    readonly complete: boolean;
    readonly columns: readonly TemporalPrecisionColumn[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly columns: readonly TemporalPrecisionColumn[];
  };
  readonly sources: readonly MigrationSource[];
}

export type MigrationTimePrecisionDiagnostic =
  | {
      readonly code: 'reduced-time-precision';
      readonly column: TimePrecisionIdentity;
      readonly family: TemporalFamily;
      readonly timeZone: TimeZoneSemantics;
      readonly before: { readonly precision: number };
      readonly after: { readonly precision: number };
      readonly observation: 'potential-precision-loss';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'time-precision-unknown';
      readonly column: TimePrecisionIdentity;
      readonly family: TemporalFamily;
      readonly timeZone: TimeZoneSemantics;
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'time-precision-incomparable';
      readonly column: TimePrecisionIdentity;
      readonly before: { readonly family: TemporalFamily; readonly timeZone: TimeZoneSemantics };
      readonly after: { readonly family: TemporalFamily; readonly timeZone: TimeZoneSemantics };
      readonly sources: readonly MigrationSource[];
    };

export const MAX_FRACTIONAL_SECOND_PRECISION = 9;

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

function isFamily(value: unknown): value is TemporalFamily {
  return typeof value === 'string' && FAMILIES.has(value);
}

function isTimeZone(value: unknown): value is TimeZoneSemantics {
  return typeof value === 'string' && TIME_ZONES.has(value);
}

function isValidPrecision(value: unknown): value is number | null {
  return (
    value === null ||
    (typeof value === 'number' &&
      Number.isSafeInteger(value) &&
      value >= 0 &&
      value <= MAX_FRACTIONAL_SECOND_PRECISION)
  );
}

function inventory(
  value: MigrationTimePrecisionInput['before'],
): Map<string, TemporalPrecisionColumn> {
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
  const result = new Map<string, TemporalPrecisionColumn>();
  for (const entry of value.columns) {
    const id = identity(entry);
    if (!isFamily(entry.family)) throw new Error('invalid temporal family');
    if (!isTimeZone(entry.timeZone)) throw new Error('invalid time zone semantics');
    if (!isValidPrecision(entry.precision)) throw new Error('invalid precision');
    const idKey = key(id);
    if (result.has(idKey)) throw new Error('invalid inventory');
    result.set(idKey, {
      ...id,
      family: entry.family,
      timeZone: entry.timeZone,
      precision: entry.precision,
    });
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
 * Compares fractional-second precision on retained time and timestamp columns
 * with matching temporal family and time zone semantics. Reports reduced
 * precision as a static observation without inferring dialect defaults or
 * predicting rounding behavior or data loss on actual rows.
 */
export function compareMigrationTimePrecision(input: MigrationTimePrecisionInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationTimePrecisionDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  const diagnostics: MigrationTimePrecisionDiagnostic[] = [];
  for (const [id, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const next = after.get(id);
    if (!next) continue;
    const column = identity(previous);
    if (previous.family !== next.family || previous.timeZone !== next.timeZone) {
      diagnostics.push({
        code: 'time-precision-incomparable',
        column,
        before: { family: previous.family, timeZone: previous.timeZone },
        after: { family: next.family, timeZone: next.timeZone },
        sources,
      });
    } else if (previous.precision === null || next.precision === null) {
      diagnostics.push({
        code: 'time-precision-unknown',
        column,
        family: previous.family,
        timeZone: previous.timeZone,
        side:
          previous.precision === null && next.precision === null
            ? 'both'
            : previous.precision === null
              ? 'before'
              : 'after',
        sources,
      });
    } else if (next.precision < previous.precision) {
      diagnostics.push({
        code: 'reduced-time-precision',
        column,
        family: previous.family,
        timeZone: previous.timeZone,
        before: { precision: previous.precision },
        after: { precision: next.precision },
        observation: 'potential-precision-loss',
        sources,
      });
    }
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
