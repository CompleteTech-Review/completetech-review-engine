/** Offline comparison of normalized ordered column pairings for retained foreign keys. */
export interface ForeignKeyColumnOrderDefinition {
  readonly schema: string;
  readonly table: string;
  readonly constraint: string;
  readonly columns: readonly string[];
  readonly referencedSchema: string;
  readonly referencedTable: string;
  readonly referencedColumns: readonly string[];
}

export interface MigrationSource {
  readonly path: string;
  readonly line: number;
}

export interface MigrationForeignKeyColumnOrderInput {
  readonly before: {
    readonly complete: boolean;
    readonly foreignKeys: readonly ForeignKeyColumnOrderDefinition[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly foreignKeys: readonly ForeignKeyColumnOrderDefinition[];
  };
  readonly sources: readonly MigrationSource[];
}

export interface ForeignKeyColumnPair {
  readonly column: string;
  readonly referencedColumn: string;
}

export type MigrationForeignKeyColumnOrderDiagnostic =
  | {
      readonly code: 'changed-foreign-key-column-pairing';
      readonly foreignKey: {
        readonly schema: string;
        readonly table: string;
        readonly constraint: string;
      };
      readonly before: readonly ForeignKeyColumnPair[];
      readonly after: readonly ForeignKeyColumnPair[];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'foreign-key-column-order-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'foreign-key-column-order-inconclusive';
      readonly side: 'before' | 'after' | 'both';
      readonly reason: 'ambiguous-identity';
      readonly foreignKey: {
        readonly schema: string;
        readonly table: string;
        readonly constraint: string;
      };
      readonly sources: readonly MigrationSource[];
    };

const LIMIT = 10000;
const MAX_COLUMNS = 64;
const VERSION = '1.0.0';

type Identity = Pick<ForeignKeyColumnOrderDefinition, 'schema' | 'table' | 'constraint'>;
interface NormalizedForeignKey extends ForeignKeyColumnOrderDefinition {
  readonly identity: Identity;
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

function identityKey(value: Identity): string {
  return JSON.stringify([value.schema, value.table, value.constraint]);
}

function normalize(value: unknown): NormalizedForeignKey {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid foreign key');
  const entry = value as ForeignKeyColumnOrderDefinition;
  const identity = {
    schema: part(entry.schema),
    table: part(entry.table),
    constraint: part(entry.constraint),
  };
  const referencedSchema = part(entry.referencedSchema);
  const referencedTable = part(entry.referencedTable);
  if (
    !Array.isArray(entry.columns) ||
    !Array.isArray(entry.referencedColumns) ||
    entry.columns.length === 0 ||
    entry.columns.length > MAX_COLUMNS ||
    entry.columns.length !== entry.referencedColumns.length
  )
    throw new Error('invalid foreign key columns');
  const columns = entry.columns.map(part);
  const referencedColumns = entry.referencedColumns.map(part);
  if (
    new Set(columns).size !== columns.length ||
    new Set(referencedColumns).size !== referencedColumns.length
  )
    throw new Error('invalid foreign key columns');
  return { ...identity, identity, referencedSchema, referencedTable, columns, referencedColumns };
}

function readInventory(value: MigrationForeignKeyColumnOrderInput['before']): {
  readonly complete: boolean;
  readonly byIdentity: ReadonlyMap<string, NormalizedForeignKey>;
  readonly ambiguous: ReadonlySet<string>;
} {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.foreignKeys) ||
    value.foreignKeys.length > LIMIT
  )
    throw new Error('invalid inventory');
  const byIdentity = new Map<string, NormalizedForeignKey>();
  const ambiguous = new Set<string>();
  for (const raw of value.foreignKeys) {
    const entry = normalize(raw);
    const key = identityKey(entry.identity);
    if (byIdentity.has(key) || ambiguous.has(key)) {
      byIdentity.delete(key);
      ambiguous.add(key);
    } else {
      byIdentity.set(key, entry);
    }
  }
  return { complete: value.complete, byIdentity, ambiguous };
}

function sourcesFrom(value: unknown): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error('invalid input');
  const sources = value
    .map((source: MigrationSource) => {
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
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line)
      throw new Error('invalid source');
  }
  return sources;
}

function pairs(value: NormalizedForeignKey): readonly ForeignKeyColumnPair[] {
  return value.columns.map((column, index) => ({
    column,
    referencedColumn: value.referencedColumns[index]!,
  }));
}

function mappingKey(value: NormalizedForeignKey): string {
  return JSON.stringify(
    pairs(value)
      .map(({ column, referencedColumn }) => [column, referencedColumn])
      .sort(([a], [b]) => (a! < b! ? -1 : a! > b! ? 1 : 0)),
  );
}

/** Migration sources and inventory completeness must be established by the caller. */
export function compareMigrationForeignKeyColumnOrder(input: MigrationForeignKeyColumnOrderInput): {
  readonly conclusive: boolean;
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationForeignKeyColumnOrderDiagnostic[];
} {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const sources = sourcesFrom(input.sources);
  const before = readInventory(input.before);
  const after = readInventory(input.after);
  const diagnostics: MigrationForeignKeyColumnOrderDiagnostic[] = [];
  const complete = before.complete && after.complete;
  if (!complete) {
    diagnostics.push({
      code: 'foreign-key-column-order-inventory-incomplete',
      side: !before.complete && !after.complete ? 'both' : !before.complete ? 'before' : 'after',
      sources,
    });
  } else {
    const ambiguous = new Set([...before.ambiguous, ...after.ambiguous]);
    for (const key of [...ambiguous].sort()) {
      const entry = before.byIdentity.get(key) ?? after.byIdentity.get(key);
      const identity =
        entry?.identity ??
        (() => {
          const [schema, table, constraint] = JSON.parse(key) as [string, string, string];
          return { schema, table, constraint };
        })();
      diagnostics.push({
        code: 'foreign-key-column-order-inconclusive',
        side: before.ambiguous.has(key) ? (after.ambiguous.has(key) ? 'both' : 'before') : 'after',
        reason: 'ambiguous-identity',
        foreignKey: identity,
        sources,
      });
    }
    for (const [key, previous] of [...before.byIdentity].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      if (ambiguous.has(key)) continue;
      const next = after.byIdentity.get(key);
      if (
        !next ||
        previous.referencedSchema !== next.referencedSchema ||
        previous.referencedTable !== next.referencedTable
      )
        continue;
      if (mappingKey(previous) !== mappingKey(next)) {
        diagnostics.push({
          code: 'changed-foreign-key-column-pairing',
          foreignKey: previous.identity,
          before: pairs(previous),
          after: pairs(next),
          sources,
        });
      }
    }
  }
  return {
    conclusive: complete && before.ambiguous.size === 0 && after.ambiguous.size === 0,
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
