/** Offline comparison of caller-normalized bounded character column inventories. */
import type { MigrationSource } from './migration-column-delta.js';

export interface ColumnCapacityIdentity {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
}

export interface BoundedCharacterColumn extends ColumnCapacityIdentity {
  /** Normalized character family, for example `character` or `national-character`. */
  readonly family: string;
  /** A finite non-negative limit, or null when the bound is unknown or unbounded. */
  readonly length: number | null;
  readonly unit: string;
}

export interface MigrationColumnCapacityInput {
  readonly before: {
    readonly complete: boolean;
    readonly columns: readonly BoundedCharacterColumn[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly columns: readonly BoundedCharacterColumn[];
  };
  readonly sources: readonly MigrationSource[];
}

export type MigrationColumnCapacityDiagnostic =
  | {
      readonly code: 'reduced-column-capacity';
      readonly column: ColumnCapacityIdentity;
      readonly family: string;
      readonly before: { readonly length: number; readonly unit: string };
      readonly after: { readonly length: number; readonly unit: string };
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'column-capacity-unknown';
      readonly column: ColumnCapacityIdentity;
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'column-capacity-incomparable';
      readonly column: ColumnCapacityIdentity;
      readonly before: { readonly family: string; readonly unit: string };
      readonly after: { readonly family: string; readonly unit: string };
      readonly sources: readonly MigrationSource[];
    };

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

function identity(value: ColumnCapacityIdentity): ColumnCapacityIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  const { schema, table, column } = value;
  if (![schema, table, column].every((part) => text(part))) throw new Error('invalid identity');
  return { schema, table, column };
}

function key(value: ColumnCapacityIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}

function inventory(
  value: MigrationColumnCapacityInput['before'],
): Map<string, BoundedCharacterColumn> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.columns) ||
    value.columns.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const result = new Map<string, BoundedCharacterColumn>();
  for (const entry of value.columns) {
    const id = identity(entry);
    if (
      !text(entry.family) ||
      !text(entry.unit) ||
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

function sourceList(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error('invalid sources');
  const sources = Array.from(value, (source) => {
    if (
      !source ||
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

/** Compares only shared identities with comparable normalized family and unit metadata. */
export function compareMigrationColumnCapacity(input: MigrationColumnCapacityInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationColumnCapacityDiagnostic[];
} {
  if (!input) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  const diagnostics: MigrationColumnCapacityDiagnostic[] = [];
  for (const [id, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const next = after.get(id);
    if (!next) continue;
    const column = identity(previous);
    if (previous.family !== next.family || previous.unit !== next.unit) {
      diagnostics.push({
        code: 'column-capacity-incomparable',
        column,
        before: { family: previous.family, unit: previous.unit },
        after: { family: next.family, unit: next.unit },
        sources,
      });
    } else if (previous.length === null || next.length === null) {
      diagnostics.push({
        code: 'column-capacity-unknown',
        column,
        side:
          previous.length === null && next.length === null
            ? 'both'
            : previous.length === null
              ? 'before'
              : 'after',
        sources,
      });
    } else if (next.length < previous.length) {
      diagnostics.push({
        code: 'reduced-column-capacity',
        column,
        family: previous.family,
        before: { length: previous.length, unit: previous.unit },
        after: { length: next.length, unit: next.unit },
        sources,
      });
    }
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
