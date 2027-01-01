/**
 * Offline comparison of potential transitive ON DELETE CASCADE reachability
 * across caller-normalized, complete foreign key inventories.
 *
 * Describes potential delete propagation only; performs no SQL parsing,
 * database execution, or row-loss estimation.
 */
import type {
  ForeignKeyDefinition,
  ForeignKeyIdentity,
  MigrationForeignKeyInput,
  MigrationSource,
  ReferentialAction,
} from './migration-foreign-key-actions.js';

export type {
  ForeignKeyDefinition,
  ForeignKeyIdentity,
  MigrationForeignKeyInput,
  MigrationSource,
  ReferentialAction,
};

export interface QualifiedTable {
  readonly schema: string;
  readonly table: string;
}

export interface MigrationCascadeReachDiagnostic {
  readonly code: 'new-transitive-delete-cascade';
  readonly root: QualifiedTable;
  readonly descendant: QualifiedTable;
  readonly path: readonly ForeignKeyIdentity[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationCascadeReachResult {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationCascadeReachDiagnostic[];
}

const LIMIT = 10000;
const MAX_DIAGNOSTICS = 10000;
const MAX_COLUMNS = 64;
const MAX_SOURCES = 100;
const MAX_DEPTH = 64;
const MAX_TRAVERSAL_STEPS = 100000;
const VERSION = '1.0.0';
const REFERENTIAL_ACTIONS = new Set<ReferentialAction>([
  'NO ACTION',
  'RESTRICT',
  'CASCADE',
  'SET NULL',
  'SET DEFAULT',
]);

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validatePart(part: unknown): string {
  if (
    typeof part !== 'string' ||
    !part.trim() ||
    part.length > 256 ||
    [...part].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  ) {
    throw new Error('invalid identity');
  }
  return part;
}

function validateColumns(value: unknown, requireUnique: boolean): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_COLUMNS) {
    throw new Error('invalid identity');
  }
  const seen = requireUnique ? new Set<string>() : undefined;
  const result: string[] = [];
  for (let i = 0; i < value.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) {
      throw new Error('invalid identity');
    }
    const column = validatePart(value[i]);
    if (seen) {
      if (seen.has(column)) throw new Error('invalid identity');
      seen.add(column);
    }
    result.push(column);
  }
  return result;
}

function identity(value: ForeignKeyIdentity): ForeignKeyIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid identity');
  }
  const schema = validatePart(value.schema);
  const table = validatePart(value.table);
  const constraint = validatePart(value.constraint);
  const columns = validateColumns(value.columns, true);
  const referencedSchema = validatePart(value.referencedSchema);
  const referencedTable = validatePart(value.referencedTable);
  const referencedColumns = validateColumns(value.referencedColumns, false);
  if (columns.length !== referencedColumns.length) {
    throw new Error('invalid identity');
  }
  return {
    schema,
    table,
    constraint,
    columns,
    referencedSchema,
    referencedTable,
    referencedColumns,
  };
}

function validateAction(value: unknown): ReferentialAction {
  if (typeof value !== 'string' || !REFERENTIAL_ACTIONS.has(value as ReferentialAction)) {
    throw new Error('invalid referential action');
  }
  return value as ReferentialAction;
}

function nameKey(value: ForeignKeyIdentity): string {
  return JSON.stringify([value.schema, value.table, value.constraint]);
}

function fullKey(value: ForeignKeyIdentity): string {
  return JSON.stringify([
    value.schema,
    value.table,
    value.constraint,
    value.columns,
    value.referencedSchema,
    value.referencedTable,
    value.referencedColumns,
  ]);
}

function tableKey(table: QualifiedTable): string {
  return JSON.stringify([table.schema, table.table]);
}

function cloneIdentity(value: ForeignKeyIdentity): ForeignKeyIdentity {
  return {
    schema: value.schema,
    table: value.table,
    constraint: value.constraint,
    columns: [...value.columns],
    referencedSchema: value.referencedSchema,
    referencedTable: value.referencedTable,
    referencedColumns: [...value.referencedColumns],
  };
}

