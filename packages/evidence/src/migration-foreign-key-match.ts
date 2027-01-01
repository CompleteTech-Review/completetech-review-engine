/** Offline comparison of declared MATCH semantics on composite foreign keys. */
import type {
  ForeignKeyDefinition,
  MigrationForeignKeySource,
} from './migration-foreign-key-delta.js';

export type ForeignKeyMatchMode = 'SIMPLE' | 'FULL';

export type ColumnNullabilitySummary = 'mixed' | 'all-nullable' | 'all-not-null' | 'unknown';

export interface ForeignKeyMatchDefinition extends ForeignKeyDefinition {
  /** Explicitly declared MATCH mode; omit or pass undefined when metadata is missing. */
  readonly match?: ForeignKeyMatchMode | undefined;
  /** Optional per-column nullability flags aligned with `sourceColumns`. */
  readonly sourceColumnNullable?: readonly boolean[] | undefined;
}

export interface MigrationForeignKeyMatchInventory {
  readonly complete: boolean;
  readonly foreignKeys: readonly ForeignKeyMatchDefinition[];
}

export interface MigrationForeignKeyMatchInput {
  readonly before: MigrationForeignKeyMatchInventory;
  readonly after: MigrationForeignKeyMatchInventory;
  readonly sources: readonly MigrationForeignKeySource[];
}

export type ForeignKeyMatchDiagnosticCode =
  'foreign-key-match-tightened-simple-to-full' | 'foreign-key-match-loosened-full-to-simple';

export interface ForeignKeyMatchDiagnostic {
  readonly code: ForeignKeyMatchDiagnosticCode;
  readonly foreignKey: ForeignKeyDefinition;
  readonly before: ForeignKeyMatchMode;
  readonly after: ForeignKeyMatchMode;
  readonly beforeNullability: ColumnNullabilitySummary;
  readonly afterNullability: ColumnNullabilitySummary;
  readonly sources: readonly MigrationForeignKeySource[];
}

export interface MigrationForeignKeyMatchResult {
  readonly conclusive: boolean;
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly ForeignKeyMatchDiagnostic[];
}

const LIMIT = 10000;
const MAX_COLUMNS = 64;
const MAX_SOURCES = 100;
const MAX_DIAGNOSTICS = 10000;
const VERSION = '1.0.0';
const MATCH_MODES = new Set<ForeignKeyMatchMode>(['SIMPLE', 'FULL']);

interface NormalizedEntry {
  readonly foreignKey: ForeignKeyDefinition;
  readonly match: ForeignKeyMatchMode | undefined;
  readonly nullability: ColumnNullabilitySummary;
}

function part(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 256 ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  )
    throw new Error('invalid foreign key');
  return value;
}

function qualifiedTable(value: ForeignKeyDefinition['source']) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid foreign key');
  return { schema: part(value.schema), table: part(value.table) };
}

function validateMatchMode(value: unknown): ForeignKeyMatchMode | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !MATCH_MODES.has(value as ForeignKeyMatchMode))
    throw new Error('invalid match mode');
  return value as ForeignKeyMatchMode;
}

function classifyNullability(value: unknown, expectedLength: number): ColumnNullabilitySummary {
  if (value === undefined) return 'unknown';
  if (!Array.isArray(value) || value.length !== expectedLength)
    throw new Error('invalid nullability');
  let sawNull = false;
  let sawNotNull = false;
  for (let i = 0; i < value.length; i++) {
    if (!(i in value) || typeof value[i] !== 'boolean') throw new Error('invalid nullability');
    if (value[i]) sawNull = true;
    else sawNotNull = true;
  }
  if (sawNull && sawNotNull) return 'mixed';
  return sawNull ? 'all-nullable' : 'all-not-null';
}

