/**
 * Offline traversal of caller-normalized column-level view projection edges
 * from a single changed base table column to surviving view outputs.
 * Performs no SQL parsing, SQL evaluation, database access, or I/O.
 */
import type { ColumnIdentity, MigrationSource } from './migration-column-delta.js';
import type { ViewIdentity } from './migration-view-dependencies.js';

export type ColumnRef =
  | {
      readonly kind: 'table';
      readonly schema: string;
      readonly table: string;
      readonly column: string;
    }
  | {
      readonly kind: 'view';
      readonly schema: string;
      readonly view: string;
      readonly column: string;
    };

export interface ViewOutputIdentity extends ViewIdentity {
  readonly column: string;
}

export type ProjectionKind = 'passthrough' | 'cast' | 'computed' | 'missing-metadata';

export interface ViewColumnProjectionEdge {
  readonly from: ColumnRef;
  readonly to: ViewOutputIdentity;
  readonly kind: ProjectionKind;
}

export interface ViewColumnProjectionInventory {
  readonly complete: boolean;
  readonly edges: readonly ViewColumnProjectionEdge[];
}

export interface ChangedBaseColumn {
  readonly column: ColumnIdentity;
  readonly previousType: string;
  readonly nextType: string;
}

export interface TraversalLimits {
  readonly maxDepth?: number;
  readonly maxVisits?: number;
}

export interface MigrationViewTypeLineageInput {
  readonly changedColumn: ChangedBaseColumn;
  readonly projections: ViewColumnProjectionInventory;
  readonly sources: readonly MigrationSource[];
  readonly limits?: TraversalLimits;
}

export interface LineageWitnessStep {
  readonly from: ColumnRef;
  readonly to: ViewOutputIdentity;
  readonly kind: 'passthrough';
}

export interface AffectedViewOutputDiagnostic {
  readonly code: 'view-output-type-lineage';
  readonly sourceColumn: ColumnIdentity;
  readonly previousType: string;
  readonly nextType: string;
  readonly output: ViewOutputIdentity;
  readonly witness: readonly LineageWitnessStep[];
  readonly sources: readonly MigrationSource[];
}

export type LineageUncertainty =
  | {
      readonly code: 'incomplete-inventory';
    }
  | {
      readonly code: 'missing-metadata';
      readonly from: ColumnRef;
      readonly to: ViewOutputIdentity;
    }
  | {
      readonly code: 'depth-limit-exceeded';
      readonly at: ColumnRef;
      readonly maxDepth: number;
    }
  | {
      readonly code: 'visit-limit-exceeded';
      readonly maxVisits: number;
    };

export interface MigrationViewTypeLineageResult {
  readonly status: 'complete' | 'uncertain';
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel?: 'static_tool';
  };
  readonly diagnostics: readonly AffectedViewOutputDiagnostic[];
  readonly uncertainties: readonly LineageUncertainty[];
}

const VERSION = '1.0.0';
const MAX_EDGES = 10000;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_SOURCES = 100;
const MAX_SOURCE_PATH_LENGTH = 512;
const DEFAULT_MAX_DEPTH = 32;
const MAX_ALLOWED_DEPTH = 64;
const DEFAULT_MAX_VISITS = 1000;
const MAX_ALLOWED_VISITS = 10000;

const VALID_PROJECTION_KINDS = new Set<ProjectionKind>([
  'passthrough',
  'cast',
  'computed',
  'missing-metadata',
]);

const UNCERTAINTY_ORDER: Record<LineageUncertainty['code'], number> = {
  'incomplete-inventory': 0,
  'missing-metadata': 1,
  'depth-limit-exceeded': 2,
  'visit-limit-exceeded': 3,
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateText(value: unknown, errorMessage: string): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > MAX_IDENTIFIER_LENGTH ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  ) {
    throw new Error(errorMessage);
  }
  return value;
}

