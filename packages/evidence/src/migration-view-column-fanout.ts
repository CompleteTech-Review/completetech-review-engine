/** Offline, bounded column-level lineage comparison for downstream view outputs. */
import {
  compareMigrationColumns,
  type ColumnIdentity,
  type MigrationColumnInput,
  type MigrationSource,
} from './migration-column-delta.js';

export interface ViewOutputIdentity {
  readonly schema: string;
  readonly view: string;
  readonly column: string;
}

export type LineageSource =
  | { readonly kind: 'base'; readonly column: ColumnIdentity }
  | { readonly kind: 'view'; readonly output: ViewOutputIdentity };

export interface ViewColumnLineageEdge {
  readonly output: ViewOutputIdentity;
  readonly source: LineageSource;
}

export interface ViewColumnLineageInventory {
  readonly complete: boolean;
  readonly outputs: readonly ViewOutputIdentity[];
  readonly edges: readonly ViewColumnLineageEdge[];
}

export interface MigrationViewColumnFanoutInput extends MigrationColumnInput {
  readonly beforeLineage: ViewColumnLineageInventory;
  readonly afterLineage: ViewColumnLineageInventory;
}

export interface LineageWitnessStep {
  readonly output: ViewOutputIdentity;
  readonly source: LineageSource;
}

export interface LostViewColumnSource {
  readonly column: ColumnIdentity;
  readonly witness: readonly LineageWitnessStep[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationViewColumnFanoutDiagnostic {
  readonly code: 'lost-view-column-source' | 'unresolved-view-column-lineage';
  readonly output: ViewOutputIdentity;
  readonly lostSources?: readonly LostViewColumnSource[];
  readonly witness?: readonly LineageWitnessStep[];
}

export interface MigrationViewColumnFanoutResult {
  readonly provenance: {
    readonly validatorVersion: string;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationViewColumnFanoutDiagnostic[];
}

const LIMIT = 10000;
const MAX_IDENTIFIER_LENGTH = 256;
const VERSION = '1.0.0';

type Reference =
  | { readonly kind: 'base'; readonly column: ColumnIdentity }
  | { readonly kind: 'view'; readonly output: ViewOutputIdentity };
type Graph = {
  outputs: Map<string, ViewOutputIdentity>;
  edges: Map<string, ViewColumnLineageEdge[]>;
};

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
function column(value: ColumnIdentity): ColumnIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  return { schema: part(value.schema), table: part(value.table), column: part(value.column) };
}
function output(value: ViewOutputIdentity): ViewOutputIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  return { schema: part(value.schema), view: part(value.view), column: part(value.column) };
}
function outputKey(value: ViewOutputIdentity): string {
  return JSON.stringify([value.schema, value.view, value.column]);
}
function columnKey(value: ColumnIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}
function refKey(value: Reference): string {
  return value.kind === 'base' ? `b:${columnKey(value.column)}` : `v:${outputKey(value.output)}`;
}
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function compareOutput(a: ViewOutputIdentity, b: ViewOutputIdentity): number {
  return cmp(a.schema, b.schema) || cmp(a.view, b.view) || cmp(a.column, b.column);
}
function edgeKey(edge: ViewColumnLineageEdge): string {
  return `${outputKey(edge.output)}=>${refKey(edge.source)}`;
}

function inventory(value: ViewColumnLineageInventory): Graph {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.outputs) ||
    !Array.isArray(value.edges) ||
    value.outputs.length > LIMIT ||
    value.edges.length > LIMIT
  )
    throw new Error('invalid lineage inventory');
  if (!value.complete) throw new Error('incomplete lineage inventory');
  const outputs = new Map<string, ViewOutputIdentity>();
  for (let i = 0; i < value.outputs.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value.outputs, i))
      throw new Error('invalid output inventory');
    const id = output(value.outputs[i]!);
    const key = outputKey(id);
    if (outputs.has(key)) throw new Error('duplicate output column');
    outputs.set(key, id);
  }
  const edges = new Map<string, ViewColumnLineageEdge[]>();
  const seen = new Set<string>();
  for (let i = 0; i < value.edges.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value.edges, i))
      throw new Error('invalid lineage edge');
    const raw = value.edges[i];
    if (
      !raw ||
      typeof raw !== 'object' ||
      Array.isArray(raw) ||
      !raw.source ||
      typeof raw.source !== 'object' ||
      Array.isArray(raw.source)
    )
      throw new Error('invalid lineage edge');
    const out = output(raw.output);
    const outKey = outputKey(out);
    if (!outputs.has(outKey)) throw new Error('lineage output missing from inventory');
    let source: Reference;
    if (raw.source.kind === 'base') source = { kind: 'base', column: column(raw.source.column) };
    else if (raw.source.kind === 'view') {
      const upstream = output(raw.source.output);
      source = { kind: 'view', output: upstream };
    } else throw new Error('invalid lineage source');
    const edge: ViewColumnLineageEdge = { output: out, source };
    const key = edgeKey(edge);
    if (seen.has(key)) throw new Error('duplicate lineage edge');
    seen.add(key);
    const list = edges.get(outKey) ?? [];
    list.push(edge);
    edges.set(outKey, list);
  }
  for (const list of edges.values()) list.sort((a, b) => cmp(refKey(a.source), refKey(b.source)));
  return { outputs, edges };
}

