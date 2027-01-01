/** Offline comparison of source integer ranges behind retained fixed view casts. */
import type { MigrationSource } from './migration-column-delta.js';
import type { ViewIdentity } from './migration-view-output-delta.js';

export interface SourceIntegerIdentity {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
}

export interface IntegerTypeEvidence {
  readonly type: 'integer';
  readonly signed: boolean;
  readonly bits: number;
}

export interface ViewSourceTypeColumn extends ViewIdentity {
  readonly complete: boolean;
  readonly source: MigrationSource;
  readonly columns: readonly {
    readonly name: string;
    readonly ordinal: number;
    readonly origin:
      | { readonly kind: 'direct'; readonly source: SourceIntegerIdentity }
      | { readonly kind: 'computed' | 'unresolved' };
    readonly cast:
      | { readonly kind: 'explicit-integer'; readonly signed: boolean; readonly bits: number }
      | { readonly kind: 'unknown' | 'implicit' | 'computed' };
  }[];
}

export interface ViewSourceTypeSnapshot {
  readonly complete: boolean;
  readonly sourceColumns: readonly (SourceIntegerIdentity & IntegerTypeEvidence)[];
  readonly views: readonly ViewSourceTypeColumn[];
}

export interface MigrationViewSourceTypeNarrowingInput {
  readonly before: ViewSourceTypeSnapshot;
  readonly after: ViewSourceTypeSnapshot;
}

export interface SourceTypeNarrowingDiagnostic {
  readonly code: 'view-source-type-outgrows-cast';
  readonly table: { readonly schema: string; readonly table: string };
  readonly column: string;
  readonly view: ViewIdentity;
  readonly output: string;
  readonly ordinal: number;
  readonly cast: {
    readonly kind: 'explicit-integer';
    readonly signed: boolean;
    readonly bits: number;
  };
  readonly newlyUncovered: { readonly min: string; readonly max: string }[];
  readonly beforeSource: MigrationSource;
  readonly afterSource: MigrationSource;
}

export interface MigrationViewSourceTypeNarrowingResult {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly SourceTypeNarrowingDiagnostic[];
}

