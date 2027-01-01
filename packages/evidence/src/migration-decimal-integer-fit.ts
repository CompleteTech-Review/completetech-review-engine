/** Offline comparison of caller-normalized integer-to-fixed-decimal column transitions. */
import type { MigrationSource } from './migration-column-delta.js';

export interface MigrationColumnIdentity {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
}

/** Explicit integer column metadata; widths are limited to 8, 16, 32 or 64 bits. */
export interface IntegerSourceColumn extends MigrationColumnIdentity {
  readonly type: 'integer';
  readonly signed: boolean;
  readonly bits: number;
}

/** Caller-normalized fixed decimal metadata; whole digits = precision - scale. */
export interface FixedDecimalTargetColumn extends MigrationColumnIdentity {
  readonly type: 'fixed-decimal';
  readonly precision: number;
  readonly scale: number;
}

/** Unknown types are retained as explicit uncertainty instead of being guessed. */
export interface UnknownMigrationColumn extends MigrationColumnIdentity {
  readonly type: 'unknown';
}

export type IntegerToDecimalBeforeColumn = IntegerSourceColumn | UnknownMigrationColumn;
export type IntegerToDecimalAfterColumn = FixedDecimalTargetColumn | UnknownMigrationColumn;

export interface MigrationDecimalIntegerFitInput {
  readonly before: {
    readonly complete: boolean;
    readonly columns: readonly IntegerToDecimalBeforeColumn[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly columns: readonly IntegerToDecimalAfterColumn[];
  };
  readonly sources: readonly MigrationSource[];
}

export interface IntegerEndpointRange {
  readonly min: string;
  readonly max: string;
}

export interface DecimalWholeDigitRange {
  readonly precision: number;
  readonly scale: number;
  readonly integralDigits: number;
  readonly min: string;
  readonly max: string;
}

export interface MigrationDecimalIntegerFitDiagnostic {
  readonly code: 'integer-to-decimal-range-loss';
  readonly column: MigrationColumnIdentity;
  readonly before: IntegerEndpointRange;
  readonly after: DecimalWholeDigitRange;
  readonly sources: readonly MigrationSource[];
}

export interface MigrationDecimalIntegerFitInconclusive {
  readonly code: 'inconclusive';
  readonly reason: 'incomplete-inventory' | 'uncertain-column-type';
  readonly column?: MigrationColumnIdentity;
}

const LIMIT = 10000;
const VERSION = '1.0.0';
const WIDTHS = new Set([8, 16, 32, 64]);
// Unsigned 64-bit max (18446744073709551615) has 20 digits, so any fixed decimal
// with at least 20 whole digits fits every supported integer range without computing 10^n.
const MAX_INTEGER_WHOLE_DIGITS = 20;

function validText(value: unknown, max = 256): value is string {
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

function identity(value: MigrationColumnIdentity): MigrationColumnIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  const { schema, table, column } = value;
  if (![schema, table, column].every((part) => validText(part)))
    throw new Error('invalid identity');
  return { schema, table, column };
}

function key(value: MigrationColumnIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}

function integerBounds(column: IntegerSourceColumn): { min: bigint; max: bigint } {
  if (column.signed) {
    const top = 1n << BigInt(column.bits - 1);
    return { min: -top, max: top - 1n };
  }
  return { min: 0n, max: (1n << BigInt(column.bits)) - 1n };
}

function beforeInventory(
  value: MigrationDecimalIntegerFitInput['before'],
): Map<string, IntegerToDecimalBeforeColumn> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.columns) ||
    value.columns.length > LIMIT
  )
    throw new Error('invalid inventory');
  const result = new Map<string, IntegerToDecimalBeforeColumn>();
  for (const entry of value.columns) {
    const id = identity(entry);
    let column: IntegerToDecimalBeforeColumn;
    if (entry.type === 'unknown') column = { ...id, type: 'unknown' };
    else if (
      entry.type === 'integer' &&
      typeof entry.signed === 'boolean' &&
      Number.isSafeInteger(entry.bits) &&
      WIDTHS.has(entry.bits)
    )
      column = { ...id, type: 'integer', signed: entry.signed, bits: entry.bits };
    else throw new Error('invalid integer metadata');
    const idKey = key(id);
    if (result.has(idKey)) throw new Error('invalid inventory');
    result.set(idKey, column);
  }
  return result;
}

function afterInventory(
  value: MigrationDecimalIntegerFitInput['after'],
): Map<string, IntegerToDecimalAfterColumn> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.columns) ||
    value.columns.length > LIMIT
  )
    throw new Error('invalid inventory');
  const result = new Map<string, IntegerToDecimalAfterColumn>();
  for (const entry of value.columns) {
    const id = identity(entry);
    let column: IntegerToDecimalAfterColumn;
    if (entry.type === 'unknown') column = { ...id, type: 'unknown' };
    else if (
      entry.type === 'fixed-decimal' &&
      typeof entry.precision === 'number' &&
      Number.isSafeInteger(entry.precision) &&
      entry.precision >= 1 &&
      typeof entry.scale === 'number' &&
      Number.isSafeInteger(entry.scale) &&
      entry.scale >= 0 &&
      entry.scale <= entry.precision
    )
      column = {
        ...id,
        type: 'fixed-decimal',
        precision: entry.precision,
        scale: entry.scale,
      };
    else throw new Error('invalid decimal metadata');
    const idKey = key(id);
    if (result.has(idKey)) throw new Error('invalid inventory');
    result.set(idKey, column);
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
      !validText(source.path, 512) ||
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
 * Compares retained columns moving from an explicit signed or unsigned integer width
 * to a fixed decimal with nonnegative scale. Reports lost representable range only
 * when both inventories are complete and both column types are known.
 */
export function compareMigrationDecimalIntegerFit(input: MigrationDecimalIntegerFitInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationDecimalIntegerFitDiagnostic[];
  readonly inconclusive: readonly MigrationDecimalIntegerFitInconclusive[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = beforeInventory(input.before);
  const after = afterInventory(input.after);

  const diagnostics: MigrationDecimalIntegerFitDiagnostic[] = [];
  const inconclusive: MigrationDecimalIntegerFitInconclusive[] = [];
  if (!input.before.complete || !input.after.complete) {
    inconclusive.push({ code: 'inconclusive', reason: 'incomplete-inventory' });
  } else {
    for (const [id, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const next = after.get(id);
      if (!next) continue;
      const column = identity(previous);
      if (previous.type !== 'integer' || next.type !== 'fixed-decimal') {
        inconclusive.push({ code: 'inconclusive', reason: 'uncertain-column-type', column });
        continue;
      }
      const integralDigits = next.precision - next.scale;
      if (integralDigits >= MAX_INTEGER_WHOLE_DIGITS) continue;
      const src = integerBounds(previous);
      const limit = 10n ** BigInt(integralDigits) - 1n;
      const destMin = -limit;
      const destMax = limit;
      if (destMin > src.min || destMax < src.max) {
        diagnostics.push({
          code: 'integer-to-decimal-range-loss',
          column,
          before: { min: src.min.toString(), max: src.max.toString() },
          after: {
            precision: next.precision,
            scale: next.scale,
            integralDigits,
            min: destMin.toString(),
            max: destMax.toString(),
          },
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
