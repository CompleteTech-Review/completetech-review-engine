/** Offline comparison of caller-decoded, complete foreign key inventories. */
export interface ForeignKeyDefinition {
  readonly name: string;
  readonly source: { readonly schema: string; readonly table: string };
  readonly target: { readonly schema: string; readonly table: string };
  readonly sourceColumns: readonly string[];
  readonly targetColumns: readonly string[];
}
export interface MigrationForeignKeyInput {
  readonly before: {
    readonly complete: boolean;
    readonly foreignKeys: readonly ForeignKeyDefinition[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly foreignKeys: readonly ForeignKeyDefinition[];
  };
  readonly sources: readonly MigrationForeignKeySource[];
}
export interface MigrationForeignKeySource {
  readonly path: string;
  readonly line: number;
}
export interface RemovedForeignKeyDiagnostic {
  readonly code: 'removed-foreign-key';
  readonly foreignKey: ForeignKeyDefinition;
  readonly sources: readonly MigrationForeignKeySource[];
}

const LIMIT = 10000;
const VERSION = '1.0.0';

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

function identity(value: ForeignKeyDefinition): ForeignKeyDefinition {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid foreign key');
  const name = part(value.name);
  const source = qualifiedTable(value.source);
  const target = qualifiedTable(value.target);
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
  const columns = value.sourceColumns.map((column, index) => {
    const sourceColumn = part(column);
    const targetColumn = part(value.targetColumns[index]);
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
    sourceColumns: columns.map(({ source }) => source),
    targetColumns: columns.map(({ target }) => target),
  };
}

function key(value: ForeignKeyDefinition): string {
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

function inventory(value: MigrationForeignKeyInput['before']): Map<string, ForeignKeyDefinition> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.foreignKeys) ||
    value.foreignKeys.length > LIMIT
  )
    throw new Error('invalid inventory');
  const result = new Map<string, ForeignKeyDefinition>();
  for (const entry of value.foreignKeys) {
    const foreignKey = identity(entry);
    const k = key(foreignKey);
    if (result.has(k)) throw new Error('duplicate foreign key relationship');
    result.set(k, foreignKey);
  }
  return result;
}

/** Input locations and decoded inventory completeness must be established by the caller. */
export function compareMigrationForeignKeys(input: MigrationForeignKeyInput): {
  readonly conclusive: boolean;
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly RemovedForeignKeyDiagnostic[];
} {
  if (
    !input ||
    !Array.isArray(input.sources) ||
    input.sources.length === 0 ||
    input.sources.length > 100
  )
    throw new Error('invalid input');
  const sources = input.sources
    .map((source) => {
      if (
        !source ||
        typeof source.path !== 'string' ||
        source.path.length > 512 ||
        !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
        source.path
          .split('/')
          .some((segment: string) => !segment || segment === '.' || segment === '..') ||
        !Number.isSafeInteger(source.line) ||
        source.line < 1
      )
        throw new Error('invalid source');
      return { path: source.path, line: source.line };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line)
      throw new Error('invalid source');
  }
  const before = inventory(input.before);
  const after = inventory(input.after);
  const conclusive = input.before.complete && input.after.complete;
  const diagnostics: RemovedForeignKeyDiagnostic[] = [];
  if (conclusive) {
    for (const [k, foreignKey] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (!after.has(k)) diagnostics.push({ code: 'removed-foreign-key', foreignKey, sources });
    }
  }
  return {
    conclusive,
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
