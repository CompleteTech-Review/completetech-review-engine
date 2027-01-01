/** Offline detection of new restrictive references on a retained cascade delete path. */
export type ImmediateDeleteAction = 'NO ACTION' | 'RESTRICT' | 'CASCADE';

export interface QualifiedTable {
  readonly schema: string;
  readonly table: string;
}

export interface MigrationSource {
  readonly path: string;
  readonly line: number;
}

export interface ForeignKeyDefinition {
  readonly name: string;
  readonly source: QualifiedTable;
  readonly target: QualifiedTable;
  readonly sourceColumns: readonly string[];
  readonly targetColumns: readonly string[];
  readonly onDelete: ImmediateDeleteAction;
  readonly sources: readonly MigrationSource[];
}

export interface MigrationForeignKeyDeleteBlockInput {
  readonly roots: readonly QualifiedTable[];
  readonly before: {
    readonly complete: boolean;
    readonly foreignKeys: readonly ForeignKeyDefinition[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly foreignKeys: readonly ForeignKeyDefinition[];
  };
}

export interface CascadeLink {
  readonly source: QualifiedTable;
  readonly target: QualifiedTable;
  readonly constraint: string;
  readonly sources: readonly MigrationSource[];
}

export interface RestrictiveReference {
  readonly source: QualifiedTable;
  readonly target: QualifiedTable;
  readonly constraint: string;
  readonly onDelete: ImmediateDeleteAction;
  readonly sources: readonly MigrationSource[];
}

export interface MigrationForeignKeyDeleteBlockDiagnostic {
  readonly code: 'new-restrictive-reference-on-cascade-path';
  readonly root: QualifiedTable;
  readonly cascadeChain: readonly CascadeLink[];
  readonly reference: RestrictiveReference;
  readonly message: string;
}

const LIMIT = 10000;
const MAX_ROOTS = 100;
const MAX_COLUMNS = 64;
const MAX_SOURCES = 100;
const VERSION = '1.0.0';
const ACTIONS = new Set<string>(['NO ACTION', 'RESTRICT', 'CASCADE']);

function part(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 256 ||
    [...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    throw new Error('invalid foreign key');
  return value;
}
function table(value: unknown): QualifiedTable {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid table');
  return {
    schema: part((value as QualifiedTable).schema),
    table: part((value as QualifiedTable).table),
  };
}
function tableKey(value: QualifiedTable): string {
  return JSON.stringify([value.schema, value.table]);
}
function sourceList(value: unknown): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SOURCES)
    throw new Error('invalid sources');
  const result = value
    .map((source) => {
      if (
        !source ||
        typeof source !== 'object' ||
        typeof source.path !== 'string' ||
        source.path.length > 512 ||
        !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
        source.path.split('/').some((p: string) => !p || p === '.' || p === '..') ||
        !Number.isSafeInteger(source.line) ||
        source.line < 1
      )
        throw new Error('invalid source');
      return { path: source.path, line: source.line };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < result.length; i++)
    if (result[i]!.path === result[i - 1]!.path && result[i]!.line === result[i - 1]!.line)
      throw new Error('duplicate source');
  return result;
}
function identity(value: unknown): ForeignKeyDefinition {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid foreign key');
  const item = value as ForeignKeyDefinition;
  const name = part(item.name);
  const source = table(item.source);
  const target = table(item.target);
  if (
    !Array.isArray(item.sourceColumns) ||
    !Array.isArray(item.targetColumns) ||
    item.sourceColumns.length < 1 ||
    item.sourceColumns.length > MAX_COLUMNS ||
    item.sourceColumns.length !== item.targetColumns.length
  )
    throw new Error('invalid columns');
  const sourceColumns = item.sourceColumns.map(part);
  const targetColumns = item.targetColumns.map(part);
  if (
    new Set(sourceColumns).size !== sourceColumns.length ||
    new Set(targetColumns).size !== targetColumns.length
  )
    throw new Error('duplicate columns');
  if (typeof item.onDelete !== 'string' || !ACTIONS.has(item.onDelete))
    throw new Error('unsupported or unknown delete action');
  const sources = sourceList(item.sources);
  return { name, source, target, sourceColumns, targetColumns, onDelete: item.onDelete, sources };
}
function relationshipKey(fk: ForeignKeyDefinition): string {
  const pairs = fk.sourceColumns
    .map((source, i) => [source, fk.targetColumns[i]!] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  return JSON.stringify([tableKey(fk.source), tableKey(fk.target), pairs]);
}
function inventory(
  value: MigrationForeignKeyDeleteBlockInput['before'],
): Map<string, ForeignKeyDefinition> {
  if (
    !value ||
    value.complete !== true ||
    !Array.isArray(value.foreignKeys) ||
    value.foreignKeys.length > LIMIT
  )
    throw new Error('incomplete or invalid inventory');
  const map = new Map<string, ForeignKeyDefinition>();
  for (const raw of value.foreignKeys) {
    const fk = identity(raw);
    const key = relationshipKey(fk);
    if (map.has(key)) throw new Error('duplicate foreign key relationship');
    map.set(key, fk);
  }
  return map;
}
function compareTable(a: QualifiedTable, b: QualifiedTable): number {
  const x = tableKey(a);
  const y = tableKey(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Inputs are caller-decoded inventories with source attribution; no SQL or row data is inspected. */
export function compareMigrationForeignKeyDeleteBlocks(
  input: MigrationForeignKeyDeleteBlockInput,
): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationForeignKeyDeleteBlockDiagnostic[];
} {
  if (
    !input ||
    !Array.isArray(input.roots) ||
    input.roots.length === 0 ||
    input.roots.length > MAX_ROOTS
  )
    throw new Error('invalid roots');
  const roots = input.roots.map(table).sort(compareTable);
  if (new Set(roots.map(tableKey)).size !== roots.length) throw new Error('duplicate root');
  const before = inventory(input.before);
  const after = inventory(input.after);
  const cascade = [...after.entries()]
    .filter(([key, fk]) => fk.onDelete === 'CASCADE' && before.get(key)?.onDelete === 'CASCADE')
    .map(([, fk]) => fk)
    .sort((a, b) => {
      const x = relationshipKey(a);
      const y = relationshipKey(b);
      return x < y ? -1 : x > y ? 1 : 0;
    });
  const diagnostics: MigrationForeignKeyDeleteBlockDiagnostic[] = [];
  for (const root of roots) {
    const paths = new Map<string, readonly CascadeLink[]>([[tableKey(root), []]]);
    const queue = [root];
    for (let at = 0; at < queue.length; at++) {
      const target = queue[at]!;
      for (const fk of cascade) {
        if (tableKey(fk.target) !== tableKey(target)) continue;
        const childKey = tableKey(fk.source);
        if (paths.has(childKey)) continue;
        const prior = paths.get(tableKey(target))!;
        paths.set(childKey, [
          ...prior,
          { source: fk.source, target: fk.target, constraint: fk.name, sources: fk.sources },
        ]);
        queue.push(fk.source);
      }
    }
    const closure = new Set(paths.keys());
    for (const [key, fk] of after) {
      if (
        fk.onDelete === 'CASCADE' ||
        !closure.has(tableKey(fk.target)) ||
        closure.has(tableKey(fk.source))
      )
        continue;
      const old = before.get(key);
      if (old && old.onDelete !== 'CASCADE') continue;
      const chain = paths.get(tableKey(fk.target))!;
      if (chain.length === 0) continue;
      diagnostics.push({
        code: 'new-restrictive-reference-on-cascade-path',
        root,
        cascadeChain: chain,
        reference: {
          source: fk.source,
          target: fk.target,
          constraint: fk.name,
          onDelete: fk.onDelete,
          sources: fk.sources,
        },
        message: `Deleting ${root.schema}.${root.table} may be rejected when matching rows exist in ${fk.source.schema}.${fk.source.table}.`,
      });
    }
  }
  diagnostics.sort((a, b) => {
    const tables =
      compareTable(a.root, b.root) ||
      compareTable(a.reference.target, b.reference.target) ||
      compareTable(a.reference.source, b.reference.source);
    if (tables) return tables;
    return a.reference.constraint < b.reference.constraint
      ? -1
      : a.reference.constraint > b.reference.constraint
        ? 1
        : 0;
  });
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
