/** Offline check of unchanged, caller-classified literal decimal defaults. */
import type { FixedDecimalColumn } from './migration-decimal-capacity.js';
import type { MigrationSource } from './migration-column-delta.js';
import type { DecimalColumnIdentity } from './migration-decimal-capacity.js';

export type DecimalDefaultObservation =
  | {
      readonly column: DecimalColumnIdentity;
      readonly kind: 'signed-decimal-literal';
      readonly value: string;
    }
  | { readonly column: DecimalColumnIdentity; readonly kind: 'expression' | 'unknown' };

export interface MigrationDecimalDefaultFitInput {
  readonly before: { readonly complete: boolean; readonly columns: readonly FixedDecimalColumn[] };
  readonly after: { readonly complete: boolean; readonly columns: readonly FixedDecimalColumn[] };
  readonly beforeDefaults: readonly DecimalDefaultObservation[];
  readonly afterDefaults: readonly DecimalDefaultObservation[];
  readonly sources: readonly MigrationSource[];
}

export type DecimalDefaultFitReason =
  'excess-integral-digits' | 'nonzero-fractional-digits-beyond-scale';
export interface DecimalDefaultFitDiagnostic {
  readonly column: DecimalColumnIdentity;
  readonly reason: DecimalDefaultFitReason;
  readonly sources: readonly MigrationSource[];
}

const VERSION = '1.0.0';
const LIMIT = 10000;
const key = (c: DecimalColumnIdentity) => JSON.stringify([c.schema, c.table, c.column]);
function validIdentity(c: DecimalColumnIdentity): boolean {
  return (
    !!c &&
    [c.schema, c.table, c.column].every(
      (s) =>
        typeof s === 'string' &&
        !!s.trim() &&
        s.length <= 256 &&
        ![...s].some((character) => {
          const code = character.charCodeAt(0);
          return code < 32 || code === 127;
        }),
    )
  );
}
function inventory(
  value: MigrationDecimalDefaultFitInput['before'],
): Map<string, FixedDecimalColumn> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.columns) ||
    value.columns.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const result = new Map<string, FixedDecimalColumn>();
  for (const c of value.columns) {
    if (
      !validIdentity(c) ||
      c.type !== 'fixed-decimal' ||
      !Number.isSafeInteger(c.precision) ||
      c.precision < 1 ||
      !Number.isSafeInteger(c.scale) ||
      c.scale < 0 ||
      c.scale > c.precision ||
      result.has(key(c))
    )
      throw new Error('invalid decimal inventory');
    result.set(key(c), c);
  }
  return result;
}
function defaults(
  values: readonly DecimalDefaultObservation[],
): Map<string, DecimalDefaultObservation> {
  if (!Array.isArray(values) || values.length > LIMIT) throw new Error('invalid defaults');
  const result = new Map<string, DecimalDefaultObservation>();
  for (const item of values) {
    if (
      !item ||
      !validIdentity(item.column) ||
      !['signed-decimal-literal', 'expression', 'unknown'].includes(item.kind) ||
      result.has(key(item.column))
    )
      throw new Error('invalid default');
    if (
      item.kind === 'signed-decimal-literal' &&
      (typeof item.value !== 'string' ||
        item.value.length > 10000 ||
        !/^[+-]?(?:\d+)(?:\.\d+)?$/.test(item.value))
    )
      throw new Error('invalid decimal literal');
    if (item.kind !== 'signed-decimal-literal' && 'value' in item)
      throw new Error('invalid default');
    result.set(key(item.column), item);
  }
  return result;
}
function fits(
  value: string,
  precision: number,
  scale: number,
): { integral: boolean; fractional: boolean } {
  const unsigned = value[0] === '+' || value[0] === '-' ? value.slice(1) : value;
  const [wholeRaw, fraction = ''] = unsigned.split('.');
  const whole = wholeRaw!.replace(/^0+/, '');
  const significantFraction = fraction.replace(/0+$/, '');
  return {
    integral: whole.length <= precision - scale,
    fractional: significantFraction.length <= scale,
  };
}
function sourcesList(sources: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(sources) || !sources.length || sources.length > 100)
    throw new Error('invalid sources');
  const sorted = sources
    .map((s) => {
      if (
        !s ||
        typeof s.path !== 'string' ||
        !/^[A-Za-z0-9_./-]{1,512}$/.test(s.path) ||
        s.path.split('/').some((p: string) => !p || p === '.' || p === '..') ||
        !Number.isSafeInteger(s.line) ||
        s.line < 1
      )
        throw new Error('invalid source');
      return { path: s.path, line: s.line };
    })
    .sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  if (new Set(sorted.map((s) => `${s.path}\0${s.line}`)).size !== sorted.length)
    throw new Error('invalid source');
  return sorted;
}

/** Uses digit counts only; no SQL parsing, execution, rounding, or literal output. */
export function analyzeMigrationDecimalDefaultFit(input: MigrationDecimalDefaultFitInput) {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const before = inventory(input.before),
    after = inventory(input.after);
  const priorDefaults = defaults(input.beforeDefaults),
    nextDefaults = defaults(input.afterDefaults);
  const sources = sourcesList(input.sources);
  const newlyIncompatible: DecimalDefaultFitDiagnostic[] = [];
  const preExistingIncompatibility: DecimalDefaultFitDiagnostic[] = [];
  for (const [id, oldColumn] of [...before].sort(([a], [b]) => a.localeCompare(b))) {
    const nextColumn = after.get(id),
      oldDefault = priorDefaults.get(id),
      nextDefault = nextDefaults.get(id);
    if (
      !nextColumn ||
      oldDefault?.kind !== 'signed-decimal-literal' ||
      nextDefault?.kind !== 'signed-decimal-literal' ||
      oldDefault.value !== nextDefault.value
    )
      continue;
    const was = fits(oldDefault.value, oldColumn.precision, oldColumn.scale);
    const now = fits(nextDefault.value, nextColumn.precision, nextColumn.scale);
    for (const [reason, passes] of [
      ['excess-integral-digits', 'integral'],
      ['nonzero-fractional-digits-beyond-scale', 'fractional'],
    ] as const) {
      if (now[passes]) continue;
      const diagnostic = {
        column: { schema: oldColumn.schema, table: oldColumn.table, column: oldColumn.column },
        reason,
        sources,
      };
      (was[passes] ? newlyIncompatible : preExistingIncompatibility).push(diagnostic);
    }
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' as const },
    newlyIncompatible,
    preExistingIncompatibility,
  };
}