/** Compare complete caller-normalized inventories. No SQL parsing, I/O, or runtime wiring is performed. */
export function compareMigrationViewColumnFanout(
  input: MigrationViewColumnFanoutInput,
): MigrationViewColumnFanoutResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const columns = compareMigrationColumns({
    before: input.before,
    after: input.after,
    renames: input.renames,
    sources: input.sources,
  });
  const before = inventory(input.beforeLineage);
  const after = inventory(input.afterLineage);
  const removed = new Map<
    string,
    { column: ColumnIdentity; sources: readonly MigrationSource[] }
  >();
  for (const d of columns.diagnostics)
    if (d.code === 'removed-column')
      removed.set(columnKey(d.column), { column: d.column, sources: d.sources });
  const sortedEdges = (graph: Graph, id: ViewOutputIdentity) =>
    graph.edges.get(outputKey(id)) ?? [];
  let traversalBudget = 100000;

  type Trace = {
    lost: Map<
      string,
      { column: ColumnIdentity; witness: LineageWitnessStep[]; sources: readonly MigrationSource[] }
    >;
    unresolved: LineageWitnessStep[] | null;
    intact: Set<string>;
  };
  function trace(graph: Graph, start: ViewOutputIdentity): Trace {
    const lost = new Map<
      string,
      { column: ColumnIdentity; witness: LineageWitnessStep[]; sources: readonly MigrationSource[] }
    >();
    const intact = new Set<string>();
    let unresolved: LineageWitnessStep[] | null = null;
    const queue: { id: ViewOutputIdentity; path: LineageWitnessStep[]; seen: Set<string> }[] = [
      { id: start, path: [], seen: new Set() },
    ];
    while (queue.length) {
      const current = queue.shift()!;
      const key = outputKey(current.id);
      if (current.seen.has(key)) {
        if (unresolved === null) unresolved = current.path;
        continue;
      }
      if (traversalBudget <= 0) {
        unresolved ??= current.path;
        break;
      }
      traversalBudget--;
      const edges = sortedEdges(graph, current.id);
      if (!edges.length) {
        unresolved ??= current.path;
        continue;
      }
      const seen = new Set(current.seen);
      seen.add(key);
      for (const edge of edges) {
        if (traversalBudget <= 0) {
          unresolved ??= current.path;
          queue.length = 0;
          break;
        }
        traversalBudget--;
        const path = [...current.path, { output: edge.output, source: edge.source }];
        if (edge.source.kind === 'base') {
          const ck = columnKey(edge.source.column);
          if (removed.has(ck)) {
            const prior = lost.get(ck);
            if (
              !prior ||
              path.length < prior.witness.length ||
              (path.length === prior.witness.length &&
                JSON.stringify(path) < JSON.stringify(prior.witness))
            )
              lost.set(ck, {
                column: edge.source.column,
                witness: path,
                sources: removed.get(ck)!.sources,
              });
          } else intact.add(ck);
        } else queue.push({ id: edge.source.output, path, seen });
      }
    }
    return { lost, unresolved, intact };
  }
  function redirected(item: { column: ColumnIdentity; witness: LineageWitnessStep[] }): boolean {
    const lostKey = columnKey(item.column);
    for (const step of item.witness) {
      const nextEdges = sortedEdges(after, step.output);
      if (
        nextEdges.some(
          (edge) => edge.source.kind === 'base' && columnKey(edge.source.column) === lostKey,
        )
      )
        continue;
      if (
        nextEdges.some((edge) => {
          if (edge.source.kind === 'base') return !removed.has(columnKey(edge.source.column));
          return trace(after, edge.source.output).intact.size > 0;
        })
      )
        return true;
    }
    return false;
  }
  const diagnostics: MigrationViewColumnFanoutDiagnostic[] = [];
  const candidates = [...after.outputs]
    .filter(([key]) => before.outputs.has(key))
    .map(([, id]) => id)
    .sort(compareOutput);
  for (const id of candidates) {
    const oldTrace = trace(before, id);
    const newTrace = trace(after, id);
    const affected = [...oldTrace.lost.values()]
      .filter((item) => !redirected(item))
      .sort((a, b) => cmp(columnKey(a.column), columnKey(b.column)));
    if (affected.length)
      diagnostics.push({
        code: 'lost-view-column-source',
        output: id,
        lostSources: affected.map((x) => ({
          column: x.column,
          witness: x.witness,
          sources: x.sources,
        })),
      });
    const unresolved = oldTrace.unresolved ?? newTrace.unresolved;
    if (unresolved)
      diagnostics.push({ code: 'unresolved-view-column-lineage', output: id, witness: unresolved });
  }
  diagnostics.sort((a, b) => compareOutput(a.output, b.output) || cmp(a.code, b.code));
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