function validateColumnIdentity(value: unknown): ColumnIdentity {
  if (!isPlainRecord(value)) {
    throw new Error('invalid identity');
  }
  return {
    schema: validateText(value.schema, 'invalid identity'),
    table: validateText(value.table, 'invalid identity'),
    column: validateText(value.column, 'invalid identity'),
  };
}

function validateViewOutputIdentity(value: unknown): ViewOutputIdentity {
  if (!isPlainRecord(value)) {
    throw new Error('invalid identity');
  }
  return {
    schema: validateText(value.schema, 'invalid identity'),
    view: validateText(value.view, 'invalid identity'),
    column: validateText(value.column, 'invalid identity'),
  };
}

function validateColumnRef(value: unknown): ColumnRef {
  if (!isPlainRecord(value)) {
    throw new Error('invalid column reference');
  }
  if (value.kind === 'table') {
    return {
      kind: 'table',
      schema: validateText(value.schema, 'invalid identity'),
      table: validateText(value.table, 'invalid identity'),
      column: validateText(value.column, 'invalid identity'),
    };
  }
  if (value.kind === 'view') {
    return {
      kind: 'view',
      schema: validateText(value.schema, 'invalid identity'),
      view: validateText(value.view, 'invalid identity'),
      column: validateText(value.column, 'invalid identity'),
    };
  }
  throw new Error('invalid column reference');
}

function cloneColumnRef(ref: ColumnRef): ColumnRef {
  return ref.kind === 'table'
    ? { kind: 'table', schema: ref.schema, table: ref.table, column: ref.column }
    : { kind: 'view', schema: ref.schema, view: ref.view, column: ref.column };
}

function refKey(ref: ColumnRef): string {
  return ref.kind === 'table'
    ? JSON.stringify(['table', ref.schema, ref.table, ref.column])
    : JSON.stringify(['view', ref.schema, ref.view, ref.column]);
}

function outputKey(output: ViewOutputIdentity): string {
  return JSON.stringify([output.schema, output.view, output.column]);
}

function edgeKey(edge: ViewColumnProjectionEdge): string {
  return JSON.stringify([refKey(edge.from), edge.to.schema, edge.to.view, edge.to.column]);
}

function validateSources(sources: unknown): readonly MigrationSource[] {
  if (!Array.isArray(sources) || sources.length === 0 || sources.length > MAX_SOURCES) {
    throw new Error('invalid input');
  }
  const normalized = Array.from(sources, (source: unknown) => {
    if (!isPlainRecord(source)) {
      throw new Error('invalid source');
    }
    const { path, line } = source;
    if (
      typeof path !== 'string' ||
      path.length > MAX_SOURCE_PATH_LENGTH ||
      !/^[A-Za-z0-9_./-]+$/.test(path) ||
      path.split('/').some((part) => !part || part === '.' || part === '..') ||
      typeof line !== 'number' ||
      !Number.isSafeInteger(line) ||
      line < 1
    ) {
      throw new Error('invalid source');
    }
    return { path, line };
  }).sort((a, b) => compareStrings(a.path, b.path) || a.line - b.line);

  for (let i = 1; i < normalized.length; i++) {
    if (
      normalized[i]!.path === normalized[i - 1]!.path &&
      normalized[i]!.line === normalized[i - 1]!.line
    ) {
      throw new Error('invalid source');
    }
  }
  return normalized;
}

function validateLimits(value: unknown): { maxDepth: number; maxVisits: number } {
  if (value === undefined) {
    return { maxDepth: DEFAULT_MAX_DEPTH, maxVisits: DEFAULT_MAX_VISITS };
  }
  if (!isPlainRecord(value)) {
    throw new Error('invalid traversal limit');
  }
  const maxDepth = value.maxDepth === undefined ? DEFAULT_MAX_DEPTH : value.maxDepth;
  const maxVisits = value.maxVisits === undefined ? DEFAULT_MAX_VISITS : value.maxVisits;

  if (
    typeof maxDepth !== 'number' ||
    !Number.isSafeInteger(maxDepth) ||
    maxDepth < 1 ||
    maxDepth > MAX_ALLOWED_DEPTH
  ) {
    throw new Error('invalid traversal limit');
  }
  if (
    typeof maxVisits !== 'number' ||
    !Number.isSafeInteger(maxVisits) ||
    maxVisits < 1 ||
    maxVisits > MAX_ALLOWED_VISITS
  ) {
    throw new Error('invalid traversal limit');
  }
  return { maxDepth, maxVisits };
}

