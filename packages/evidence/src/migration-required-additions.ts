/** Offline check for non-nullable column additions on existing tables. */
import type {
  ColumnDefinition,
  ColumnIdentity,
  MigrationSource,
} from './migration-column-delta.js';

export type SafeguardObservation = 'present' | 'absent' | 'unknown';

export interface AdditionSafeguardObservation {
  readonly column: ColumnIdentity;
  readonly hasDefault: SafeguardObservation;
  readonly hasBackfill: SafeguardObservation;
}

export interface MigrationRequiredAdditionsInput {
  readonly before: { readonly complete: boolean; readonly columns: readonly ColumnDefinition[] };
  readonly after: { readonly complete: boolean; readonly columns: readonly ColumnDefinition[] };
  readonly renames: readonly { readonly from: ColumnIdentity; readonly to: ColumnIdentity }[];
  readonly observations: readonly AdditionSafeguardObservation[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationRequiredAdditionDiagnostic {
  readonly code: 'required-column-without-safeguard' | 'required-column-inconclusive';
  readonly column: ColumnIdentity;
  readonly hasDefault: SafeguardObservation;
  readonly hasBackfill: SafeguardObservation;
  readonly sources: readonly MigrationSource[];
}

const LIMIT = 10000;
const VERSION = '1.0.0';
const VALID_OBSERVATIONS = new Set<SafeguardObservation>(['present', 'absent', 'unknown']);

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

function tableKey(value: ColumnIdentity): string {
  return JSON.stringify([value.schema, value.table]);
}

function inventory(
  value: MigrationRequiredAdditionsInput['before'],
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

function validateObservation(value: unknown): value is SafeguardObservation {
  return typeof value === 'string' && VALID_OBSERVATIONS.has(value as SafeguardObservation);
}

/**
 * Evaluates added non-nullable columns on existing tables using caller-supplied
 * complete schema inventories, explicit renames and independent safeguard
 * observations. Performs no SQL execution or I/O and does not claim a migration
 * will fail.
 */
export function analyzeRequiredColumnAdditions(input: MigrationRequiredAdditionsInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationRequiredAdditionDiagnostic[];
} {
  if (
    !input ||
    !Array.isArray(input.renames) ||
    input.renames.length > LIMIT ||
    !Array.isArray(input.observations) ||
    input.observations.length > LIMIT ||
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

  const observations = new Map<
    string,
    { hasDefault: SafeguardObservation; hasBackfill: SafeguardObservation }
  >();
  for (const entry of input.observations) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error('invalid observation');
    const column = identity(entry.column);
    if (!validateObservation(entry.hasDefault) || !validateObservation(entry.hasBackfill))
      throw new Error('invalid observation');
    const k = key(column);
    if (observations.has(k)) throw new Error('conflicting observation');
    observations.set(k, { hasDefault: entry.hasDefault, hasBackfill: entry.hasBackfill });
  }

  const existingTables = new Set<string>();
  for (const previous of before.values()) {
    existingTables.add(tableKey(previous));
  }

  const diagnostics: MigrationRequiredAdditionDiagnostic[] = [];
  for (const [k, next] of [...after].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!existingTables.has(tableKey(next))) continue;
    const isExisting = targets.has(k) || (before.has(k) && !renames.has(k));
    if (isExisting) continue;
    if (next.nullable) continue;

    const observation = observations.get(k) ?? { hasDefault: 'unknown', hasBackfill: 'unknown' };
    if (observation.hasDefault === 'present' || observation.hasBackfill === 'present') continue;

    const code =
      observation.hasDefault === 'absent' && observation.hasBackfill === 'absent'
        ? 'required-column-without-safeguard'
        : 'required-column-inconclusive';

    diagnostics.push({
      code,
      column: identity(next),
      hasDefault: observation.hasDefault,
      hasBackfill: observation.hasBackfill,
      sources,
    });
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