function validateSources(raw: unknown): readonly MigrationSource[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_SOURCES) {
    throw new Error('invalid input');
  }
  const sources: MigrationSource[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) {
      throw new Error('invalid source');
    }
    const source = raw[i] as MigrationSource;
    if (
      !source ||
      typeof source !== 'object' ||
      Array.isArray(source) ||
      typeof source.path !== 'string' ||
      source.path.length > 512 ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((part) => !part || part === '.' || part === '..') ||
      !Number.isSafeInteger(source.line) ||
      source.line < 1
    ) {
      throw new Error('invalid source');
    }
    sources.push({ path: source.path, line: source.line });
  }
  sources.sort((a, b) => compareStrings(a.path, b.path) || a.line - b.line);
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line) {
      throw new Error('invalid source');
    }
  }
  return sources;
}

interface Snapshot {
  readonly byName: Map<string, ForeignKeyDefinition>;
  readonly tables: Map<string, QualifiedTable>;
  readonly cascadeAdjacency: Map<string, CascadeEdge[]>;
}

interface CascadeEdge {
  readonly parentKey: string;
  readonly childKey: string;
  readonly sortKey: string;
  readonly foreignKey: ForeignKeyIdentity;
}

function parseInventory(value: MigrationForeignKeyInput['before']): Snapshot {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.foreignKeys) ||
    value.foreignKeys.length > LIMIT
  ) {
    throw new Error('invalid inventory');
  }
  if (!value.complete) {
    throw new Error('incomplete inventory');
  }

  const byName = new Map<string, ForeignKeyDefinition>();
  const tables = new Map<string, QualifiedTable>();
  const cascadeAdjacency = new Map<string, CascadeEdge[]>();

  for (let i = 0; i < value.foreignKeys.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value.foreignKeys, i)) {
      throw new Error('invalid inventory');
    }
    const entry = value.foreignKeys[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('invalid inventory');
    }
    const id = identity(entry);
    const onDelete = validateAction(entry.onDelete);
    const onUpdate = validateAction(entry.onUpdate);
    const key = nameKey(id);
    if (byName.has(key)) {
      throw new Error('conflicting identity');
    }
    byName.set(key, { ...id, onDelete, onUpdate });

    const parent: QualifiedTable = { schema: id.referencedSchema, table: id.referencedTable };
    const child: QualifiedTable = { schema: id.schema, table: id.table };
    const parentKey = tableKey(parent);
    const childKey = tableKey(child);
    if (!tables.has(parentKey)) tables.set(parentKey, parent);
    if (!tables.has(childKey)) tables.set(childKey, child);

    if (onDelete === 'CASCADE') {
      const edge: CascadeEdge = {
        parentKey,
        childKey,
        sortKey: fullKey(id),
        foreignKey: id,
      };
      const list = cascadeAdjacency.get(parentKey);
      if (list) {
        list.push(edge);
      } else {
        cascadeAdjacency.set(parentKey, [edge]);
      }
    }
  }

  for (const edges of cascadeAdjacency.values()) {
    edges.sort((a, b) => compareStrings(a.sortKey, b.sortKey));
  }

  return { byName, tables, cascadeAdjacency };
}

interface TraversalNode {
  readonly key: string;
  readonly depth: number;
  readonly parentNode: TraversalNode | undefined;
  readonly viaEdge: CascadeEdge | undefined;
}

function reconstructPath(node: TraversalNode): ForeignKeyIdentity[] {
  const reversed: ForeignKeyIdentity[] = [];
  let current: TraversalNode | undefined = node;
  while (current && current.viaEdge) {
    reversed.push(cloneIdentity(current.viaEdge.foreignKey));
    current = current.parentNode;
  }
  reversed.reverse();
  return reversed;
}