function validateProjections(value: unknown): {
  complete: boolean;
  adjacency: Map<string, ViewColumnProjectionEdge[]>;
} {
  if (
    !isPlainRecord(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.edges) ||
    value.edges.length > MAX_EDGES
  ) {
    throw new Error('invalid projection inventory');
  }

  const seenEdges = new Set<string>();
  const adjacency = new Map<string, ViewColumnProjectionEdge[]>();

  for (let i = 0; i < value.edges.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value.edges, i)) {
      throw new Error('invalid projection edge');
    }
    const raw = value.edges[i];
    if (!isPlainRecord(raw)) {
      throw new Error('invalid projection edge');
    }
    const kind = raw.kind;
    if (typeof kind !== 'string' || !VALID_PROJECTION_KINDS.has(kind as ProjectionKind)) {
      throw new Error('invalid projection kind');
    }
    const edge: ViewColumnProjectionEdge = {
      from: validateColumnRef(raw.from),
      to: validateViewOutputIdentity(raw.to),
      kind: kind as ProjectionKind,
    };
    const key = edgeKey(edge);
    if (seenEdges.has(key)) {
      throw new Error('conflicting projection edge');
    }
    seenEdges.add(key);

    const fromKey = refKey(edge.from);
    let list = adjacency.get(fromKey);
    if (!list) {
      list = [];
      adjacency.set(fromKey, list);
    }
    list.push(edge);
  }

  for (const list of adjacency.values()) {
    list.sort((a, b) => compareStrings(outputKey(a.to), outputKey(b.to)));
  }

  return { complete: value.complete, adjacency };
}

function compareDiagnostics(
  a: AffectedViewOutputDiagnostic,
  b: AffectedViewOutputDiagnostic,
): number {
  return (
    compareStrings(a.output.schema, b.output.schema) ||
    compareStrings(a.output.view, b.output.view) ||
    compareStrings(a.output.column, b.output.column)
  );
}

function compareUncertainties(a: LineageUncertainty, b: LineageUncertainty): number {
  const codeCmp = UNCERTAINTY_ORDER[a.code] - UNCERTAINTY_ORDER[b.code];
  if (codeCmp !== 0) return codeCmp;
  if (a.code === 'missing-metadata' && b.code === 'missing-metadata') {
    return (
      compareStrings(refKey(a.from), refKey(b.from)) ||
      compareStrings(outputKey(a.to), outputKey(b.to))
    );
  }
  if (a.code === 'depth-limit-exceeded' && b.code === 'depth-limit-exceeded') {
    return compareStrings(refKey(a.at), refKey(b.at));
  }
  return 0;
}

/**
 * Tracks a single changed base column type through direct `passthrough` view
 * projection edges and reports a deterministic shortest witness for each
 * surviving view output. Stops at `cast`, `computed`, and `missing-metadata`
 * edges. Distinguishes uncertainty (incomplete inventory, missing metadata, or
 * exceeded traversal bounds) from having no dependent outputs.
 *
 * `provenance.maxEvidenceLevel: 'static_tool'` is only assigned when the
 * caller supplies validated sources and a complete projection inventory.
 */
