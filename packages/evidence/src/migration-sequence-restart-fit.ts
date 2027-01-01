/** Offline matching of explicit sequence restarts against caller-supplied occupancy ranges. */
import type { MigrationSource } from './migration-column-delta.js';

export interface RestartSequenceIdentity {
  readonly schema: string;
  readonly name: string;
}

export interface RestartColumnIdentity {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
}

export interface MigrationSequenceRestartFitInput {
  readonly migrationId: string;
  readonly columns: readonly (RestartColumnIdentity & {
    readonly integer: boolean;
    readonly unique: boolean;
    readonly survives: boolean;
  })[];
  readonly bindings: readonly {
    readonly column: RestartColumnIdentity;
    readonly sequence: RestartSequenceIdentity;
  }[];
  readonly restarts: readonly {
    readonly sequence: RestartSequenceIdentity;
    readonly value: string;
    readonly source: MigrationSource;
  }[];
  readonly occupancy: {
    readonly migrationId: string;
    readonly complete: boolean;
    readonly ranges: readonly {
      readonly column: RestartColumnIdentity;
      readonly minimum: string;
      readonly maximum: string;
    }[];
  };
}

export interface MigrationSequenceRestartFitDiagnostic {
  readonly code: 'sequence-restart-occupied-key';
  readonly sequence: RestartSequenceIdentity;
  readonly value: string;
  readonly column: RestartColumnIdentity;
  readonly range: { readonly minimum: string; readonly maximum: string };
  readonly source: MigrationSource;
}

export interface MigrationSequenceRestartFitInconclusive {
  readonly code: 'inconclusive';
  readonly reason:
    | 'stale-occupancy'
    | 'incomplete-occupancy'
    | 'unknown-occupancy'
    | 'missing-binding'
    | 'multiple-bindings';
  readonly sequence?: RestartSequenceIdentity;
}

const LIMIT = 10000;
const VERSION = '1.0.0';
const INTEGER_TEXT = /^(?:0|-?[1-9][0-9]*)$/;

function text(value: unknown, max = 256): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= max &&
    ![...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  );
}

function integer(value: unknown): bigint {
  if (typeof value !== 'string' || value.length > 256 || !INTEGER_TEXT.test(value))
    throw new Error('invalid integer');
  return BigInt(value);
}

function sequenceId(value: RestartSequenceIdentity): RestartSequenceIdentity {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !text(value.schema) ||
    !text(value.name)
  )
    throw new Error('invalid sequence identity');
  return { schema: value.schema, name: value.name };
}

function columnId(value: RestartColumnIdentity): RestartColumnIdentity {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !text(value.schema) ||
    !text(value.table) ||
    !text(value.column)
  )
    throw new Error('invalid column identity');
  return { schema: value.schema, table: value.table, column: value.column };
}

function key(value: RestartSequenceIdentity | RestartColumnIdentity): string {
  return JSON.stringify(Object.values(value));
}

function source(value: MigrationSource): MigrationSource {
  if (
    !value ||
    typeof value !== 'object' ||
    !text(value.path, 512) ||
    !/^[A-Za-z0-9_./-]+$/.test(value.path) ||
    value.path.split('/').some((part) => !part || part === '.' || part === '..') ||
    !Number.isSafeInteger(value.line) ||
    value.line < 1
  )
    throw new Error('invalid source');
  return { path: value.path, line: value.line };
}

/** Compares only explicit restart values with ranges supplied for this migration; it never queries a database. */
export function compareMigrationSequenceRestartFit(input: MigrationSequenceRestartFitInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationSequenceRestartFitDiagnostic[];
  readonly inconclusive: readonly MigrationSequenceRestartFitInconclusive[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    !text(input.migrationId) ||
    !Array.isArray(input.columns) ||
    !Array.isArray(input.bindings) ||
    !Array.isArray(input.restarts) ||
    input.columns.length > LIMIT ||
    input.bindings.length > LIMIT ||
    input.restarts.length > LIMIT
  )
    throw new Error('invalid input');
  const columns = new Map<
    string,
    RestartColumnIdentity & { integer: boolean; unique: boolean; survives: boolean }
  >();
  for (const entry of input.columns) {
    const id = columnId(entry);
    if (
      typeof entry.integer !== 'boolean' ||
      typeof entry.unique !== 'boolean' ||
      typeof entry.survives !== 'boolean' ||
      columns.has(key(id))
    )
      throw new Error('invalid columns');
    columns.set(key(id), {
      ...id,
      integer: entry.integer,
      unique: entry.unique,
      survives: entry.survives,
    });
  }
  const bindings = new Map<string, Map<string, RestartColumnIdentity[]>>();
  for (const entry of input.bindings) {
    const col = columnId(entry.column);
    const seq = sequenceId(entry.sequence);
    const id = key(seq);
    const byColumn = bindings.get(id) ?? new Map<string, RestartColumnIdentity[]>();
    const colKey = key(col);
    const bound = byColumn.get(colKey) ?? [];
    bound.push(col);
    byColumn.set(colKey, bound);
    bindings.set(id, byColumn);
  }
  const evidence = input.occupancy;
  if (
    !evidence ||
    typeof evidence !== 'object' ||
    !text(evidence.migrationId) ||
    typeof evidence.complete !== 'boolean' ||
    !Array.isArray(evidence.ranges) ||
    evidence.ranges.length > LIMIT
  )
    throw new Error('invalid occupancy');
  const ranges = new Map<string, { minimum: string; maximum: string; low: bigint; high: bigint }>();
  for (const item of evidence.ranges) {
    const col = columnId(item.column);
    const low = integer(item.minimum);
    const high = integer(item.maximum);
    if (low > high || ranges.has(key(col))) throw new Error('invalid occupancy range');
    ranges.set(key(col), { minimum: low.toString(), maximum: high.toString(), low, high });
  }
  const diagnostics: MigrationSequenceRestartFitDiagnostic[] = [];
  const inconclusive: MigrationSequenceRestartFitInconclusive[] = [];
  const stale = evidence.migrationId !== input.migrationId;
  for (const restart of input.restarts) {
    const seq = sequenceId(restart.sequence);
    const value = integer(restart.value);
    const src = source(restart.source);
    const byColumn = bindings.get(key(seq));
    const candidates = [...(byColumn?.values() ?? [])].flat().filter((col) => {
      const definition = columns.get(key(col));
      return definition?.integer && definition.unique && definition.survives;
    });
    if (candidates.length === 0) {
      inconclusive.push({ code: 'inconclusive', reason: 'missing-binding', sequence: seq });
      continue;
    }
    if (candidates.length !== 1) {
      inconclusive.push({ code: 'inconclusive', reason: 'multiple-bindings', sequence: seq });
      continue;
    }
    if (stale) {
      inconclusive.push({ code: 'inconclusive', reason: 'stale-occupancy', sequence: seq });
      continue;
    }
    if (!evidence.complete) {
      inconclusive.push({ code: 'inconclusive', reason: 'incomplete-occupancy', sequence: seq });
      continue;
    }
    const col = candidates[0]!;
    const range = ranges.get(key(col));
    if (!range) {
      inconclusive.push({ code: 'inconclusive', reason: 'unknown-occupancy', sequence: seq });
      continue;
    }
    if (range && value >= range.low && value <= range.high) {
      diagnostics.push({
        code: 'sequence-restart-occupied-key',
        sequence: seq,
        value: value.toString(),
        column: col,
        range: { minimum: range.minimum, maximum: range.maximum },
        source: src,
      });
    }
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
    inconclusive,
  };
}
