/** Offline discovery of newly reachable restrictive foreign keys on delete. */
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

export interface TableRef {
  readonly schema: string;
  readonly table: string;
}

export type MigrationDeleteRoot = TableRef;

export interface DeleteCascadeStep {
  readonly from: TableRef;
  readonly to: TableRef;
  readonly constraint: ForeignKeyIdentity;
}

export interface MigrationRestrictiveForeignKeyPathDiagnostic {
  readonly code: 'new-restrictive-delete-edge';
  readonly root: MigrationDeleteRoot;
  readonly referenced: TableRef;
  readonly referencing: TableRef;
  readonly constraint: ForeignKeyIdentity;
  readonly action: 'NO ACTION' | 'RESTRICT';
  readonly cascadePath: readonly DeleteCascadeStep[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationForeignKeyActionPathsResult {
  readonly conclusive: boolean;
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly unresolvedRoots: readonly MigrationDeleteRoot[];
  readonly diagnostics: readonly MigrationRestrictiveForeignKeyPathDiagnostic[];
}

const MAX_FOREIGN_KEYS = 10000;
const MAX_COLUMNS = 64;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_SOURCES = 100;
const MAX_SOURCE_PATH_LENGTH = 512;
const MAX_ROOTS = 1000;
const MAX_DIAGNOSTICS = 10000;
const MAX_TRAVERSAL_STEPS = 250000;
const VERSION = '1.0.0';
const ACTIONS = new Set<ReferentialAction>([
  'NO ACTION',
  'RESTRICT',
  'CASCADE',
  'SET NULL',
  'SET DEFAULT',
]);

interface Edge {
  readonly toKey: string;
  readonly step: DeleteCascadeStep;
}
interface Graph {
  readonly nodes: Map<string, TableRef>;
  readonly outgoing: Map<string, Edge[]>;
  readonly restrictive: Map<
    string,
    Array<{ fk: ForeignKeyDefinition; action: 'NO ACTION' | 'RESTRICT' }>
  >;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const tableKey = (t: TableRef): string => JSON.stringify([t.schema, t.table]);
const constraintKey = (f: ForeignKeyIdentity): string =>
  JSON.stringify([f.schema, f.table, f.constraint]);
const fullKey = (f: ForeignKeyIdentity): string =>
  JSON.stringify([
    f.schema,
    f.table,
    f.constraint,
    f.columns,
    f.referencedSchema,
    f.referencedTable,
    f.referencedColumns,
  ]);
const compareTable = (a: TableRef, b: TableRef): number =>
  cmp(a.schema, b.schema) || cmp(a.table, b.table);
const compareIdentity = (a: ForeignKeyIdentity, b: ForeignKeyIdentity): number =>
  cmp(constraintKey(a), constraintKey(b)) || cmp(fullKey(a), fullKey(b));
const compareStep = (a: DeleteCascadeStep, b: DeleteCascadeStep): number =>
  compareTable(a.from, b.from) ||
  compareTable(a.to, b.to) ||
  compareIdentity(a.constraint, b.constraint);
function comparePath(a: readonly DeleteCascadeStep[], b: readonly DeleteCascadeStep[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = compareStep(a[i]!, b[i]!);
    if (order) return order;
  }
  return a.length - b.length;
}
function part(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > MAX_IDENTIFIER_LENGTH ||
    [...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    throw new Error('invalid identity');
  return value;
}
function columns(value: unknown, unique: boolean): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_COLUMNS)
    throw new Error('invalid identity');
  const seen = new Set<string>();
  const result: string[] = [];
  for (let i = 0; i < value.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) throw new Error('invalid identity');
    const item = part(value[i]);
    if (unique && seen.has(item)) throw new Error('invalid identity');
    seen.add(item);
    result.push(item);
  }
  return result;
}
function identity(raw: ForeignKeyIdentity): ForeignKeyIdentity {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid identity');
  const id = {
    schema: part(raw.schema),
    table: part(raw.table),
    constraint: part(raw.constraint),
    columns: columns(raw.columns, true),
    referencedSchema: part(raw.referencedSchema),
    referencedTable: part(raw.referencedTable),
    referencedColumns: columns(raw.referencedColumns, false),
  };
  if (id.columns.length !== id.referencedColumns.length) throw new Error('invalid identity');
  return id;
}
function validateSources(raw: unknown): readonly MigrationSource[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_SOURCES)
    throw new Error('invalid input');
  const result: MigrationSource[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) throw new Error('invalid source');
    const s = raw[i] as MigrationSource;
    if (
      !s ||
      typeof s !== 'object' ||
      Array.isArray(s) ||
      typeof s.path !== 'string' ||
      s.path.length > MAX_SOURCE_PATH_LENGTH ||
      !/^[A-Za-z0-9_./-]+$/.test(s.path) ||
      s.path.split('/').some((p) => !p || p === '.' || p === '..') ||
      !Number.isSafeInteger(s.line) ||
      s.line < 1
    )
      throw new Error('invalid source');
    result.push({ path: s.path, line: s.line });
  }
  result.sort((a, b) => cmp(a.path, b.path) || a.line - b.line);
  for (let i = 1; i < result.length; i++)
    if (result[i]!.path === result[i - 1]!.path && result[i]!.line === result[i - 1]!.line)
      throw new Error('invalid source');
  return result;
}
function inventory(raw: MigrationForeignKeyInput['before']): readonly ForeignKeyDefinition[] {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    typeof raw.complete !== 'boolean' ||
    !Array.isArray(raw.foreignKeys) ||
    raw.foreignKeys.length > MAX_FOREIGN_KEYS
  )
    throw new Error('invalid inventory');
  const seen = new Set<string>();
  const result: ForeignKeyDefinition[] = [];
  for (let i = 0; i < raw.foreignKeys.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(raw.foreignKeys, i))
      throw new Error('invalid inventory');
    const entry = raw.foreignKeys[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error('invalid inventory');
    const id = identity(entry);
    if (
      typeof entry.onDelete !== 'string' ||
      !ACTIONS.has(entry.onDelete as ReferentialAction) ||
      typeof entry.onUpdate !== 'string' ||
      !ACTIONS.has(entry.onUpdate as ReferentialAction)
    )
      throw new Error('invalid referential action');
    const key = constraintKey(id);
    if (seen.has(key)) throw new Error('conflicting identity');
    seen.add(key);
    result.push({
      ...id,
      onDelete: entry.onDelete as ReferentialAction,
      onUpdate: entry.onUpdate as ReferentialAction,
    });
  }
  return result;
}
function validateRoots(raw: unknown): readonly MigrationDeleteRoot[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_ROOTS)
    throw new Error('invalid input');
  const result: MigrationDeleteRoot[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) throw new Error('invalid root');
    const value = raw[i] as TableRef;
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('invalid root');
    const root = { schema: part(value.schema), table: part(value.table) };
    const key = tableKey(root);
    if (seen.has(key)) throw new Error('invalid root');
    seen.add(key);
    result.push(root);
  }
  return result.sort(compareTable);
}
function build(fks: readonly ForeignKeyDefinition[]): Graph {
  const nodes = new Map<string, TableRef>();
  const outgoing = new Map<string, Edge[]>();
  const restrictive = new Map<
    string,
    Array<{ fk: ForeignKeyDefinition; action: 'NO ACTION' | 'RESTRICT' }>
  >();
  for (const fk of fks) {
    const parent = { schema: fk.referencedSchema, table: fk.referencedTable };
    const child = { schema: fk.schema, table: fk.table };
    const parentKey = tableKey(parent),
      childKey = tableKey(child);
    nodes.set(parentKey, parent);
    nodes.set(childKey, child);
    if (fk.onDelete === 'CASCADE') {
      const id: ForeignKeyIdentity = {
        schema: fk.schema,
        table: fk.table,
        constraint: fk.constraint,
        columns: fk.columns,
        referencedSchema: fk.referencedSchema,
        referencedTable: fk.referencedTable,
        referencedColumns: fk.referencedColumns,
      };
      const edges = outgoing.get(parentKey) ?? [];
      edges.push({ toKey: childKey, step: { from: parent, to: child, constraint: id } });
      outgoing.set(parentKey, edges);
    } else if (fk.onDelete === 'NO ACTION' || fk.onDelete === 'RESTRICT') {
      const edges = restrictive.get(parentKey) ?? [];
      edges.push({ fk, action: fk.onDelete });
      restrictive.set(parentKey, edges);
    }
  }
  for (const edges of outgoing.values()) edges.sort((a, b) => compareStep(a.step, b.step));
  for (const edges of restrictive.values()) edges.sort((a, b) => compareIdentity(a.fk, b.fk));
  return { nodes, outgoing, restrictive };
}
function shortest(
  graph: Graph,
  rootKey: string,
  budget: { count: number },
): Map<string, readonly DeleteCascadeStep[]> {
  const paths = new Map<string, readonly DeleteCascadeStep[]>([[rootKey, []]]);
  const queue = [rootKey];
  for (let i = 0; i < queue.length; i++) {
    const fromKey = queue[i]!;
    for (const edge of graph.outgoing.get(fromKey) ?? []) {
      if (++budget.count > MAX_TRAVERSAL_STEPS) throw new Error('traversal limit exceeded');
      if (edge.toKey === rootKey) continue;
      const candidate = [...paths.get(fromKey)!, edge.step];
      const previous = paths.get(edge.toKey);
      if (!previous) {
        paths.set(edge.toKey, candidate);
        queue.push(edge.toKey);
      } else if (previous.length === candidate.length && comparePath(candidate, previous) < 0)
        paths.set(edge.toKey, candidate);
    }
  }
  return paths;
}

