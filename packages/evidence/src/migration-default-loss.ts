/** Offline comparison of caller-normalized defaults on required columns. */
import type {
  ColumnDefinition,
  ColumnIdentity,
  MigrationSource,
} from './migration-column-delta.js';

export type DefaultObservation = 'present' | 'absent' | 'unknown';
export type GenerationObservation = 'ordinary' | 'generated' | 'identity' | 'unknown';

export interface MigrationDefaultObservation {
  readonly column: ColumnIdentity;
  readonly defaultState: DefaultObservation;
  readonly generation: GenerationObservation;
}

export interface MigrationDefaultLossInput {
  readonly before: { readonly complete: boolean; readonly columns: readonly ColumnDefinition[] };
  readonly after: { readonly complete: boolean; readonly columns: readonly ColumnDefinition[] };
  readonly beforeObservations: readonly MigrationDefaultObservation[];
  readonly afterObservations: readonly MigrationDefaultObservation[];
  readonly renames: readonly { readonly from: ColumnIdentity; readonly to: ColumnIdentity }[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationDefaultLossDiagnostic {
  readonly code: 'default-lost' | 'default-loss-inconclusive';
  readonly column: ColumnIdentity;
  readonly renamedTo?: ColumnIdentity;
  readonly beforeDefault: DefaultObservation;
  readonly afterDefault: DefaultObservation;
  readonly sources: readonly MigrationSource[];
}

const LIMIT = 10000;
const VERSION = '1.0.0';
const DEFAULT_STATES = new Set<DefaultObservation>(['present', 'absent', 'unknown']);
const GENERATION_STATES = new Set<GenerationObservation>([
  'ordinary',
  'generated',
  'identity',
  'unknown',
]);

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

function inventory(value: MigrationDefaultLossInput['before']): Map<string, ColumnDefinition> {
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

function observations(
  values: readonly MigrationDefaultObservation[],
): Map<string, MigrationDefaultObservation> {
  if (!Array.isArray(values) || values.length > LIMIT) throw new Error('invalid observations');
  const result = new Map<string, MigrationDefaultObservation>();
  for (const value of values) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('invalid observation');
    const column = identity(value.column);
    if (!DEFAULT_STATES.has(value.defaultState) || !GENERATION_STATES.has(value.generation))
      throw new Error('invalid observation');
    const k = key(column);
    if (result.has(k)) throw new Error('conflicting observation');
    result.set(k, { column, defaultState: value.defaultState, generation: value.generation });
  }
  return result;
}

/** Compares supplied metadata only; performs no SQL or I/O. */
export function analyzeMigrationDefaultLoss(input: MigrationDefaultLossInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationDefaultLossDiagnostic[];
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

  const diagnostics: MigrationDefaultLossDiagnostic[] = [];
  for (const [k, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const renamedTo = renames.get(k);
    const nextKey = renamedTo ? key(renamedTo) : k;
    const next = after.get(nextKey);
    if (!next || previous.nullable || next.nullable) continue;

    const priorObservation = beforeObservations.get(k);
    const nextObservation = afterObservations.get(nextKey);
    if (priorObservation?.generation !== 'ordinary' || nextObservation?.generation !== 'ordinary')
      continue;
    const beforeDefault = priorObservation.defaultState;
    const afterDefault = nextObservation.defaultState;
    if (beforeDefault !== 'present') continue;
    if (afterDefault === 'present') continue;
    diagnostics.push({
      code: afterDefault === 'absent' ? 'default-lost' : 'default-loss-inconclusive',
      column: identity(previous),
      ...(renamedTo ? { renamedTo } : {}),
      beforeDefault,
      afterDefault,
      sources,
    });
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
