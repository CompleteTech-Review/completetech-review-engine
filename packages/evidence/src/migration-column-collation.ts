/** Offline comparison of caller-normalized effective text column collations. */
import type { MigrationSource } from './migration-column-delta.js';

export interface ColumnCollationIdentity {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
}

export type CollationOrigin = 'explicit' | 'inherited';

export interface KnownCollation {
  readonly name: string;
  readonly origin: CollationOrigin;
}

export interface TextColumnCollation extends ColumnCollationIdentity {
  /** Explicit collation name on the column; null or omitted inherits the snapshot default. */
  readonly collation?: string | null;
}

export interface MigrationColumnCollationSnapshot {
  readonly complete: boolean;
  /** Caller-resolved default collation for inheriting columns; null or omitted leaves them unresolved. */
  readonly defaultCollation?: string | null;
  readonly columns: readonly TextColumnCollation[];
}

export interface MigrationColumnCollationInput {
  readonly before: MigrationColumnCollationSnapshot;
  readonly after: MigrationColumnCollationSnapshot;
  readonly sources: readonly MigrationSource[];
}

export type MigrationColumnCollationDiagnostic =
  | {
      readonly code: 'column-collation-changed';
      readonly column: ColumnCollationIdentity;
      readonly before: KnownCollation;
      readonly after: KnownCollation;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'column-collation-unresolved';
      readonly column: ColumnCollationIdentity;
      readonly side: 'before' | 'after' | 'both';
      readonly before?: KnownCollation;
      readonly after?: KnownCollation;
      readonly sources: readonly MigrationSource[];
    };

type ResolvedCollation =
  | { readonly kind: 'known'; readonly name: string; readonly origin: CollationOrigin }
  | { readonly kind: 'unresolved' };

interface NormalizedColumnEntry {
  readonly column: ColumnCollationIdentity;
  readonly collation: ResolvedCollation;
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

function identity(value: ColumnCollationIdentity): ColumnCollationIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  const { schema, table, column } = value;
  if (![schema, table, column].every((part) => text(part))) throw new Error('invalid identity');
  return { schema, table, column };
}

function key(value: ColumnCollationIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}

function compareIdentity(a: ColumnCollationIdentity, b: ColumnCollationIdentity): number {
  if (a.schema !== b.schema) return a.schema < b.schema ? -1 : 1;
  if (a.table !== b.table) return a.table < b.table ? -1 : 1;
  if (a.column !== b.column) return a.column < b.column ? -1 : 1;
  return 0;
}

function optionalCollation(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (!text(value)) throw new Error('invalid inventory');
  return value;
}

function inventory(value: MigrationColumnCollationSnapshot): Map<string, NormalizedColumnEntry> {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.columns) ||
    value.columns.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');

  const defaultCollation = optionalCollation(value.defaultCollation);
  const result = new Map<string, NormalizedColumnEntry>();

  for (const entry of value.columns) {
    const column = identity(entry);
    const id = key(column);
    if (result.has(id)) throw new Error('invalid inventory');

    const explicit = optionalCollation(entry.collation);
    const collation: ResolvedCollation =
      explicit !== null
        ? { kind: 'known', name: explicit, origin: 'explicit' }
        : defaultCollation !== null
          ? { kind: 'known', name: defaultCollation, origin: 'inherited' }
          : { kind: 'unresolved' };

    result.set(id, { column, collation });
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

/** Compares shared exact column identities without parsing SQL or guessing collation equivalence. */
export function compareMigrationColumnCollations(input: MigrationColumnCollationInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationColumnCollationDiagnostic[];
} {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  const diagnostics: MigrationColumnCollationDiagnostic[] = [];

  const sortedBefore = [...before.entries()].sort(([, a], [, b]) =>
    compareIdentity(a.column, b.column),
  );

  for (const [id, previous] of sortedBefore) {
    const next = after.get(id);
    if (!next) continue;

    const column = { ...previous.column };
    const prevCollation = previous.collation;
    const nextCollation = next.collation;

    if (prevCollation.kind === 'unresolved' || nextCollation.kind === 'unresolved') {
      const side =
        prevCollation.kind === 'unresolved' && nextCollation.kind === 'unresolved'
          ? 'both'
          : prevCollation.kind === 'unresolved'
            ? 'before'
            : 'after';
      diagnostics.push({
        code: 'column-collation-unresolved',
        column,
        side,
        ...(prevCollation.kind === 'known'
          ? { before: { name: prevCollation.name, origin: prevCollation.origin } }
          : {}),
        ...(nextCollation.kind === 'known'
          ? { after: { name: nextCollation.name, origin: nextCollation.origin } }
          : {}),
        sources,
      });
    } else if (prevCollation.name !== nextCollation.name) {
      diagnostics.push({
        code: 'column-collation-changed',
        column,
        before: { name: prevCollation.name, origin: prevCollation.origin },
        after: { name: nextCollation.name, origin: nextCollation.origin },
        sources,
      });
    }
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