const VERSION = '1.0.0';
const MAX_VIEWS = 1000;
const MAX_COLUMNS = 1000;
const MAX_SOURCE_COLUMNS = 10000;
const MAX_TEXT = 256;
const WIDTHS = new Set([8, 16, 32, 64]);

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function text(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > MAX_TEXT ||
    [...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    throw new Error('invalid identity');
  return value;
}
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function id(value: unknown): SourceIntegerIdentity {
  if (!record(value)) throw new Error('invalid identity');
  return { schema: text(value.schema), table: text(value.table), column: text(value.column) };
}
function idKey(value: SourceIntegerIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}
function viewKey(value: ViewIdentity): string {
  return JSON.stringify([value.schema, value.view]);
}
function source(value: unknown): MigrationSource {
  if (
    !record(value) ||
    typeof value.path !== 'string' ||
    !value.path ||
    value.path.length > 512 ||
    !/^[A-Za-z0-9_./-]+$/.test(value.path) ||
    value.path.split('/').some((p) => !p || p === '.' || p === '..') ||
    !Number.isSafeInteger(value.line) ||
    (value.line as number) < 1
  )
    throw new Error('invalid source');
  return { path: value.path, line: value.line as number };
}
function bounds(type: IntegerTypeEvidence): { min: bigint; max: bigint } {
  const top = 1n << BigInt(type.bits - (type.signed ? 1 : 0));
  return type.signed
    ? { min: -top, max: top - 1n }
    : { min: 0n, max: (1n << BigInt(type.bits)) - 1n };
}
function integerType(value: unknown): IntegerTypeEvidence {
  if (
    !record(value) ||
    value.type !== 'integer' ||
    typeof value.signed !== 'boolean' ||
    !Number.isSafeInteger(value.bits) ||
    !WIDTHS.has(value.bits as number)
  )
    throw new Error('invalid integer metadata');
  return { type: 'integer', signed: value.signed, bits: value.bits as number };
}
interface ParsedViewColumn {
  readonly name: string;
  readonly ordinal: number;
  readonly origin: { readonly kind: string; readonly source?: SourceIntegerIdentity };
  readonly cast: { readonly kind: string; readonly signed?: boolean; readonly bits?: number };
}
interface ParsedView {
  readonly view: ViewIdentity;
  readonly source: MigrationSource;
  readonly columns: ReadonlyMap<string, ParsedViewColumn>;
}
interface ParsedSnapshot {
  readonly sources: ReadonlyMap<string, IntegerTypeEvidence>;
  readonly views: ReadonlyMap<string, ParsedView>;
}
function snapshot(value: unknown): ParsedSnapshot {
  if (!record(value) || typeof value.complete !== 'boolean' || !value.complete)
    throw new Error('incomplete inventory');
  if (
    !Array.isArray(value.sourceColumns) ||
    value.sourceColumns.length > MAX_SOURCE_COLUMNS ||
    !Array.isArray(value.views) ||
    value.views.length > MAX_VIEWS
  )
    throw new Error('invalid inventory');
  const sources = new Map<string, IntegerTypeEvidence>();
  for (const raw of value.sourceColumns) {
    const identity = id(raw);
    const type = integerType(raw);
    const key = idKey(identity);
    if (sources.has(key)) throw new Error('duplicate source column');
    sources.set(key, type);
  }
  const views = new Map<string, ParsedView>();
  for (const raw of value.views) {
    if (
      !record(raw) ||
      typeof raw.complete !== 'boolean' ||
      !raw.complete ||
      !Array.isArray(raw.columns) ||
      raw.columns.length > MAX_COLUMNS
    )
      throw new Error('invalid projection');
    const view = { schema: text(raw.schema), view: text(raw.view) };
    const key = viewKey(view);
    if (views.has(key)) throw new Error('duplicate view');
    const columns = new Map<string, ParsedViewColumn>();
    const ordinals = new Set<number>();
    for (const column of raw.columns) {
      if (!record(column)) throw new Error('invalid column');
      const name = text(column.name);
      if (
        !Number.isSafeInteger(column.ordinal) ||
        (column.ordinal as number) < 1 ||
        columns.has(name) ||
        ordinals.has(column.ordinal as number)
      )
        throw new Error('ambiguous output identity');
      let origin: { kind: string; source?: SourceIntegerIdentity };
      if (record(column.origin) && column.origin.kind === 'direct')
        origin = { kind: 'direct', source: id(column.origin.source) };
      else if (
        record(column.origin) &&
        (column.origin.kind === 'computed' || column.origin.kind === 'unresolved')
      )
        origin = { kind: column.origin.kind };
      else throw new Error('invalid origin');
      let cast: { kind: string; signed?: boolean; bits?: number };
      if (record(column.cast) && column.cast.kind === 'explicit-integer') {
        const checked = integerType({
          type: 'integer',
          signed: column.cast.signed,
          bits: column.cast.bits,
        });
        cast = { kind: 'explicit-integer', signed: checked.signed, bits: checked.bits };
      } else if (
        record(column.cast) &&
        ['unknown', 'implicit', 'computed'].includes(String(column.cast.kind))
      )
        cast = { kind: String(column.cast.kind) };
      else throw new Error('invalid cast');
      columns.set(name, { name, ordinal: column.ordinal as number, origin, cast });
      ordinals.add(column.ordinal as number);
    }
    views.set(key, { view, source: source(raw.source), columns });
  }
  return { sources, views };
}
function subtract(
  a: { min: bigint; max: bigint },
  b: { min: bigint; max: bigint },
): { min: bigint; max: bigint }[] {
  const out: { min: bigint; max: bigint }[] = [];
  if (a.min < b.min) out.push({ min: a.min, max: a.max < b.min - 1n ? a.max : b.min - 1n });
  if (a.max > b.max) out.push({ min: a.min > b.max + 1n ? a.min : b.max + 1n, max: a.max });
  return out.filter((part) => part.min <= part.max);
}

/** Reports newly permitted source values outside an unchanged explicit view cast. */
export function compareMigrationViewSourceTypeNarrowing(
  input: MigrationViewSourceTypeNarrowingInput,
): MigrationViewSourceTypeNarrowingResult {
  if (!record(input)) throw new Error('invalid input');
  const before = snapshot(input.before);
  const after = snapshot(input.after);
  const diagnostics: SourceTypeNarrowingDiagnostic[] = [];
  for (const [key, oldView] of before.views) {
    const newView = after.views.get(key);
    if (!newView) continue;
    for (const [name, oldColumn] of oldView.columns) {
      const next = newView.columns.get(name);
      if (
        !next ||
        oldColumn.ordinal !== next.ordinal ||
        oldColumn.origin.kind !== 'direct' ||
        next.origin.kind !== 'direct' ||
        oldColumn.cast.kind !== 'explicit-integer' ||
        next.cast.kind !== 'explicit-integer'
      )
        continue;
      const origin = oldColumn.origin.source!;
      if (idKey(origin) !== idKey(next.origin.source!)) continue;
      if (oldColumn.cast.signed !== next.cast.signed || oldColumn.cast.bits !== next.cast.bits)
        continue;
      const sourceKey = idKey(origin);
      const oldType = before.sources.get(sourceKey);
      const nextType = after.sources.get(sourceKey);
      if (!oldType || !nextType) continue;
      const castRange = bounds({
        type: 'integer',
        signed: oldColumn.cast.signed!,
        bits: oldColumn.cast.bits!,
      });
      const oldRange = bounds(oldType);
      const nextRange = bounds(nextType);
      const newlyOutside = subtract(nextRange, castRange).flatMap((part) =>
        subtract(part, oldRange),
      );
      if (!newlyOutside.length) continue;
      diagnostics.push({
        code: 'view-source-type-outgrows-cast',
        table: { schema: origin.schema, table: origin.table },
        column: origin.column,
        view: oldView.view,
        output: name,
        ordinal: oldColumn.ordinal,
        cast: {
          kind: 'explicit-integer',
          signed: oldColumn.cast.signed!,
          bits: oldColumn.cast.bits!,
        },
        newlyUncovered: newlyOutside.map((part) => ({
          min: part.min.toString(),
          max: part.max.toString(),
        })),
        beforeSource: oldView.source,
        afterSource: newView.source,
      });
    }
  }
  diagnostics.sort(
    (a, b) =>
      cmp(a.view.schema, b.view.schema) ||
      cmp(a.view.view, b.view.view) ||
      a.ordinal - b.ordinal ||
      cmp(a.output, b.output) ||
      cmp(a.table.schema, b.table.schema) ||
      cmp(a.table.table, b.table.table) ||
      cmp(a.column, b.column),
  );
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
