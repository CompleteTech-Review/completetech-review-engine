/** Offline comparison of caller-normalized identity generation on retained columns. */
import type { ColumnIdentity, MigrationSource } from './migration-column-delta.js';

export type IdentityGeneration = 'none' | 'by_default' | 'always' | 'unknown';

export interface IdentityColumnDefinition extends ColumnIdentity {
  readonly identity: IdentityGeneration;
}

export interface MigrationIdentityColumnInput {
  readonly before: {
    readonly complete: boolean;
    readonly columns: readonly IdentityColumnDefinition[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly columns: readonly IdentityColumnDefinition[];
  };
  readonly sources: readonly MigrationSource[];
}

export type MigrationIdentityColumnDiagnosticCode =
  | 'identity-generation-lost'
  | 'identity-generation-added'
  | 'identity-changed-to-always'
  | 'identity-changed-to-by-default';

export interface MigrationIdentityColumnDiagnostic {
  readonly code: MigrationIdentityColumnDiagnosticCode;
  readonly column: ColumnIdentity;
  readonly before: Exclude<IdentityGeneration, 'unknown'>;
  readonly after: Exclude<IdentityGeneration, 'unknown'>;
  readonly sources: readonly MigrationSource[];
}

export interface MigrationIdentityColumnInconclusive {
  readonly code: 'inconclusive';
  readonly reason: 'unknown-identity-generation';
  readonly column: ColumnIdentity;
}

const LIMIT = 10000;
const VERSION = '1.0.0';
const GENERATIONS = new Set<IdentityGeneration>(['none', 'by_default', 'always', 'unknown']);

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

function identity(value: ColumnIdentity): ColumnIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  const { schema, table, column } = value;
  if (![schema, table, column].every((part) => validText(part)))
    throw new Error('invalid identity');
  return { schema, table, column };
}

function key(value: ColumnIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}

function sourceList(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error('invalid source');
  const sources = Array.from(value, (source: MigrationSource) => {
    if (
      !source ||
      typeof source !== 'object' ||
      Array.isArray(source) ||
      !validText(source.path, 512) ||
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

function inventory(
  value: MigrationIdentityColumnInput['before'],
): Map<string, IdentityColumnDefinition> {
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
  const result = new Map<string, IdentityColumnDefinition>();
  for (const entry of value.columns) {
    const id = identity(entry);
    if (!GENERATIONS.has(entry.identity)) throw new Error('invalid identity generation');
    const idKey = key(id);
    if (result.has(idKey)) throw new Error('invalid inventory');
    result.set(idKey, { ...id, identity: entry.identity });
  }
  return result;
}

/** Source references, normalization and completeness must be established by the caller. */
export function compareMigrationIdentityColumns(input: MigrationIdentityColumnInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationIdentityColumnDiagnostic[];
  readonly inconclusive: readonly MigrationIdentityColumnInconclusive[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);

  const diagnostics: MigrationIdentityColumnDiagnostic[] = [];
  const inconclusive: MigrationIdentityColumnInconclusive[] = [];

  for (const [idKey, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const next = after.get(idKey);
    if (!next) continue;
    const column = identity(previous);
    if (previous.identity === 'unknown' || next.identity === 'unknown') {
      inconclusive.push({ code: 'inconclusive', reason: 'unknown-identity-generation', column });
      continue;
    }
    if (previous.identity === next.identity) continue;

    let code: MigrationIdentityColumnDiagnosticCode;
    if (previous.identity === 'none') {
      code = 'identity-generation-added';
    } else if (next.identity === 'none') {
      code = 'identity-generation-lost';
    } else if (next.identity === 'always') {
      code = 'identity-changed-to-always';
    } else {
      code = 'identity-changed-to-by-default';
    }

    diagnostics.push({
      code,
      column,
      before: previous.identity,
      after: next.identity,
      sources,
    });
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
    inconclusive,
  };
}
