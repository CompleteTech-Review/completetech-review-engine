import type { MigrationSource } from './migration-column-delta.js';

export interface MigrationSequenceIdentity {
  readonly schema: string;
  readonly name: string;
}
export interface MigrationSequenceColumn {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
  /** Resolved inclusive integer bounds, encoded as base-10 integers. */
  readonly min: string;
  readonly max: string;
  readonly sequence: MigrationSequenceIdentity;
}
export interface MigrationSequenceDefinition extends MigrationSequenceIdentity {
  readonly start: string;
  readonly increment: string;
  readonly min: string;
  readonly max: string;
  readonly cycle: false;
}
export interface MigrationSequenceColumnInventory {
  readonly complete: boolean;
  readonly columns: readonly MigrationSequenceColumn[];
  readonly sequences: readonly MigrationSequenceDefinition[];
}
export interface MigrationSequenceColumnFitInput {
  readonly before: MigrationSequenceColumnInventory;
  readonly after: MigrationSequenceColumnInventory;
  readonly sources: readonly MigrationSource[];
}
export type MigrationSequenceColumnFitDiagnostic =
  | {
      readonly code: 'sequence-column-fit-lost';
      readonly column: Omit<MigrationSequenceColumn, 'min' | 'max' | 'sequence'>;
      readonly sequence: MigrationSequenceIdentity;
      readonly reachable: { readonly min: string; readonly max: string };
      readonly bounds: { readonly min: string; readonly max: string };
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'sequence-column-fit-unknown';
      readonly column: Omit<MigrationSequenceColumn, 'min' | 'max' | 'sequence'>;
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    };

const LIMIT = 10_000;
const VERSION = '1.0.0';
const INTEGER = /^-?(?:0|[1-9][0-9]*)$/;
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const key = (parts: readonly string[]) => JSON.stringify(parts);

function text(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 256 &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}
function integer(value: unknown): bigint {
  if (typeof value !== 'string' || value.length > 256 || !INTEGER.test(value))
    throw new Error('invalid inventory');
  return BigInt(value);
}
function identity(value: unknown): MigrationSequenceIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid inventory');
  const item = value as Record<string, unknown>;
  if (!text(item.schema) || !text(item.name)) throw new Error('invalid inventory');
  return { schema: item.schema, name: item.name };
}
function idKey(id: MigrationSequenceIdentity): string {
  return key([id.schema, id.name]);
}
function columnKey(column: Pick<MigrationSequenceColumn, 'schema' | 'table' | 'column'>): string {
  return key([column.schema, column.table, column.column]);
}
function sourceList(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error('invalid input');
  const sources = value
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
        throw new Error('invalid input');
      return { path: source.path, line: source.line };
    })
    .sort((a, b) => compareText(a.path, b.path) || a.line - b.line);
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line)
      throw new Error('invalid input');
  }
  return sources;
}
function readInventory(value: MigrationSequenceColumnInventory) {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.columns) ||
    !Array.isArray(value.sequences) ||
    value.columns.length > LIMIT ||
    value.sequences.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const columns = new Map<string, MigrationSequenceColumn>();
  for (const raw of value.columns) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid inventory');
    const id = raw as MigrationSequenceColumn;
    if (!text(id.schema) || !text(id.table) || !text(id.column))
      throw new Error('invalid inventory');
    const min = integer(id.min);
    const max = integer(id.max);
    const sequence = identity(id.sequence);
    if (min > max) throw new Error('invalid inventory');
    const normalized = {
      schema: id.schema,
      table: id.table,
      column: id.column,
      min: min.toString(),
      max: max.toString(),
      sequence,
    };
    const k = columnKey(normalized);
    if (columns.has(k)) throw new Error('invalid inventory');
    columns.set(k, normalized);
  }
  const sequences = new Map<string, MigrationSequenceDefinition>();
  for (const raw of value.sequences) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid inventory');
    const id = identity(raw);
    const definition = raw as MigrationSequenceDefinition;
    const start = integer(definition.start);
    const increment = integer(definition.increment);
    const min = integer(definition.min);
    const max = integer(definition.max);
    if (definition.cycle !== false || increment === 0n || min > max || start < min || start > max)
      throw new Error('invalid inventory');
    const k = idKey(id);
    if (sequences.has(k)) throw new Error('invalid inventory');
    sequences.set(k, {
      ...id,
      start: start.toString(),
      increment: increment.toString(),
      min: min.toString(),
      max: max.toString(),
      cycle: false,
    });
  }
  return { columns, sequences };
}
function reachable(sequence: MigrationSequenceDefinition): { min: bigint; max: bigint } {
  const start = BigInt(sequence.start);
  const increment = BigInt(sequence.increment);
  const min = BigInt(sequence.min);
  const max = BigInt(sequence.max);
  if (increment > 0n) return { min: start, max: start + ((max - start) / increment) * increment };
  const step = -increment;
  return { min: start - ((start - min) / step) * step, max: start };
}
function fits(column: MigrationSequenceColumn, sequence: MigrationSequenceDefinition): boolean {
  const bounds = reachable(sequence);
  return bounds.min >= BigInt(column.min) && bounds.max <= BigInt(column.max);
}

/** Compares declared noncycling sequence reachability with retained integer column bounds. */
export function compareMigrationSequenceColumnFit(input: MigrationSequenceColumnFitInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationSequenceColumnFitDiagnostic[];
} {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = readInventory(input.before);
  const after = readInventory(input.after);
  const diagnostics: MigrationSequenceColumnFitDiagnostic[] = [];
  for (const [k, oldColumn] of [...before.columns].sort(([a], [b]) => compareText(a, b))) {
    const nextColumn = after.columns.get(k);
    if (!nextColumn) continue;
    const location = { schema: oldColumn.schema, table: oldColumn.table, column: oldColumn.column };
    const oldSequence = before.sequences.get(idKey(oldColumn.sequence));
    const newSequence = after.sequences.get(idKey(nextColumn.sequence));
    if (!oldSequence || !newSequence) {
      diagnostics.push({
        code: 'sequence-column-fit-unknown',
        column: location,
        side: !oldSequence && !newSequence ? 'both' : !oldSequence ? 'before' : 'after',
        sources,
      });
      continue;
    }
    if (!fits(oldColumn, oldSequence)) continue;
    if (fits(nextColumn, newSequence)) continue;
    const range = reachable(newSequence);
    diagnostics.push({
      code: 'sequence-column-fit-lost',
      column: location,
      sequence: nextColumn.sequence,
      reachable: { min: range.min.toString(), max: range.max.toString() },
      bounds: { min: nextColumn.min, max: nextColumn.max },
      sources,
    });
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
