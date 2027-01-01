/** Offline comparison of caller-normalized retained unique and foreign key constraints. */
import type { MigrationSource } from './migration-column-delta.js';

export interface DeferredConstraintDefinition {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly kind: 'unique' | 'foreign-key';
  /** Ordered columns on the constrained table. */
  readonly columns: readonly string[];
  /** Required for foreign keys and describes their referenced column binding. */
  readonly target?: {
    readonly schema: string;
    readonly table: string;
    readonly columns: readonly string[];
  };
  readonly deferrable: boolean;
  readonly initiallyDeferred: boolean;
}

export interface MigrationDeferredConstraintInventory {
  readonly complete: boolean;
  readonly constraints: readonly DeferredConstraintDefinition[];
}

export interface MigrationDeferredConstraintInput {
  readonly before: MigrationDeferredConstraintInventory;
  readonly after: MigrationDeferredConstraintInventory;
  readonly sources: readonly MigrationSource[];
}

type State = Pick<DeferredConstraintDefinition, 'deferrable' | 'initiallyDeferred'>;

export type MigrationDeferredConstraintDiagnostic =
  | {
      readonly code: 'constraint-default-timing-changed';
      readonly constraint: DeferredConstraintDefinition;
      readonly before: State;
      readonly after: State;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'constraint-deferrability-changed';
      readonly constraint: DeferredConstraintDefinition;
      readonly before: State;
      readonly after: State;
      readonly sources: readonly MigrationSource[];
    };

const LIMIT = 10000;
const MAX_COLUMNS = 64;
const VERSION = '1.0.0';

function text(value: unknown, max = 256): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= max &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}

function normalizeSources(value: unknown): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error('invalid sources');
  const result = value.map((source: unknown) => {
    if (
      !source ||
      typeof source !== 'object' ||
      Array.isArray(source) ||
      !text((source as MigrationSource).path, 512) ||
      !/^[A-Za-z0-9_./-]+$/.test((source as MigrationSource).path) ||
      (source as MigrationSource).path
        .split('/')
        .some((part: string) => !part || part === '.' || part === '..') ||
      !Number.isSafeInteger((source as MigrationSource).line) ||
      (source as MigrationSource).line < 1
    )
      throw new Error('invalid source');
    return { path: (source as MigrationSource).path, line: (source as MigrationSource).line };
  });
  result.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let index = 1; index < result.length; index++) {
    if (
      result[index]!.path === result[index - 1]!.path &&
      result[index]!.line === result[index - 1]!.line
    )
      throw new Error('duplicate source');
  }
  return result;
}

function columns(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_COLUMNS)
    throw new Error('invalid constraint columns');
  const result = value.map((column: unknown) => {
    if (!text(column)) throw new Error('invalid constraint column');
    return column;
  });
  if (new Set(result).size !== result.length) throw new Error('duplicate constraint column');
  return result;
}

function normalize(value: unknown): DeferredConstraintDefinition {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid constraint');
  const item = value as Record<string, unknown>;
  if (
    !text(item.schema) ||
    !text(item.table) ||
    !text(item.name) ||
    (item.kind !== 'unique' && item.kind !== 'foreign-key') ||
    typeof item.deferrable !== 'boolean' ||
    typeof item.initiallyDeferred !== 'boolean' ||
    (item.initiallyDeferred && !item.deferrable)
  )
    throw new Error('invalid constraint');
  const binding = columns(item.columns);
  let target: DeferredConstraintDefinition['target'];
  if (item.kind === 'foreign-key') {
    if (!item.target || typeof item.target !== 'object' || Array.isArray(item.target))
      throw new Error('invalid foreign key target');
    const ref = item.target as Record<string, unknown>;
    if (!text(ref.schema) || !text(ref.table)) throw new Error('invalid foreign key target');
    const targetColumns = columns(ref.columns);
    if (targetColumns.length !== binding.length) throw new Error('invalid foreign key binding');
    target = { schema: ref.schema, table: ref.table, columns: targetColumns };
  } else if (item.target !== undefined) {
    throw new Error('unexpected unique constraint target');
  }
  return {
    schema: item.schema,
    table: item.table,
    name: item.name,
    kind: item.kind,
    columns: binding,
    ...(target ? { target } : {}),
    deferrable: item.deferrable,
    initiallyDeferred: item.initiallyDeferred,
  };
}

function identity(item: DeferredConstraintDefinition): string {
  return JSON.stringify([item.schema, item.table, item.name, item.kind]);
}

function binding(item: DeferredConstraintDefinition): string {
  return JSON.stringify([item.columns, item.target ?? null]);
}

function inventory(value: unknown): Map<string, DeferredConstraintDefinition> {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof (value as MigrationDeferredConstraintInventory).complete !== 'boolean' ||
    !Array.isArray((value as MigrationDeferredConstraintInventory).constraints) ||
    (value as MigrationDeferredConstraintInventory).constraints.length > LIMIT
  )
    throw new Error('invalid inventory');
  const result = new Map<string, DeferredConstraintDefinition>();
  for (const raw of (value as MigrationDeferredConstraintInventory).constraints) {
    const item = normalize(raw);
    const key = identity(item);
    if (result.has(key)) throw new Error('duplicate constraint identity');
    result.set(key, item);
  }
  return result;
}

/** Reports timing or capability changes only for retained identities and unchanged bindings. */
export function compareMigrationDeferredConstraints(input: MigrationDeferredConstraintInput): {
  readonly conclusive: boolean;
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationDeferredConstraintDiagnostic[];
} {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const refs = normalizeSources(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  const conclusive = input.before.complete && input.after.complete;
  const diagnostics: MigrationDeferredConstraintDiagnostic[] = [];
  if (conclusive) {
    for (const [key, previous] of [...before].sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    )) {
      const current = after.get(key);
      if (!current || binding(previous) !== binding(current)) continue;
      const beforeState = {
        deferrable: previous.deferrable,
        initiallyDeferred: previous.initiallyDeferred,
      };
      const afterState = {
        deferrable: current.deferrable,
        initiallyDeferred: current.initiallyDeferred,
      };
      if (previous.deferrable !== current.deferrable) {
        diagnostics.push({
          code: 'constraint-deferrability-changed',
          constraint: current,
          before: beforeState,
          after: afterState,
          sources: refs,
        });
      } else if (previous.initiallyDeferred !== current.initiallyDeferred) {
        diagnostics.push({
          code: 'constraint-default-timing-changed',
          constraint: current,
          before: beforeState,
          after: afterState,
          sources: refs,
        });
      }
    }
  }
  return {
    conclusive,
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
