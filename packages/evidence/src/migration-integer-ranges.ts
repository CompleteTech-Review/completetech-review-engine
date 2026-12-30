/** Offline comparison of caller-normalized integer column inventories. */
import type { MigrationSource } from './migration-column-delta.js';

export interface IntegerColumnIdentity {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
}

/** Unknown types are retained as explicit uncertainty instead of being guessed. */
export type IntegerColumn = IntegerColumnIdentity &
  (
    | { readonly type: 'integer'; readonly signed: boolean; readonly bits: number }
    | { readonly type: 'unknown' }
  );

export interface MigrationIntegerRangesInput {
  readonly before: { readonly complete: boolean; readonly columns: readonly IntegerColumn[] };
  readonly after: { readonly complete: boolean; readonly columns: readonly IntegerColumn[] };
  readonly renames: readonly {
    readonly from: IntegerColumnIdentity;
    readonly to: IntegerColumnIdentity;
  }[];
  readonly sources: readonly MigrationSource[];
}

export interface IntegerRange {
  readonly min: string;
  readonly max: string;
}

export interface MigrationIntegerRangeDiagnostic {
  readonly code: 'integer-range-loss';
  readonly column: IntegerColumnIdentity;
  readonly renamedTo?: IntegerColumnIdentity;
  readonly before: IntegerRange;
  readonly after: IntegerRange;
  readonly sources: readonly MigrationSource[];
}

export interface MigrationIntegerRangeInconclusive {
  readonly code: 'inconclusive';
  readonly reason: 'incomplete-inventory' | 'uncertain-integer-type';
  readonly column?: IntegerColumnIdentity;
}

const LIMIT = 10000;
const VERSION = '1.0.0';
const WIDTHS = new Set([8, 16, 32, 64]);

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

function identity(value: IntegerColumnIdentity): IntegerColumnIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  const { schema, table, column } = value;
  if (![schema, table, column].every((part) => validText(part)))
    throw new Error('invalid identity');
  return { schema, table, column };
}

function key(value: IntegerColumnIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}

function range(column: Extract<IntegerColumn, { type: 'integer' }>): IntegerRange {
  const top = 1n << BigInt(column.bits - (column.signed ? 1 : 0));
  return column.signed
    ? { min: (-top).toString(), max: (top - 1n).toString() }
    : { min: '0', max: ((1n << BigInt(column.bits)) - 1n).toString() };
}

function inventory(value: MigrationIntegerRangesInput['before']): Map<string, IntegerColumn> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.columns) ||
    value.columns.length > LIMIT
  )
    throw new Error('invalid inventory');
  const result = new Map<string, IntegerColumn>();
  for (const entry of value.columns) {
    const id = identity(entry);
    let column: IntegerColumn;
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

/** Reports only static type-range loss; no SQL or stored data is inspected. */
export function compareMigrationIntegerRanges(input: MigrationIntegerRangesInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationIntegerRangeDiagnostic[];
  readonly inconclusive: readonly MigrationIntegerRangeInconclusive[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.renames) ||
    input.renames.length > LIMIT
  )
    throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  const renames = new Map<string, IntegerColumnIdentity>();
  const targets = new Set<string>();
  for (const rename of input.renames) {
    if (!rename) throw new Error('invalid rename');
    const from = identity(rename.from);
    const to = identity(rename.to);
    const a = key(from),
      b = key(to);
    if (
      from.schema !== to.schema ||
      from.table !== to.table ||
      a === b ||
      !before.has(a) ||
      !after.has(b) ||
      renames.has(a) ||
      targets.has(b)
    )
      throw new Error('conflicting rename');
    renames.set(a, to);
    targets.add(b);
  }
  for (const id of before.keys()) {
    if (!renames.has(id) && after.has(id) && targets.has(id)) throw new Error('conflicting rename');
  }

  const diagnostics: MigrationIntegerRangeDiagnostic[] = [];
  const inconclusive: MigrationIntegerRangeInconclusive[] = [];
  if (!input.before.complete || !input.after.complete) {
    inconclusive.push({ code: 'inconclusive', reason: 'incomplete-inventory' });
  } else {
    for (const [id, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const renamedTo = renames.get(id);
      const next = after.get(renamedTo ? key(renamedTo) : id);
      if (!next) continue;
      const column = identity(previous);
      if (previous.type !== 'integer' || next.type !== 'integer') {
        inconclusive.push({ code: 'inconclusive', reason: 'uncertain-integer-type', column });
        continue;
      }
      const oldRange = range(previous);
      const newRange = range(next);
      if (
        BigInt(newRange.min) > BigInt(oldRange.min) ||
        BigInt(newRange.max) < BigInt(oldRange.max)
      ) {
        diagnostics.push({
          code: 'integer-range-loss',
          column,
          ...(renamedTo ? { renamedTo } : {}),
          before: oldRange,
          after: newRange,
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
