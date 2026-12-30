/** Offline comparison of explicit nullability observations on surviving columns. */
import type { ColumnIdentity, MigrationSource } from './migration-column-delta.js';

export type NullabilityObservation = 'nullable' | 'not-null' | 'unknown';

export interface MigrationNullabilityObservation {
  readonly column: ColumnIdentity;
  readonly nullability: NullabilityObservation;
}

export interface MigrationNullabilityRelaxationInput {
  readonly before: { readonly complete: boolean; readonly columns: readonly ColumnIdentity[] };
  readonly after: { readonly complete: boolean; readonly columns: readonly ColumnIdentity[] };
  readonly beforeObservations: readonly MigrationNullabilityObservation[];
  readonly afterObservations: readonly MigrationNullabilityObservation[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationNullabilityRelaxationDiagnostic {
  readonly code: 'not-null-guarantee-lost';
  readonly column: ColumnIdentity;
  readonly beforeNullability: 'not-null';
  readonly afterNullability: 'nullable';
  readonly sources: readonly MigrationSource[];
}

const LIMIT = 10000;
const VERSION = '1.0.0';
const NULLABILITY_STATES = new Set<NullabilityObservation>(['nullable', 'not-null', 'unknown']);

function identity(value: ColumnIdentity): ColumnIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  const { schema, table, column } = value;
  for (const part of [schema, table, column]) {
    if (
      typeof part !== 'string' ||
      !part.trim() ||
      part.length > 256 ||
      [...part].some((character) => {
        const code = character.charCodeAt(0);
        return code < 32 || code === 127;
      })
    )
      throw new Error('invalid identity');
  }
  return { schema, table, column };
}

function key(value: ColumnIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}

function inventory(
  value: MigrationNullabilityRelaxationInput['before'],
): Map<string, ColumnIdentity> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.columns) ||
    value.columns.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const result = new Map<string, ColumnIdentity>();
  for (const entry of value.columns) {
    const column = identity(entry);
    const k = key(column);
    if (result.has(k)) throw new Error('invalid inventory');
    result.set(k, column);
  }
  return result;
}

function observations(
  values: readonly MigrationNullabilityObservation[],
): Map<string, NullabilityObservation> {
  if (!Array.isArray(values) || values.length > LIMIT) throw new Error('invalid observations');
  const result = new Map<string, NullabilityObservation>();
  for (const value of values) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('invalid observation');
    const column = identity(value.column);
    if (!NULLABILITY_STATES.has(value.nullability)) throw new Error('invalid observation');
    const k = key(column);
    if (result.has(k)) throw new Error('conflicting observation');
    result.set(k, value.nullability);
  }
  return result;
}

/** Compares supplied metadata only; performs no SQL execution or I/O. */
export function analyzeMigrationNullabilityRelaxation(input: MigrationNullabilityRelaxationInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationNullabilityRelaxationDiagnostic[];
} {
  if (
    !input ||
    !Array.isArray(input.beforeObservations) ||
    input.beforeObservations.length > LIMIT ||
    !Array.isArray(input.afterObservations) ||
    input.afterObservations.length > LIMIT ||
    !Array.isArray(input.sources) ||
    input.sources.length === 0 ||
    input.sources.length > 100
  )
    throw new Error('invalid input');

  const sources = Array.from(input.sources, (source: MigrationSource) => {
    if (
      !source ||
      typeof source.path !== 'string' ||
      source.path.length > 512 ||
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

  const before = inventory(input.before);
  const after = inventory(input.after);
  const beforeObservations = observations(input.beforeObservations);
  const afterObservations = observations(input.afterObservations);
  const diagnostics: MigrationNullabilityRelaxationDiagnostic[] = [];
  for (const k of [...before.keys()].sort()) {
    if (!after.has(k)) continue;
    const beforeNullability = beforeObservations.get(k);
    const afterNullability = afterObservations.get(k);
    if (beforeNullability !== 'not-null' || afterNullability !== 'nullable') continue;
    diagnostics.push({
      code: 'not-null-guarantee-lost',
      column: { ...before.get(k)! },
      beforeNullability,
      afterNullability,
      sources,
    });
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
