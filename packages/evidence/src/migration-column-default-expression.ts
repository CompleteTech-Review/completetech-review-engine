/** Offline comparison of caller-supplied canonical column default expressions. */
import type {
  ColumnDefinition,
  ColumnIdentity,
  MigrationSource,
} from './migration-column-delta.js';

export type DefaultExpressionKind = 'constant' | 'function' | 'expression' | 'unknown';
export type DefaultExpressionState = 'present' | 'explicit-null' | 'absent' | 'unknown';

export interface MigrationColumnDefaultObservation {
  readonly column: ColumnIdentity;
  readonly defaultState: DefaultExpressionState;
  readonly kind?: DefaultExpressionKind;
  /** Opaque caller-computed canonical identity; raw SQL expressions are never accepted or emitted. */
  readonly canonicalId?: string;
}

export interface MigrationColumnDefaultExpressionInput {
  readonly before: { readonly complete: boolean; readonly columns: readonly ColumnDefinition[] };
  readonly after: { readonly complete: boolean; readonly columns: readonly ColumnDefinition[] };
  readonly beforeObservations: readonly MigrationColumnDefaultObservation[];
  readonly afterObservations: readonly MigrationColumnDefaultObservation[];
  readonly renames: readonly { readonly from: ColumnIdentity; readonly to: ColumnIdentity }[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationColumnDefaultExpressionDiagnostic {
  readonly code: 'default-expression-changed';
  readonly column: ColumnIdentity;
  readonly renamedTo?: ColumnIdentity;
  readonly beforeKind: DefaultExpressionKind;
  readonly afterKind: DefaultExpressionKind;
  readonly beforeCanonicalId: string;
  readonly afterCanonicalId: string;
  readonly sources: readonly MigrationSource[];
}

const LIMIT = 10000;
const CANONICAL_ID_LIMIT = 1024;
const VERSION = '1.0.0';
const DEFAULT_STATES = new Set<DefaultExpressionState>([
  'present',
  'explicit-null',
  'absent',
  'unknown',
]);
const EXPRESSION_KINDS = new Set<DefaultExpressionKind>([
  'constant',
  'function',
  'expression',
  'unknown',
]);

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
  for (const part of [schema, table, column]) {
    if (!boundedText(part, 256)) throw new Error('invalid identity');
  }
  return { schema, table, column };
}

function key(value: ColumnIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}

function inventory(
  value: MigrationColumnDefaultExpressionInput['before'],
): Map<string, ColumnDefinition> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.columns) ||
    value.columns.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const result = new Map<string, ColumnDefinition>();
  for (const entry of value.columns) {
    const id = identity(entry);
    if (typeof entry.nullable !== 'boolean' || result.has(key(id)))
      throw new Error('invalid inventory');
    result.set(key(id), { ...id, nullable: entry.nullable });
  }
  return result;
}

type NormalizedObservation =
  | {
      readonly column: ColumnIdentity;
      readonly defaultState: 'present';
      readonly kind: DefaultExpressionKind;
      readonly canonicalId: string;
    }
  | {
      readonly column: ColumnIdentity;
      readonly defaultState: 'explicit-null' | 'absent' | 'unknown';
    };

function observations(
  values: readonly MigrationColumnDefaultObservation[],
): Map<string, NormalizedObservation> {
  if (!Array.isArray(values) || values.length > LIMIT) throw new Error('invalid observations');
  const result = new Map<string, NormalizedObservation>();
  for (const value of values) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('invalid observation');
    const column = identity(value.column);
    if (!DEFAULT_STATES.has(value.defaultState)) throw new Error('invalid observation');
    const k = key(column);
    if (result.has(k)) throw new Error('conflicting observation');

    if (value.defaultState === 'present') {
      if (
        !value.kind ||
        !EXPRESSION_KINDS.has(value.kind) ||
        !boundedText(value.canonicalId, CANONICAL_ID_LIMIT)
      )
        throw new Error('invalid observation');
      result.set(k, {
        column,
        defaultState: 'present',
        kind: value.kind,
        canonicalId: value.canonicalId,
      });
    } else {
      if (value.kind !== undefined || value.canonicalId !== undefined)
        throw new Error('invalid observation');
      result.set(k, {
        column,
        defaultState: value.defaultState,
      });
    }
  }
  return result;
}

/** Compares caller-supplied canonical default identities only; performs no SQL parsing or I/O. */
export function analyzeMigrationColumnDefaultExpression(
  input: MigrationColumnDefaultExpressionInput,
): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationColumnDefaultExpressionDiagnostic[];
} {
  if (
    !input ||
    !Array.isArray(input.renames) ||
    input.renames.length > LIMIT ||
    !Array.isArray(input.sources) ||
    input.sources.length === 0 ||
    input.sources.length > 100
  )
    throw new Error('invalid input');

  const sources = Array.from(input.sources, (source: MigrationSource) => {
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

  const before = inventory(input.before);
  const after = inventory(input.after);
  const beforeObservations = observations(input.beforeObservations);
  const afterObservations = observations(input.afterObservations);
  const renames = new Map<string, ColumnIdentity>();
  const targets = new Set<string>();
  for (const rename of input.renames) {
    if (!rename) throw new Error('invalid rename');
    const from = identity(rename.from);
    const to = identity(rename.to);
    const a = key(from);
    const b = key(to);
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
  for (const [k] of before) {
    if (!renames.has(k) && after.has(k) && targets.has(k)) throw new Error('conflicting rename');
  }

  const diagnostics: MigrationColumnDefaultExpressionDiagnostic[] = [];
  for (const [k, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const renamedTo = renames.get(k);
    const nextKey = renamedTo ? key(renamedTo) : k;
    const next = after.get(nextKey);
    if (!next) continue;

    const priorObservation = beforeObservations.get(k);
    const nextObservation = afterObservations.get(nextKey);
    if (priorObservation?.defaultState !== 'present' || nextObservation?.defaultState !== 'present')
      continue;

    if (
      priorObservation.kind === nextObservation.kind &&
      priorObservation.canonicalId === nextObservation.canonicalId
    )
      continue;

    diagnostics.push({
      code: 'default-expression-changed',
      column: identity(previous),
      ...(renamedTo ? { renamedTo: identity(renamedTo) } : {}),
      beforeKind: priorObservation.kind,
      afterKind: nextObservation.kind,
      beforeCanonicalId: priorObservation.canonicalId,
      afterCanonicalId: nextObservation.canonicalId,
      sources: sources.map((source) => ({ path: source.path, line: source.line })),
    });
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
