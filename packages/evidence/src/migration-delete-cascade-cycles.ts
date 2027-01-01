/** Offline comparison of directed ON DELETE CASCADE table graphs for newly cyclic groups. */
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

export interface DeleteCascadeEdge {
  readonly from: TableRef;
  readonly to: TableRef;
  readonly constraint: ForeignKeyIdentity;
}

export interface MigrationDeleteCascadeCycleDiagnostic {
  readonly code: 'new-delete-cascade-cycle';
  readonly tables: readonly TableRef[];
  readonly witness: readonly DeleteCascadeEdge[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationDeleteCascadeCyclesResult {
  readonly conclusive: boolean;
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationDeleteCascadeCycleDiagnostic[];
}

const MAX_FOREIGN_KEYS = 10000;
const MAX_COLUMNS = 64;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_SOURCES = 100;
const MAX_SOURCE_PATH_LENGTH = 512;
const MAX_DIAGNOSTICS = 10000;
const MAX_TRAVERSAL_STEPS = 250000;
const VERSION = '1.0.0';

const REFERENTIAL_ACTIONS = new Set<ReferentialAction>([
  'NO ACTION',
  'RESTRICT',
  'CASCADE',
  'SET NULL',
  'SET DEFAULT',
]);

interface GraphEdge {
  readonly toKey: string;
  readonly step: DeleteCascadeEdge;
}

interface DeleteCascadeGraph {
  readonly nodes: Map<string, TableRef>;
  readonly outgoing: Map<string, GraphEdge[]>;
  readonly selfLoops: Map<string, DeleteCascadeEdge>;
}

interface CyclicScc {
  readonly key: string;
  readonly memberKeys: readonly string[];
  readonly tables: readonly TableRef[];
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareTableRefs(a: TableRef, b: TableRef): number {
  return compareStrings(a.schema, b.schema) || compareStrings(a.table, b.table);
}

function compareIdentities(a: ForeignKeyIdentity, b: ForeignKeyIdentity): number {
  return (
    compareStrings(a.schema, b.schema) ||
    compareStrings(a.table, b.table) ||
    compareStrings(a.constraint, b.constraint)
  );
}

function compareEdges(a: DeleteCascadeEdge, b: DeleteCascadeEdge): number {
  return (
    compareTableRefs(a.from, b.from) ||
    compareTableRefs(a.to, b.to) ||
    compareIdentities(a.constraint, b.constraint)
  );
}

function tableKey(ref: TableRef): string {
  return JSON.stringify([ref.schema, ref.table]);
}

function constraintKey(value: ForeignKeyIdentity): string {
  return JSON.stringify([value.schema, value.table, value.constraint]);
}

function validatePart(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > MAX_IDENTIFIER_LENGTH ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  ) {
    throw new Error('invalid identity');
  }
  return value;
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

function normalizeIdentity(value: ForeignKeyIdentity): ForeignKeyIdentity {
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
      source.path.length > MAX_SOURCE_PATH_LENGTH ||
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

function validateInventory(
  raw: MigrationForeignKeyInput['before'],
): readonly ForeignKeyDefinition[] {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    typeof raw.complete !== 'boolean' ||
    !Array.isArray(raw.foreignKeys) ||
    raw.foreignKeys.length > MAX_FOREIGN_KEYS
  ) {
    throw new Error('invalid inventory');
  }
  const seen = new Set<string>();
  const result: ForeignKeyDefinition[] = [];
  for (let i = 0; i < raw.foreignKeys.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(raw.foreignKeys, i)) {
      throw new Error('invalid inventory');
    }
    const entry = raw.foreignKeys[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('invalid inventory');
    }
    const id = normalizeIdentity(entry);
    const onDelete = validateAction(entry.onDelete);
    const onUpdate = validateAction(entry.onUpdate);
    const key = constraintKey(id);
    if (seen.has(key)) throw new Error('conflicting identity');
    seen.add(key);
    result.push({ ...id, onDelete, onUpdate });
  }
  return result;
}

function buildDeleteCascadeGraph(foreignKeys: readonly ForeignKeyDefinition[]): DeleteCascadeGraph {
  const nodes = new Map<string, TableRef>();
  const outgoing = new Map<string, GraphEdge[]>();
  const selfLoops = new Map<string, DeleteCascadeEdge>();

  for (const fk of foreignKeys) {
    if (fk.onDelete !== 'CASCADE') continue;
    const from: TableRef = { schema: fk.referencedSchema, table: fk.referencedTable };
    const to: TableRef = { schema: fk.schema, table: fk.table };
    const fromKey = tableKey(from);
    const toKey = tableKey(to);
    const constraint: ForeignKeyIdentity = {
      schema: fk.schema,
      table: fk.table,
      constraint: fk.constraint,
      columns: fk.columns,
      referencedSchema: fk.referencedSchema,
      referencedTable: fk.referencedTable,
      referencedColumns: fk.referencedColumns,
    };
    const step: DeleteCascadeEdge = { from, to, constraint };
    if (!nodes.has(fromKey)) nodes.set(fromKey, from);
    if (!nodes.has(toKey)) nodes.set(toKey, to);
    let edges = outgoing.get(fromKey);
    if (!edges) {
      edges = [];
      outgoing.set(fromKey, edges);
    }
    edges.push({ toKey, step });
  }

  for (const [fromKey, edges] of outgoing) {
    edges.sort((a, b) => compareEdges(a.step, b.step));
    const selfLoop = edges.find((edge) => edge.toKey === fromKey);
    if (selfLoop) selfLoops.set(fromKey, selfLoop.step);
  }

  return { nodes, outgoing, selfLoops };
}

function findCyclicSccs(graph: DeleteCascadeGraph, budget: { steps: number }): CyclicScc[] {
  const nodeKeys = [...graph.nodes.keys()].sort((a, b) =>
    compareTableRefs(graph.nodes.get(a)!, graph.nodes.get(b)!),
  );
  const index = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const tarjanStack: string[] = [];
  const frames: Array<{ key: string; edgeIndex: number }> = [];
  const cyclic: CyclicScc[] = [];
  let nextIndex = 0;

  for (const root of nodeKeys) {
    if (index.has(root)) continue;
    index.set(root, nextIndex);
    lowlink.set(root, nextIndex);
    nextIndex++;
    tarjanStack.push(root);
    onStack.add(root);
    frames.push({ key: root, edgeIndex: 0 });

    while (frames.length > 0) {
      const frame = frames[frames.length - 1]!;
      const edges = graph.outgoing.get(frame.key);
      if (edges && frame.edgeIndex < edges.length) {
        const edge = edges[frame.edgeIndex++]!;
        budget.steps++;
        if (budget.steps > MAX_TRAVERSAL_STEPS) throw new Error('traversal limit exceeded');
        if (!index.has(edge.toKey)) {
          index.set(edge.toKey, nextIndex);
          lowlink.set(edge.toKey, nextIndex);
          nextIndex++;
          tarjanStack.push(edge.toKey);
          onStack.add(edge.toKey);
          frames.push({ key: edge.toKey, edgeIndex: 0 });
        } else if (onStack.has(edge.toKey)) {
          const currentLow = lowlink.get(frame.key)!;
          const targetIdx = index.get(edge.toKey)!;
          if (targetIdx < currentLow) lowlink.set(frame.key, targetIdx);
        }
      } else {
        frames.pop();
        if (lowlink.get(frame.key) === index.get(frame.key)) {
          const memberKeys: string[] = [];
          while (tarjanStack.length > 0) {
            const member = tarjanStack.pop()!;
            onStack.delete(member);
            memberKeys.push(member);
            if (member === frame.key) break;
          }
          if (memberKeys.length > 1 || graph.selfLoops.has(memberKeys[0]!)) {
            memberKeys.sort((a, b) => compareTableRefs(graph.nodes.get(a)!, graph.nodes.get(b)!));
            const tables = memberKeys.map((key) => graph.nodes.get(key)!);
            cyclic.push({
              key: JSON.stringify(tables.map((t) => [t.schema, t.table])),
              memberKeys,
              tables,
            });
          }
        }
        if (frames.length > 0) {
          const parent = frames[frames.length - 1]!;
          const parentLow = lowlink.get(parent.key)!;
          const childLow = lowlink.get(frame.key)!;
          if (childLow < parentLow) lowlink.set(parent.key, childLow);
        }
      }
    }
  }

  cyclic.sort((a, b) => {
    const len = Math.min(a.tables.length, b.tables.length);
    for (let i = 0; i < len; i++) {
      const order = compareTableRefs(a.tables[i]!, b.tables[i]!);
      if (order !== 0) return order;
    }
    return a.tables.length - b.tables.length;
  });
  return cyclic;
}

function buildWitness(
  graph: DeleteCascadeGraph,
  scc: CyclicScc,
  budget: { steps: number },
): readonly DeleteCascadeEdge[] {
  if (scc.memberKeys.length === 1) {
    return [graph.selfLoops.get(scc.memberKeys[0]!)!];
  }

  const memberSet = new Set(scc.memberKeys);
  const startKey = scc.memberKeys[0]!;
  const visited = new Set<string>([startKey]);
  const parentEdge = new Map<string, DeleteCascadeEdge>();
  const queue: string[] = [startKey];

  for (let qi = 0; qi < queue.length; qi++) {
    const current = queue[qi]!;
    const edges = graph.outgoing.get(current);
    if (!edges) continue;
    for (const edge of edges) {
      if (!memberSet.has(edge.toKey)) continue;
      budget.steps++;
      if (budget.steps > MAX_TRAVERSAL_STEPS) throw new Error('traversal limit exceeded');
      if (edge.toKey === startKey) {
        const reversed: DeleteCascadeEdge[] = [edge.step];
        let cursor = current;
        while (cursor !== startKey) {
          const prev = parentEdge.get(cursor)!;
          reversed.push(prev);
          cursor = tableKey(prev.from);
        }
        return reversed.reverse();
      }
      if (!visited.has(edge.toKey)) {
        visited.add(edge.toKey);
        parentEdge.set(edge.toKey, edge.step);
        queue.push(edge.toKey);
      }
    }
  }

  throw new Error('unable to construct cycle witness');
}

/**
 * Compares directed `ON DELETE CASCADE` table graphs built from complete,
 * normalized foreign key inventories and reports newly cyclic table groups
 * with a reproducible witness cycle. Performs no SQL parsing, database access,
 * or I/O, and reports static topology only.
 */
export function findMigrationDeleteCascadeCycles(
  input: MigrationForeignKeyInput,
): MigrationDeleteCascadeCyclesResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid input');
  }
  const sources = validateSources(input.sources);
  const beforeFks = validateInventory(input.before);
  const afterFks = validateInventory(input.after);

  if (!input.before.complete || !input.after.complete) {
    return {
      conclusive: false,
      provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    };
  }

  const beforeGraph = buildDeleteCascadeGraph(beforeFks);
  const afterGraph = buildDeleteCascadeGraph(afterFks);
  const budget = { steps: 0 };

  const beforeCyclicKeys = new Set(findCyclicSccs(beforeGraph, budget).map((scc) => scc.key));
  const afterCyclic = findCyclicSccs(afterGraph, budget);

  const diagnostics: MigrationDeleteCascadeCycleDiagnostic[] = [];
  for (const scc of afterCyclic) {
    if (beforeCyclicKeys.has(scc.key)) continue;
    const witness = buildWitness(afterGraph, scc, budget);
    diagnostics.push({
      code: 'new-delete-cascade-cycle',
      tables: scc.tables,
      witness,
      sources,
    });
    if (diagnostics.length > MAX_DIAGNOSTICS) throw new Error('output limit exceeded');
  }

  return {
    conclusive: true,
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
