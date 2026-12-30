/** Offline detection of foreign keys redirected to a different target relation or column mapping. */
import type {
  ForeignKeyDefinition,
  MigrationForeignKeySource,
} from './migration-foreign-key-delta.js';

export interface QualifiedTable {
  readonly schema: string;
  readonly table: string;
}

export interface ForeignKeyIdentity {
  readonly source: QualifiedTable;
  readonly name: string;
}

export interface ForeignKeyRename {
  readonly from: ForeignKeyIdentity;
  readonly to: ForeignKeyIdentity;
}

export interface MigrationForeignKeyTargetInventory {
  readonly complete: boolean;
  readonly foreignKeys: readonly ForeignKeyDefinition[];
}

export interface MigrationForeignKeyTargetInput {
  readonly before: MigrationForeignKeyTargetInventory;
  readonly after: MigrationForeignKeyTargetInventory;
  readonly renames: readonly ForeignKeyRename[];
  readonly sources: readonly MigrationForeignKeySource[];
}

export interface RedirectedForeignKeyDiagnostic {
  readonly code: 'redirected-foreign-key';
  readonly before: ForeignKeyDefinition;
  readonly after: ForeignKeyDefinition;
  readonly renamedTo?: ForeignKeyIdentity;
  readonly targetChanged: boolean;
  readonly mappingChanged: boolean;
  readonly sources: readonly MigrationForeignKeySource[];
}

export interface MigrationForeignKeyTargetResult {
  readonly conclusive: boolean;
  readonly uncertainty?: 'incomplete-inventory';
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly RedirectedForeignKeyDiagnostic[];
}

const LIMIT = 10000;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_SOURCES = 100;
const MAX_SOURCE_PATH_LENGTH = 512;
const VERSION = '1.0.0';

function part(value: unknown, errorMessage: string): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > MAX_IDENTIFIER_LENGTH ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  )
    throw new Error(errorMessage);
  return value;
}

function qualifiedTable(value: QualifiedTable, errorMessage: string): QualifiedTable {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(errorMessage);
  return { schema: part(value.schema, errorMessage), table: part(value.table, errorMessage) };
}

function constraintIdentity(value: ForeignKeyIdentity): ForeignKeyIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid rename');
  return {
    source: qualifiedTable(value.source, 'invalid rename'),
    name: part(value.name, 'invalid rename'),
  };
}

function identityKey(value: ForeignKeyIdentity): string {
  return JSON.stringify([value.source.schema, value.source.table, value.name]);
}

function foreignKey(value: ForeignKeyDefinition): ForeignKeyDefinition {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid foreign key');
  const name = part(value.name, 'invalid foreign key');
  const source = qualifiedTable(value.source, 'invalid foreign key');
  const target = qualifiedTable(value.target, 'invalid foreign key');
  if (
    !Array.isArray(value.sourceColumns) ||
    !Array.isArray(value.targetColumns) ||
    value.sourceColumns.length === 0 ||
    value.sourceColumns.length > LIMIT ||
    value.sourceColumns.length !== value.targetColumns.length
  )
    throw new Error('invalid foreign key columns');
  const seenSource = new Set<string>();
  const seenTarget = new Set<string>();
  const columns = Array.from(value.sourceColumns, (column, index) => {
    const sourceColumn = part(column, 'invalid foreign key');
    const targetColumn = part(value.targetColumns[index], 'invalid foreign key');
    if (seenSource.has(sourceColumn) || seenTarget.has(targetColumn))
      throw new Error('duplicate foreign key column');
    seenSource.add(sourceColumn);
    seenTarget.add(targetColumn);
    return { source: sourceColumn, target: targetColumn };
  });
  return {
    name,
    source,
    target,
    sourceColumns: columns.map(({ source: column }) => column),
    targetColumns: columns.map(({ target: column }) => column),
  };
}