function normalizeEntry(value: ForeignKeyMatchDefinition): NormalizedEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid foreign key');
  const name = part(value.name);
  const source = qualifiedTable(value.source);
  const target = qualifiedTable(value.target);
  if (
    !Array.isArray(value.sourceColumns) ||
    !Array.isArray(value.targetColumns) ||
    value.sourceColumns.length === 0 ||
    value.sourceColumns.length > MAX_COLUMNS ||
    value.sourceColumns.length !== value.targetColumns.length
  )
    throw new Error('invalid foreign key columns');
  const seenSource = new Set<string>();
  const seenTarget = new Set<string>();
  const sourceColumns: string[] = [];
  const targetColumns: string[] = [];
  for (let i = 0; i < value.sourceColumns.length; i++) {
    if (!(i in value.sourceColumns) || !(i in value.targetColumns))
      throw new Error('invalid foreign key');
    const sourceColumn = part(value.sourceColumns[i]);
    const targetColumn = part(value.targetColumns[i]);
    if (seenSource.has(sourceColumn) || seenTarget.has(targetColumn))
      throw new Error('duplicate foreign key column');
    seenSource.add(sourceColumn);
    seenTarget.add(targetColumn);
    sourceColumns.push(sourceColumn);
    targetColumns.push(targetColumn);
  }
  const match = validateMatchMode(value.match);
  const nullability = classifyNullability(value.sourceColumnNullable, sourceColumns.length);
  return {
    foreignKey: { name, source, target, sourceColumns, targetColumns },
    match,
    nullability,
  };
}

function relationshipKey(value: ForeignKeyDefinition): string {
  return JSON.stringify([
    value.source.schema,
    value.source.table,
    value.target.schema,
    value.target.table,
    value.sourceColumns
      .map((source, index) => [source, value.targetColumns[index]])
      .sort(([aSource, aTarget], [bSource, bTarget]) =>
        aSource! < bSource!
          ? -1
          : aSource! > bSource!
            ? 1
            : aTarget! < bTarget!
              ? -1
              : aTarget! > bTarget!
                ? 1
                : 0,
      ),
  ]);
}

function validateSources(value: unknown): readonly MigrationForeignKeySource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SOURCES)
    throw new Error('invalid input');
  const sources: MigrationForeignKeySource[] = [];
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) throw new Error('invalid source');
    const source = value[i] as MigrationForeignKeySource;
    if (
      !source ||
      typeof source.path !== 'string' ||
      source.path.length > 512 ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((segment) => !segment || segment === '.' || segment === '..') ||
      !Number.isSafeInteger(source.line) ||
      source.line < 1
    )
      throw new Error('invalid source');
    sources.push({ path: source.path, line: source.line });
  }
  sources.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line)
      throw new Error('invalid source');
  }
  return sources;
}

function inventory(value: MigrationForeignKeyMatchInventory): Map<string, NormalizedEntry> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.foreignKeys) ||
    value.foreignKeys.length > LIMIT
  )
    throw new Error('invalid inventory');
  const result = new Map<string, NormalizedEntry>();
  for (let i = 0; i < value.foreignKeys.length; i++) {
    if (!(i in value.foreignKeys)) throw new Error('invalid foreign key');
    const entry = normalizeEntry(value.foreignKeys[i]!);
    const key = relationshipKey(entry.foreignKey);
    if (result.has(key)) throw new Error('duplicate foreign key relationship');
    result.set(key, entry);
  }
  return result;
}

/** Input locations, match modes, nullability flags, and inventory completeness must be established by the caller. */
export function compareMigrationForeignKeyMatch(
  input: MigrationForeignKeyMatchInput,
): MigrationForeignKeyMatchResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const sources = validateSources(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  let conclusive = input.before.complete && input.after.complete;
  const diagnostics: ForeignKeyMatchDiagnostic[] = [];
  if (conclusive) {
    for (const [key, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (previous.foreignKey.sourceColumns.length < 2) continue;
      const next = after.get(key);
      if (!next) continue;
      if (previous.match === undefined || next.match === undefined) {
        conclusive = false;
        continue;
      }
      if (previous.match === next.match) continue;
      const code: ForeignKeyMatchDiagnosticCode =
        previous.match === 'SIMPLE'
          ? 'foreign-key-match-tightened-simple-to-full'
          : 'foreign-key-match-loosened-full-to-simple';
      diagnostics.push({
        code,
        foreignKey: previous.foreignKey,
        before: previous.match,
        after: next.match,
        beforeNullability: previous.nullability,
        afterNullability: next.nullability,
        sources,
      });
      if (diagnostics.length > MAX_DIAGNOSTICS) throw new Error('output limit exceeded');
    }
  }
  return {
    conclusive,
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