function bfsReachable(
  adjacency: Map<string, CascadeEdge[]>,
  rootKey: string,
  budget: { steps: number },
): Map<string, TraversalNode> {
  const visited = new Map<string, TraversalNode>();
  const rootNode: TraversalNode = {
    key: rootKey,
    depth: 0,
    parentNode: undefined,
    viaEdge: undefined,
  };
  visited.set(rootKey, rootNode);
  const queue: TraversalNode[] = [rootNode];

  for (let index = 0; index < queue.length; index++) {
    const current = queue[index]!;
    const outgoing = adjacency.get(current.key);
    if (!outgoing) continue;

    for (let i = 0; i < outgoing.length; i++) {
      budget.steps += 1;
      if (budget.steps > MAX_TRAVERSAL_STEPS) {
        throw new Error('traversal limit exceeded');
      }
      const edge = outgoing[i]!;
      if (visited.has(edge.childKey)) continue;
      const nextDepth = current.depth + 1;
      if (nextDepth > MAX_DEPTH) {
        throw new Error('traversal limit exceeded');
      }
      const nextNode: TraversalNode = {
        key: edge.childKey,
        depth: nextDepth,
        parentNode: current,
        viaEdge: edge,
      };
      visited.set(edge.childKey, nextNode);
      queue.push(nextNode);
    }
  }

  return visited;
}

/**
 * Compares complete caller-normalized before and after foreign key inventories
 * to report retained descendants newly reachable from retained roots through at
 * least two `ON DELETE CASCADE` edges. Source references and inventory
 * completeness must be established by the caller.
 */
export function compareMigrationCascadeReach(
  input: MigrationForeignKeyInput,
): MigrationCascadeReachResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid input');
  }
  const sources = validateSources(input.sources);
  const before = parseInventory(input.before);
  const after = parseInventory(input.after);

  for (const [key, previous] of before.byName) {
    const next = after.byName.get(key);
    if (!next) continue;
    if (fullKey(previous) !== fullKey(next)) {
      throw new Error('conflicting identity');
    }
  }

  const retainedKeys: string[] = [];
  for (const key of before.tables.keys()) {
    if (after.tables.has(key)) {
      retainedKeys.push(key);
    }
  }
  retainedKeys.sort((a, b) => {
    const left = before.tables.get(a)!;
    const right = before.tables.get(b)!;
    return compareStrings(left.schema, right.schema) || compareStrings(left.table, right.table);
  });

  const retainedSet = new Set(retainedKeys);
  const budget = { steps: 0 };
  const diagnostics: MigrationCascadeReachDiagnostic[] = [];

  for (const rootKey of retainedKeys) {
    const afterHasOutgoing = after.cascadeAdjacency.has(rootKey);
    if (!afterHasOutgoing) continue;

    const beforeReachable = bfsReachable(before.cascadeAdjacency, rootKey, budget);
    const afterReachable = bfsReachable(after.cascadeAdjacency, rootKey, budget);

    const rootTable = before.tables.get(rootKey)!;
    const newlyReachable: Array<{ key: string; table: QualifiedTable; node: TraversalNode }> = [];

    for (const [descKey, node] of afterReachable) {
      if (descKey === rootKey) continue;
      if (node.depth < 2) continue;
      if (!retainedSet.has(descKey)) continue;
      if (beforeReachable.has(descKey)) continue;
      newlyReachable.push({ key: descKey, table: before.tables.get(descKey)!, node });
    }

    newlyReachable.sort(
      (a, b) =>
        compareStrings(a.table.schema, b.table.schema) ||
        compareStrings(a.table.table, b.table.table),
    );

    for (const entry of newlyReachable) {
      if (diagnostics.length >= MAX_DIAGNOSTICS) {
        throw new Error('output limit exceeded');
      }
      diagnostics.push({
        code: 'new-transitive-delete-cascade',
        root: { schema: rootTable.schema, table: rootTable.table },
        descendant: { schema: entry.table.schema, table: entry.table.table },
        path: reconstructPath(entry.node),
        sources: sources.map((source) => ({ path: source.path, line: source.line })),
      });
    }
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