function pairsKey(value: ForeignKeyDefinition): string {
  return JSON.stringify(
    value.sourceColumns
      .map((sourceColumn, index) => [sourceColumn, value.targetColumns[index]])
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
  );
}

function inventory(value: MigrationForeignKeyTargetInventory): Map<string, ForeignKeyDefinition> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.foreignKeys) ||
    value.foreignKeys.length > LIMIT
  )
    throw new Error('invalid inventory');
  const result = new Map<string, ForeignKeyDefinition>();
  for (let i = 0; i < value.foreignKeys.length; i++) {
    if (!Object.hasOwn(value.foreignKeys, i)) throw new Error('invalid foreign key');
    const entry = foreignKey(value.foreignKeys[i]!);
    const key = identityKey({ source: entry.source, name: entry.name });
    if (result.has(key)) throw new Error('duplicate foreign key identity');
    result.set(key, entry);
  }
  return result;
}

/**
 * Compares caller-decoded foreign key inventories using stable source constraint identity
 * `(source.schema, source.table, name)` and trusted rename mappings.
 * Ignores actions, validation status, and performs no SQL parsing or database I/O.
 */
export function compareMigrationForeignKeyTargets(
  input: MigrationForeignKeyTargetInput,
): MigrationForeignKeyTargetResult {
  if (
    !input ||
    !Array.isArray(input.renames) ||
    input.renames.length > LIMIT ||
    !Array.isArray(input.sources) ||
    input.sources.length === 0 ||
    input.sources.length > MAX_SOURCES
  )
    throw new Error('invalid input');

  const sources = Array.from(input.sources, (source) => {
    if (
      !source ||
      typeof source.path !== 'string' ||
      source.path.length > MAX_SOURCE_PATH_LENGTH ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path
        .split('/')
        .some((segment: string) => !segment || segment === '.' || segment === '..') ||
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
  const renames = new Map<string, ForeignKeyIdentity>();
  const renameTargets = new Set<string>();
  const conclusive = input.before.complete && input.after.complete;

  for (let i = 0; i < input.renames.length; i++) {
    if (!Object.hasOwn(input.renames, i)) throw new Error('invalid rename');
    const rename = input.renames[i];
    if (!rename || typeof rename !== 'object' || Array.isArray(rename))
      throw new Error('invalid rename');
    const from = constraintIdentity(rename.from);
    const to = constraintIdentity(rename.to);
    const fromKey = identityKey(from);
    const toKey = identityKey(to);
    if (fromKey === toKey || renames.has(fromKey) || renameTargets.has(toKey))
      throw new Error('ambiguous rename mapping');
    if (conclusive && (!before.has(fromKey) || !after.has(toKey)))
      throw new Error('missing rename endpoint');
    renames.set(fromKey, to);
    renameTargets.add(toKey);
  }

  if (!conclusive) {
    return {
      conclusive: false,
      uncertainty: 'incomplete-inventory',
      provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    };
  }

  for (const [beforeKey] of before) {
    if (!renames.has(beforeKey) && after.has(beforeKey) && renameTargets.has(beforeKey))
      throw new Error('ambiguous rename mapping');
  }

  const diagnostics: RedirectedForeignKeyDiagnostic[] = [];
  for (const [beforeKey, previous] of [...before].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const renamedTo = renames.get(beforeKey);
    const expectedKey = renamedTo ? identityKey(renamedTo) : beforeKey;
    const next = after.get(expectedKey);
    if (!next) continue;

    const targetChanged =
      previous.target.schema !== next.target.schema || previous.target.table !== next.target.table;
    const mappingChanged = pairsKey(previous) !== pairsKey(next);
    if (targetChanged || mappingChanged) {
      diagnostics.push({
        code: 'redirected-foreign-key',
        before: previous,
        after: next,
        ...(renamedTo ? { renamedTo } : {}),
        targetChanged,
        mappingChanged,
        sources,
      });
    }
  }

  return {
    conclusive: true,
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
