/** Offline discovery of newly propagated ON UPDATE CASCADE column chains. */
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

export interface ColumnRef {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
}

export interface UpdateCascadeStep {
  readonly from: ColumnRef;
  readonly to: ColumnRef;
  readonly constraint: ForeignKeyIdentity;
}

export interface MigrationUpdateCascadePathDiagnostic {
  readonly code: 'new-update-cascade-path';
  readonly source: ColumnRef;
  readonly target: ColumnRef;
  readonly path: readonly UpdateCascadeStep[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationUpdateCascadePathsResult {
  readonly conclusive: boolean;
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationUpdateCascadePathDiagnostic[];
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

interface CascadeEdge {
  readonly toKey: string;
  readonly step: UpdateCascadeStep;
}

interface CascadeGraph {
  readonly nodes: Map<string, ColumnRef>;
  readonly outgoing: Map<string, CascadeEdge[]>;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareColumnRefs(a: ColumnRef, b: ColumnRef): number {
  return (
    compareStrings(a.schema, b.schema) ||
    compareStrings(a.table, b.table) ||
    compareStrings(a.column, b.column)
  );
}

function compareIdentities(a: ForeignKeyIdentity, b: ForeignKeyIdentity): number {
  return (
    compareStrings(a.schema, b.schema) ||
    compareStrings(a.table, b.table) ||
    compareStrings(a.constraint, b.constraint)
  );
}

function compareSteps(a: UpdateCascadeStep, b: UpdateCascadeStep): number {
  return (
    compareColumnRefs(a.from, b.from) ||
    compareColumnRefs(a.to, b.to) ||
    compareIdentities(a.constraint, b.constraint)
  );
}

function comparePaths(a: readonly UpdateCascadeStep[], b: readonly UpdateCascadeStep[]): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const order = compareSteps(a[i]!, b[i]!);
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

function columnKey(ref: ColumnRef): string {
  return JSON.stringify([ref.schema, ref.table, ref.column]);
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

function buildCascadeGraph(foreignKeys: readonly ForeignKeyDefinition[]): CascadeGraph {
  const nodes = new Map<string, ColumnRef>();
  const outgoing = new Map<string, CascadeEdge[]>();
  for (const fk of foreignKeys) {
    if (fk.onUpdate !== 'CASCADE') continue;
    const constraint: ForeignKeyIdentity = {
      schema: fk.schema,
      table: fk.table,
      constraint: fk.constraint,
      columns: fk.columns,
      referencedSchema: fk.referencedSchema,
      referencedTable: fk.referencedTable,
      referencedColumns: fk.referencedColumns,
    };
    for (let i = 0; i < fk.columns.length; i++) {
      const from: ColumnRef = {
        schema: fk.referencedSchema,
        table: fk.referencedTable,
        column: fk.referencedColumns[i]!,
      };
      const to: ColumnRef = {
        schema: fk.schema,
        table: fk.table,
        column: fk.columns[i]!,
      };
      const fromKey = columnKey(from);
      const toKey = columnKey(to);
      if (!nodes.has(fromKey)) nodes.set(fromKey, from);
      if (!nodes.has(toKey)) nodes.set(toKey, to);
      let edges = outgoing.get(fromKey);
      if (!edges) {
        edges = [];
        outgoing.set(fromKey, edges);
      }
      edges.push({ toKey, step: { from, to, constraint } });
    }
  }
  for (const edges of outgoing.values()) {
    edges.sort((a, b) => compareSteps(a.step, b.step));
  }
  return { nodes, outgoing };
}

function collectReachable(
  graph: CascadeGraph,
  sourceKey: string,
  budget: { steps: number },
): Set<string> {
  const visited = new Set<string>();
  const initialEdges = graph.outgoing.get(sourceKey);
  if (!initialEdges) return visited;
  const queue: string[] = [];
  for (const edge of initialEdges) {
    budget.steps++;
    if (budget.steps > MAX_TRAVERSAL_STEPS) throw new Error('traversal limit exceeded');
    if (edge.toKey === sourceKey || visited.has(edge.toKey)) continue;
    visited.add(edge.toKey);
    queue.push(edge.toKey);
  }
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index]!;
    const edges = graph.outgoing.get(current);
    if (!edges) continue;
    for (const edge of edges) {
      budget.steps++;
      if (budget.steps > MAX_TRAVERSAL_STEPS) throw new Error('traversal limit exceeded');
      if (edge.toKey === sourceKey || visited.has(edge.toKey)) continue;
      visited.add(edge.toKey);
      queue.push(edge.toKey);
    }
  }
  return visited;
}

function collectShortestWitnesses(
  graph: CascadeGraph,
  sourceKey: string,
  budget: { steps: number },
): Map<string, readonly UpdateCascadeStep[]> {
  const distances = new Map<string, number>();
  const witnesses = new Map<string, readonly UpdateCascadeStep[]>();
  const startEdges = graph.outgoing.get(sourceKey);
  if (!startEdges) return witnesses;

  let frontier: string[] = [];
  for (const edge of startEdges) {
    budget.steps++;
    if (budget.steps > MAX_TRAVERSAL_STEPS) throw new Error('traversal limit exceeded');
    if (edge.toKey === sourceKey) continue;
    const candidate: readonly UpdateCascadeStep[] = [edge.step];
    const existing = witnesses.get(edge.toKey);
    if (!existing) {
      distances.set(edge.toKey, 1);
      witnesses.set(edge.toKey, candidate);
      frontier.push(edge.toKey);
    } else if (comparePaths(candidate, existing) < 0) {
      witnesses.set(edge.toKey, candidate);
    }
  }

  let depth = 1;
  while (frontier.length > 0) {
    const nextFrontier: string[] = [];
    for (const current of frontier) {
      const edges = graph.outgoing.get(current);
      if (!edges) continue;
      const prefix = witnesses.get(current)!;
      for (const edge of edges) {
        budget.steps++;
        if (budget.steps > MAX_TRAVERSAL_STEPS) throw new Error('traversal limit exceeded');
        if (edge.toKey === sourceKey) continue;
        const candidate: readonly UpdateCascadeStep[] = [...prefix, edge.step];
        const knownDistance = distances.get(edge.toKey);
        if (knownDistance === undefined) {
          distances.set(edge.toKey, depth + 1);
          witnesses.set(edge.toKey, candidate);
          nextFrontier.push(edge.toKey);
        } else if (
          knownDistance === depth + 1 &&
          comparePaths(candidate, witnesses.get(edge.toKey)!) < 0
        ) {
          witnesses.set(edge.toKey, candidate);
        }
      }
    }
    frontier = nextFrontier;
    depth++;
  }

  return witnesses;
}

/**
 * Finds newly reachable downstream column updates propagated through chains of
 * explicit `ON UPDATE CASCADE` foreign keys beyond a direct edge. Performs no
 * SQL execution, database access, or I/O.
 */
export function findMigrationUpdateCascadePaths(
  input: MigrationForeignKeyInput,
): MigrationUpdateCascadePathsResult {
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

  const beforeGraph = buildCascadeGraph(beforeFks);
  const afterGraph = buildCascadeGraph(afterFks);
  const budget = { steps: 0 };

  const sourceKeys = [...afterGraph.outgoing.keys()].sort((a, b) =>
    compareColumnRefs(afterGraph.nodes.get(a)!, afterGraph.nodes.get(b)!),
  );

  const diagnostics: MigrationUpdateCascadePathDiagnostic[] = [];
  for (const sourceKey of sourceKeys) {
    const beforeReachable = collectReachable(beforeGraph, sourceKey, budget);
    const afterWitnesses = collectShortestWitnesses(afterGraph, sourceKey, budget);
    const targetKeys = [...afterWitnesses.keys()].sort((a, b) =>
      compareColumnRefs(afterGraph.nodes.get(a)!, afterGraph.nodes.get(b)!),
    );
    const source = afterGraph.nodes.get(sourceKey)!;
    for (const targetKey of targetKeys) {
      const path = afterWitnesses.get(targetKey)!;
      if (path.length < 2) continue;
      if (beforeReachable.has(targetKey)) continue;
      diagnostics.push({
        code: 'new-update-cascade-path',
        source,
        target: afterGraph.nodes.get(targetKey)!,
        path,
        sources,
      });
      if (diagnostics.length > MAX_DIAGNOSTICS) throw new Error('output limit exceeded');
    }
  }

  return {
    conclusive: true,
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