export function traceMigrationViewTypeLineage(
  input: MigrationViewTypeLineageInput,
): MigrationViewTypeLineageResult {
  if (!isPlainRecord(input)) {
    throw new Error('invalid input');
  }

  const sources = validateSources(input.sources);
  const limits = validateLimits(input.limits);

  if (!isPlainRecord(input.changedColumn)) {
    throw new Error('invalid changed column');
  }
  const sourceColumn = validateColumnIdentity(input.changedColumn.column);
  const previousType = validateText(input.changedColumn.previousType, 'invalid column type');
  const nextType = validateText(input.changedColumn.nextType, 'invalid column type');
  if (previousType === nextType) {
    throw new Error('unchanged column type');
  }

  const { complete: inventoryComplete, adjacency } = validateProjections(input.projections);

  const diagnostics: AffectedViewOutputDiagnostic[] = [];
  const uncertainties: LineageUncertainty[] = [];
  const seenUncertainties = new Set<string>();

  const addUncertainty = (entry: LineageUncertainty): void => {
    const key = JSON.stringify(entry);
    if (!seenUncertainties.has(key)) {
      seenUncertainties.add(key);
      uncertainties.push(entry);
    }
  };

  if (!inventoryComplete) {
    addUncertainty({ code: 'incomplete-inventory' });
  }

  const startRef: ColumnRef = {
    kind: 'table',
    schema: sourceColumn.schema,
    table: sourceColumn.table,
    column: sourceColumn.column,
  };

  const visited = new Set<string>([refKey(startRef)]);
  const queue: {
    readonly ref: ColumnRef;
    readonly depth: number;
    readonly witness: readonly LineageWitnessStep[];
  }[] = [{ ref: startRef, depth: 0, witness: [] }];

  let hitVisitLimit = false;

  for (let index = 0; index < queue.length && !hitVisitLimit; index++) {
    const current = queue[index]!;
    const outgoing = adjacency.get(refKey(current.ref));
    if (!outgoing || outgoing.length === 0) {
      continue;
    }

    if (current.depth >= limits.maxDepth) {
      const hasRelevantEdge = outgoing.some(
        (edge) => edge.kind === 'passthrough' || edge.kind === 'missing-metadata',
      );
      if (hasRelevantEdge) {
        addUncertainty({
          code: 'depth-limit-exceeded',
          at: cloneColumnRef(current.ref),
          maxDepth: limits.maxDepth,
        });
      }
      continue;
    }

    for (const edge of outgoing) {
      if (edge.kind === 'cast' || edge.kind === 'computed') {
        continue;
      }

      if (edge.kind === 'missing-metadata') {
        addUncertainty({
          code: 'missing-metadata',
          from: cloneColumnRef(edge.from),
          to: { ...edge.to },
        });
        continue;
      }

      const toRef: ColumnRef = {
        kind: 'view',
        schema: edge.to.schema,
        view: edge.to.view,
        column: edge.to.column,
      };
      const toKey = refKey(toRef);
      if (visited.has(toKey)) {
        continue;
      }

      if (visited.size >= limits.maxVisits) {
        addUncertainty({ code: 'visit-limit-exceeded', maxVisits: limits.maxVisits });
        hitVisitLimit = true;
        break;
      }

      visited.add(toKey);
      const nextWitness: readonly LineageWitnessStep[] = [
        ...current.witness,
        {
          from: cloneColumnRef(edge.from),
          to: { ...edge.to },
          kind: 'passthrough',
        },
      ];

      diagnostics.push({
        code: 'view-output-type-lineage',
        sourceColumn: { ...sourceColumn },
        previousType,
        nextType,
        output: { ...edge.to },
        witness: nextWitness,
        sources: sources.map((source) => ({ ...source })),
      });

      queue.push({
        ref: toRef,
        depth: current.depth + 1,
        witness: nextWitness,
      });
    }
  }

  diagnostics.sort(compareDiagnostics);
  uncertainties.sort(compareUncertainties);

  const status: 'complete' | 'uncertain' = uncertainties.length === 0 ? 'complete' : 'uncertain';

  return {
    status,
    provenance: {
      validatorVersion: VERSION,
      ...(inventoryComplete ? { maxEvidenceLevel: 'static_tool' as const } : {}),
    },
    diagnostics,
    uncertainties,
  };
}
