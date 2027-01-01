/** Offline comparison of decoded text defaults against retained character columns. */
import type { ColumnIdentity, MigrationSource } from './migration-column-delta.js';

export interface DefaultTextColumn extends ColumnIdentity {
  readonly family: string;
  readonly length: number | null;
  readonly unit: string;
}

export type DefaultTextObservation =
  | { readonly column: ColumnIdentity; readonly kind: 'text-literal'; readonly text: string }
  | { readonly column: ColumnIdentity; readonly kind: 'computed' | 'unknown' };

export interface MigrationDefaultTextCapacityInput {
  readonly before: { readonly complete: boolean; readonly columns: readonly DefaultTextColumn[] };
  readonly after: { readonly complete: boolean; readonly columns: readonly DefaultTextColumn[] };
  readonly beforeDefaults: readonly DefaultTextObservation[];
  readonly afterDefaults: readonly DefaultTextObservation[];
  readonly sources: readonly MigrationSource[];
}

export type MigrationDefaultTextCapacityDiagnostic =
  | {
      readonly code: 'default-text-capacity-exceeded';
      readonly column: ColumnIdentity;
      readonly beforeLength: number;
      readonly beforeCapacity: number;
      readonly afterLength: number;
      readonly afterCapacity: number;
      readonly unit: 'characters';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'default-text-capacity-inconclusive';
      readonly column: ColumnIdentity;
      readonly afterLength: number;
      readonly afterCapacity: number;
      readonly unit: 'characters';
      readonly reason: 'prior-literal-unknown' | 'prior-capacity-unknown';
      readonly sources: readonly MigrationSource[];
    };

const LIMIT = 10000;
const TEXT_LIMIT = 65536;
const VERSION = '1.0.0';

function boundedText(value: unknown, max: number): value is string {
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

function identity(value: ColumnIdentity): ColumnIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  const { schema, table, column } = value;
  if (![schema, table, column].every((part) => boundedText(part, 256)))
    throw new Error('invalid identity');
  return { schema, table, column };
}

function key(value: ColumnIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}

function inventory(
  value: MigrationDefaultTextCapacityInput['before'],
): Map<string, DefaultTextColumn> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.columns) ||
    value.columns.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const result = new Map<string, DefaultTextColumn>();
  for (const entry of value.columns) {
    const id = identity(entry);
    if (
      !boundedText(entry.family, 256) ||
      !boundedText(entry.unit, 256) ||
      (entry.length !== null &&
        (typeof entry.length !== 'number' ||
          !Number.isSafeInteger(entry.length) ||
          entry.length < 0)) ||
      result.has(key(id))
    )
      throw new Error('invalid inventory');
    result.set(key(id), { ...id, family: entry.family, length: entry.length, unit: entry.unit });
  }
  return result;
}

function observations(
  values: readonly DefaultTextObservation[],
): Map<string, DefaultTextObservation> {
  if (!Array.isArray(values) || values.length > LIMIT) throw new Error('invalid observations');
  const result = new Map<string, DefaultTextObservation>();
  for (const value of values) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('invalid observation');
    const column = identity(value.column);
    if (
      (value.kind !== 'text-literal' && value.kind !== 'computed' && value.kind !== 'unknown') ||
      (value.kind === 'text-literal'
        ? typeof value.text !== 'string' || value.text.length > TEXT_LIMIT
        : 'text' in value)
    )
      throw new Error('invalid observation');
    const id = key(column);
    if (result.has(id)) throw new Error('conflicting observation');
    result.set(
      id,
      value.kind === 'text-literal'
        ? { column, kind: value.kind, text: value.text }
        : { column, kind: value.kind },
    );
  }
  return result;
}

function sourceList(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error('invalid sources');
  const sources = Array.from(value, (source) => {
    if (
      !source ||
      !boundedText(source.path, 512) ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((part) => !part || part === '.' || part === '..') ||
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

/** Compares decoded literal lengths and normalized capacity metadata only; performs no SQL or I/O. */
export function analyzeMigrationDefaultTextCapacity(input: MigrationDefaultTextCapacityInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationDefaultTextCapacityDiagnostic[];
} {
  if (!input) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  const beforeDefaults = observations(input.beforeDefaults);
  const afterDefaults = observations(input.afterDefaults);
  const diagnostics: MigrationDefaultTextCapacityDiagnostic[] = [];
  for (const [id, priorColumn] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const nextColumn = after.get(id);
    if (!nextColumn) continue;
    if (
      priorColumn.family !== nextColumn.family ||
      priorColumn.unit !== 'characters' ||
      nextColumn.unit !== 'characters'
    )
      continue;
    const nextDefault = afterDefaults.get(id);
    if (!nextDefault || nextDefault.kind !== 'text-literal' || nextColumn.length === null) continue;
    const afterLength = [...nextDefault.text].length;
    if (afterLength <= nextColumn.length) continue;
    const priorDefault = beforeDefaults.get(id);
    const common = {
      column: identity(priorColumn),
      afterLength,
      afterCapacity: nextColumn.length,
      unit: 'characters' as const,
      sources,
    };
    if (!priorDefault || priorDefault.kind !== 'text-literal') {
      diagnostics.push({
        ...common,
        code: 'default-text-capacity-inconclusive',
        reason: 'prior-literal-unknown',
      });
      continue;
    }
    if (priorColumn.length === null) {
      diagnostics.push({
        ...common,
        code: 'default-text-capacity-inconclusive',
        reason: 'prior-capacity-unknown',
      });
      continue;
    }
    const beforeLength = [...priorDefault.text].length;
    if (beforeLength <= priorColumn.length) {
      diagnostics.push({
        ...common,
        code: 'default-text-capacity-exceeded',
        beforeLength,
        beforeCapacity: priorColumn.length,
      });
    }
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