/** Compares newly reachable terminal delete restrictions through explicit cascades. */
export function findMigrationForeignKeyActionPaths(
  input: MigrationForeignKeyInput & {
    readonly roots: readonly MigrationDeleteRoot[];
  },
): MigrationForeignKeyActionPathsResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const sources = validateSources(input.sources);
  const roots = validateRoots(input.roots);
  const before = inventory(input.before),
    after = inventory(input.after);
  const afterByName = new Map(after.map((fk) => [constraintKey(fk), fk]));
  for (const previous of before) {
    const next = afterByName.get(constraintKey(previous));
    if (next && fullKey(previous) !== fullKey(next)) throw new Error('conflicting identity');
  }
  const provenance = { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' as const };
  if (!input.before.complete || !input.after.complete)
    return { conclusive: false, provenance, unresolvedRoots: [], diagnostics: [] };
  const beforeGraph = build(before),
    afterGraph = build(after);
  const unresolvedRoots = roots.filter((r) => !afterGraph.nodes.has(tableKey(r)));
  const diagnostics: MigrationRestrictiveForeignKeyPathDiagnostic[] = [];
  const budget = { count: 0 };
  for (const root of roots) {
    const rootKey = tableKey(root);
    if (!afterGraph.nodes.has(rootKey)) continue;
    const afterPaths = shortest(afterGraph, rootKey, budget);
    const beforePaths = beforeGraph.nodes.has(rootKey)
      ? shortest(beforeGraph, rootKey, budget)
      : new Map();
    for (const [referencedKey, cascadePath] of afterPaths) {
      for (const terminal of afterGraph.restrictive.get(referencedKey) ?? []) {
        if (++budget.count > MAX_TRAVERSAL_STEPS) throw new Error('traversal limit exceeded');
        const id: ForeignKeyIdentity = {
          schema: terminal.fk.schema,
          table: terminal.fk.table,
          constraint: terminal.fk.constraint,
          columns: terminal.fk.columns,
          referencedSchema: terminal.fk.referencedSchema,
          referencedTable: terminal.fk.referencedTable,
          referencedColumns: terminal.fk.referencedColumns,
        };
        const wasReachable =
          beforePaths.has(referencedKey) &&
          beforeGraph.restrictive.get(referencedKey)?.some(
            (edge) =>
              constraintKey(edge.fk) === constraintKey(terminal.fk) &&
              fullKey({
                schema: edge.fk.schema,
                table: edge.fk.table,
                constraint: edge.fk.constraint,
                columns: edge.fk.columns,
                referencedSchema: edge.fk.referencedSchema,
                referencedTable: edge.fk.referencedTable,
                referencedColumns: edge.fk.referencedColumns,
              }) === fullKey(id),
          );
        if (wasReachable) continue;
        diagnostics.push({
          code: 'new-restrictive-delete-edge',
          root,
          referenced: afterGraph.nodes.get(referencedKey)!,
          referencing: { schema: terminal.fk.schema, table: terminal.fk.table },
          constraint: id,
          action: terminal.action,
          cascadePath,
          sources,
        });
        if (diagnostics.length > MAX_DIAGNOSTICS) throw new Error('output limit exceeded');
      }
    }
  }
  diagnostics.sort(
    (a, b) =>
      compareTable(a.root, b.root) ||
      compareTable(a.referenced, b.referenced) ||
      compareIdentity(a.constraint, b.constraint) ||
      comparePath(a.cascadePath, b.cascadePath),
  );
  return { conclusive: true, provenance, unresolvedRoots, diagnostics };
}
