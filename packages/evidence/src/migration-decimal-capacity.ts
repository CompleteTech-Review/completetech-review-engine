/** Offline comparison of caller-normalized fixed decimal column inventories. */
import type { MigrationSource } from './migration-column-delta.js';

export interface DecimalColumnIdentity {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
}

export interface FixedDecimalColumn extends DecimalColumnIdentity {
  /** Caller-normalized fixed decimal marker; unbounded and other types are rejected. */
  readonly type: 'fixed-decimal';
  /** Explicit positive safe integer total precision. */
  readonly precision: number;
  /** Explicit nonnegative safe integer scale, no greater than precision. */
  readonly scale: number;
}

export interface MigrationDecimalCapacityInput {
  readonly before: {
    readonly complete: boolean;
    readonly columns: readonly FixedDecimalColumn[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly columns: readonly FixedDecimalColumn[];
  };
  readonly sources: readonly MigrationSource[];
}

export interface DecimalCapacityShape {
  readonly precision: number;
  readonly scale: number;
  readonly integralDigits: number;
}

export type DecimalCapacityLossCode = 'reduced-decimal-scale' | 'reduced-decimal-integral-capacity';

export interface MigrationDecimalCapacityDiagnostic {
  readonly code: DecimalCapacityLossCode;
  readonly column: DecimalColumnIdentity;
  readonly before: DecimalCapacityShape;
  readonly after: DecimalCapacityShape;
  readonly sources: readonly MigrationSource[];
}

const LIMIT = 10000;
const VERSION = '1.0.0';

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

function identity(value: DecimalColumnIdentity): DecimalColumnIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  const { schema, table, column } = value;
  if (![schema, table, column].every((part) => text(part))) throw new Error('invalid identity');
  return { schema, table, column };
}

function key(value: DecimalColumnIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}

function shape(column: FixedDecimalColumn): DecimalCapacityShape {
  return {
    precision: column.precision,
    scale: column.scale,
    integralDigits: column.precision - column.scale,
  };
}

function inventory(
  value: MigrationDecimalCapacityInput['before'],
): Map<string, FixedDecimalColumn> {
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
  const result = new Map<string, FixedDecimalColumn>();
  for (const entry of value.columns) {
    const id = identity(entry);
    if (entry.type !== 'fixed-decimal') throw new Error('invalid decimal type');
    if (
      typeof entry.precision !== 'number' ||
      !Number.isSafeInteger(entry.precision) ||
      entry.precision < 1 ||
      typeof entry.scale !== 'number' ||
      !Number.isSafeInteger(entry.scale) ||
      entry.scale < 0 ||
      entry.scale > entry.precision
    )
      throw new Error('invalid decimal metadata');
    const idKey = key(id);
    if (result.has(idKey)) throw new Error('invalid inventory');
    result.set(idKey, {
      ...id,
      type: 'fixed-decimal',
      precision: entry.precision,
      scale: entry.scale,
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
 * Compares fixed decimal precision and scale on retained columns only.
 * Reports reduced integral capacity (precision - scale) and reduced scale
 * independently, even when total precision increases. Does not predict actual
 * truncation or inspect stored data.
 */
export function compareMigrationDecimalCapacity(input: MigrationDecimalCapacityInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationDecimalCapacityDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  const diagnostics: MigrationDecimalCapacityDiagnostic[] = [];
  for (const [id, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const next = after.get(id);
    if (!next) continue;
    const column = identity(previous);
    const beforeShape = shape(previous);
    const afterShape = shape(next);
    if (afterShape.integralDigits < beforeShape.integralDigits) {
      diagnostics.push({
        code: 'reduced-decimal-integral-capacity',
        column,
        before: beforeShape,
        after: afterShape,
        sources,
      });
    }
    if (afterShape.scale < beforeShape.scale) {
      diagnostics.push({
        code: 'reduced-decimal-scale',
        column,
        before: beforeShape,
        after: afterShape,
        sources,
      });
    }
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
