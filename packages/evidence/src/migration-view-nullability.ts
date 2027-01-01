/**
 * Offline traversal of caller-normalized non-null guarantee loss from changed
 * base table columns through retained view columns connected by direct lineage
 * edges. Performs no SQL parsing, SQL evaluation, database access, or
 * automatic migration advice.
 */
import type { ColumnIdentity, MigrationSource } from './migration-column-delta.js';
import type {
  ColumnRef,
  TraversalLimits,
  ViewOutputIdentity,
} from './migration-view-type-lineage.js';

export type NullabilityState = 'not-null' | 'nullable';

export type NullabilityProjectionKind = 'direct' | 'expression' | 'outer-join' | 'unknown';

export interface ChangedBaseColumnNullability {
  readonly column: ColumnIdentity;
  readonly previousNullability: 'not-null';
  readonly nextNullability: 'nullable';
}

export interface ViewOutputNullabilityEntry {
  readonly output: ViewOutputIdentity;
  readonly nullability: NullabilityState;
}

export interface ViewOutputNullabilityInventory {
  readonly complete: boolean;
  readonly outputs: readonly ViewOutputNullabilityEntry[];
}

export interface ViewOutputCorrespondence {
  readonly before: ViewOutputIdentity;
  readonly after: ViewOutputIdentity;
}

export interface NullabilityProjectionEdge {
  readonly from: ColumnRef;
  readonly to: ViewOutputIdentity;
  readonly kind: NullabilityProjectionKind;
}

export interface NullabilityProjectionInventory {
  readonly complete: boolean;
  readonly edges: readonly NullabilityProjectionEdge[];
}

export interface MigrationViewNullabilityInput {
  readonly changedColumns: readonly ChangedBaseColumnNullability[];
  readonly beforeOutputs: ViewOutputNullabilityInventory;
  readonly correspondence: readonly ViewOutputCorrespondence[];
  readonly projections: NullabilityProjectionInventory;
  readonly sources: readonly MigrationSource[];
  readonly limits?: TraversalLimits;
}

export interface NullabilityWitnessStep {
  readonly from: ColumnRef;
  readonly to: ViewOutputIdentity;
  readonly kind: 'direct';
}

export interface ChangedSourceNullability {
  readonly column: ColumnIdentity;
  readonly previousNullability: 'not-null';
  readonly nextNullability: 'nullable';
  readonly sources: readonly MigrationSource[];
}

export interface AffectedViewOutputNullabilityDiagnostic {
  readonly code: 'view-output-nullability-loss';
  readonly sourceColumn: ColumnIdentity;
  readonly previousNullability: 'not-null';
  readonly nextNullability: 'nullable';
  readonly previousOutput: ViewOutputIdentity;
  readonly output: ViewOutputIdentity;
  readonly witness: readonly NullabilityWitnessStep[];
  readonly sources: readonly MigrationSource[];
}

export type NullabilityUncertainty =
  | {
      readonly code: 'incomplete-inventory';
      readonly inventory: 'before-outputs' | 'projections';
    }
  | {
      readonly code: 'unassessed-expression';
      readonly from: ColumnRef;
      readonly to: ViewOutputIdentity;
    }
  | {
      readonly code: 'unassessed-outer-join';
      readonly from: ColumnRef;
      readonly to: ViewOutputIdentity;
    }
  | {
      readonly code: 'unassessed-transformation';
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

export interface MigrationViewNullabilityResult {
  readonly status: 'complete' | 'uncertain';
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel?: 'static_tool';
  };
  readonly changedSources: readonly ChangedSourceNullability[];
  readonly diagnostics: readonly AffectedViewOutputNullabilityDiagnostic[];
  readonly uncertainties: readonly NullabilityUncertainty[];
}

const VERSION = '1.0.0';
const MAX_CHANGED_COLUMNS = 1000;
const MAX_OUTPUTS = 10000;
const MAX_CORRESPONDENCES = 10000;
const MAX_EDGES = 10000;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_SOURCES = 100;
const MAX_SOURCE_PATH_LENGTH = 512;
const DEFAULT_MAX_DEPTH = 32;
const MAX_ALLOWED_DEPTH = 64;
const DEFAULT_MAX_VISITS = 1000;
const MAX_ALLOWED_VISITS = 10000;

const VALID_NULLABILITY_STATES = new Set<NullabilityState>(['not-null', 'nullable']);
const VALID_PROJECTION_KINDS = new Set<NullabilityProjectionKind>([
  'direct',
  'expression',
  'outer-join',
  'unknown',
]);

const UNCERTAINTY_ORDER: Record<NullabilityUncertainty['code'], number> = {
  'incomplete-inventory': 0,
  'unassessed-expression': 1,
  'unassessed-outer-join': 2,
  'unassessed-transformation': 3,
  'depth-limit-exceeded': 4,
  'visit-limit-exceeded': 5,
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

function columnKey(column: ColumnIdentity): string {
  return JSON.stringify([column.schema, column.table, column.column]);
}

function refKey(ref: ColumnRef): string {
  return ref.kind === 'table'
    ? JSON.stringify(['table', ref.schema, ref.table, ref.column])
    : JSON.stringify(['view', ref.schema, ref.view, ref.column]);
}

function outputKey(output: ViewOutputIdentity): string {
  return JSON.stringify([output.schema, output.view, output.column]);
}

function edgeKey(edge: NullabilityProjectionEdge): string {
  return JSON.stringify([refKey(edge.from), edge.to.schema, edge.to.view, edge.to.column]);
}

function compareColumnIdentities(a: ColumnIdentity, b: ColumnIdentity): number {
  return (
    compareStrings(a.schema, b.schema) ||
    compareStrings(a.table, b.table) ||
    compareStrings(a.column, b.column)
  );
}

function compareOutputs(a: ViewOutputIdentity, b: ViewOutputIdentity): number {
  return (
    compareStrings(a.schema, b.schema) ||
    compareStrings(a.view, b.view) ||
    compareStrings(a.column, b.column)
  );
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

function validateChangedColumns(value: unknown): readonly ColumnIdentity[] {
  if (!Array.isArray(value) || value.length > MAX_CHANGED_COLUMNS) {
    throw new Error('invalid changed columns');
  }
  const seen = new Set<string>();
  const columns: ColumnIdentity[] = [];

  for (let i = 0; i < value.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) {
      throw new Error('invalid changed column');
    }
    const raw = value[i];
    if (!isPlainRecord(raw)) {
      throw new Error('invalid changed column');
    }
    if (raw.previousNullability !== 'not-null' || raw.nextNullability !== 'nullable') {
      throw new Error('invalid nullability transition');
    }
    const column = validateColumnIdentity(raw.column);
    const key = columnKey(column);
    if (seen.has(key)) {
      throw new Error('duplicate changed column');
    }
    seen.add(key);
    columns.push(column);
  }

  columns.sort(compareColumnIdentities);
  return columns;
}

function validateBeforeOutputs(value: unknown): {
  complete: boolean;
  nullabilityByOutput: Map<string, NullabilityState>;
} {
  if (
    !isPlainRecord(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.outputs) ||
    value.outputs.length > MAX_OUTPUTS
  ) {
    throw new Error('invalid output inventory');
  }

  const nullabilityByOutput = new Map<string, NullabilityState>();

  for (let i = 0; i < value.outputs.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value.outputs, i)) {
      throw new Error('invalid output entry');
    }
    const raw = value.outputs[i];
    if (!isPlainRecord(raw)) {
      throw new Error('invalid output entry');
    }
    const nullability = raw.nullability;
    if (
      typeof nullability !== 'string' ||
      !VALID_NULLABILITY_STATES.has(nullability as NullabilityState)
    ) {
      throw new Error('invalid nullability state');
    }
    const output = validateViewOutputIdentity(raw.output);
    const key = outputKey(output);
    if (nullabilityByOutput.has(key)) {
      throw new Error('duplicate output entry');
    }
    nullabilityByOutput.set(key, nullability as NullabilityState);
  }

  return { complete: value.complete, nullabilityByOutput };
}

function validateCorrespondence(value: unknown): Map<string, ViewOutputIdentity> {
  if (!Array.isArray(value) || value.length > MAX_CORRESPONDENCES) {
    throw new Error('invalid correspondence');
  }

  const seenBefore = new Set<string>();
  const beforeByAfter = new Map<string, ViewOutputIdentity>();

  for (let i = 0; i < value.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) {
      throw new Error('invalid correspondence');
    }
    const raw = value[i];
    if (!isPlainRecord(raw)) {
      throw new Error('invalid correspondence');
    }
    const before = validateViewOutputIdentity(raw.before);
    const after = validateViewOutputIdentity(raw.after);
    const beforeKey = outputKey(before);
    const afterKey = outputKey(after);
    if (seenBefore.has(beforeKey) || beforeByAfter.has(afterKey)) {
      throw new Error('conflicting correspondence');
    }
    seenBefore.add(beforeKey);
    beforeByAfter.set(afterKey, before);
  }

  return beforeByAfter;
}

function validateProjections(value: unknown): {
  complete: boolean;
  adjacency: Map<string, NullabilityProjectionEdge[]>;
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
  const adjacency = new Map<string, NullabilityProjectionEdge[]>();

  for (let i = 0; i < value.edges.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value.edges, i)) {
      throw new Error('invalid projection edge');
    }
    const raw = value.edges[i];
    if (!isPlainRecord(raw)) {
      throw new Error('invalid projection edge');
    }
    const kind = raw.kind;
    if (
      typeof kind !== 'string' ||
      !VALID_PROJECTION_KINDS.has(kind as NullabilityProjectionKind)
    ) {
      throw new Error('invalid projection kind');
    }
    const edge: NullabilityProjectionEdge = {
      from: validateColumnRef(raw.from),
      to: validateViewOutputIdentity(raw.to),
      kind: kind as NullabilityProjectionKind,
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
    list.sort((a, b) => compareOutputs(a.to, b.to));
  }

  return { complete: value.complete, adjacency };
}

function compareDiagnostics(
  a: AffectedViewOutputNullabilityDiagnostic,
  b: AffectedViewOutputNullabilityDiagnostic,
): number {
  return (
    compareColumnIdentities(a.sourceColumn, b.sourceColumn) || compareOutputs(a.output, b.output)
  );
}

function compareUncertainties(a: NullabilityUncertainty, b: NullabilityUncertainty): number {
  const codeCmp = UNCERTAINTY_ORDER[a.code] - UNCERTAINTY_ORDER[b.code];
  if (codeCmp !== 0) return codeCmp;
  if (a.code === 'incomplete-inventory' && b.code === 'incomplete-inventory') {
    return compareStrings(a.inventory, b.inventory);
  }
  if (
    (a.code === 'unassessed-expression' && b.code === 'unassessed-expression') ||
    (a.code === 'unassessed-outer-join' && b.code === 'unassessed-outer-join') ||
    (a.code === 'unassessed-transformation' && b.code === 'unassessed-transformation')
  ) {
    return compareStrings(refKey(a.from), refKey(b.from)) || compareOutputs(a.to, b.to);
  }
  if (a.code === 'depth-limit-exceeded' && b.code === 'depth-limit-exceeded') {
    return compareStrings(refKey(a.at), refKey(b.at));
  }
  return 0;
}

/**
 * Traces loss of a caller-normalized `not-null` guarantee from changed base
 * table columns through retained view outputs connected by `direct` projection
 * edges. Uses explicit output correspondence to follow renamed projections,
 * stops at already-nullable outputs, and leaves `expression`, `outer-join`,
 * and `unknown` edges unassessed as structured uncertainties.
 *
 * `provenance.maxEvidenceLevel: 'static_tool'` is only assigned when the
 * caller supplies validated sources and both `beforeOutputs.complete` and
 * `projections.complete` are `true`.
 */
export function traceMigrationViewNullability(
  input: MigrationViewNullabilityInput,
): MigrationViewNullabilityResult {
  if (!isPlainRecord(input)) {
    throw new Error('invalid input');
  }

  const sources = validateSources(input.sources);
  const limits = validateLimits(input.limits);
  const changedColumns = validateChangedColumns(input.changedColumns);
  const { complete: outputsComplete, nullabilityByOutput } = validateBeforeOutputs(
    input.beforeOutputs,
  );
  const beforeByAfter = validateCorrespondence(input.correspondence);
  const { complete: projectionsComplete, adjacency } = validateProjections(input.projections);

  const inventoryComplete = outputsComplete && projectionsComplete;

  const changedSources: ChangedSourceNullability[] = changedColumns.map((column) => ({
    column: { ...column },
    previousNullability: 'not-null',
    nextNullability: 'nullable',
    sources: sources.map((source) => ({ ...source })),
  }));

  const diagnostics: AffectedViewOutputNullabilityDiagnostic[] = [];
  const uncertainties: NullabilityUncertainty[] = [];
  const seenUncertainties = new Set<string>();

  const addUncertainty = (entry: NullabilityUncertainty): void => {
    const key = JSON.stringify(entry);
    if (!seenUncertainties.has(key)) {
      seenUncertainties.add(key);
      uncertainties.push(entry);
    }
  };

  if (!outputsComplete) {
    addUncertainty({ code: 'incomplete-inventory', inventory: 'before-outputs' });
  }
  if (!projectionsComplete) {
    addUncertainty({ code: 'incomplete-inventory', inventory: 'projections' });
  }

  for (const sourceColumn of changedColumns) {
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
      readonly witness: readonly NullabilityWitnessStep[];
    }[] = [{ ref: startRef, depth: 0, witness: [] }];

    let hitVisitLimit = false;

    for (let index = 0; index < queue.length && !hitVisitLimit; index++) {
      const current = queue[index]!;
      const outgoing = adjacency.get(refKey(current.ref));
      if (!outgoing || outgoing.length === 0) {
        continue;
      }

      if (current.depth >= limits.maxDepth) {
        addUncertainty({
          code: 'depth-limit-exceeded',
          at: cloneColumnRef(current.ref),
          maxDepth: limits.maxDepth,
        });
        continue;
      }

      for (const edge of outgoing) {
        if (edge.kind === 'expression') {
          addUncertainty({
            code: 'unassessed-expression',
            from: cloneColumnRef(edge.from),
            to: { ...edge.to },
          });
          continue;
        }
        if (edge.kind === 'outer-join') {
          addUncertainty({
            code: 'unassessed-outer-join',
            from: cloneColumnRef(edge.from),
            to: { ...edge.to },
          });
          continue;
        }
        if (edge.kind === 'unknown') {
          addUncertainty({
            code: 'unassessed-transformation',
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

        const afterKey = outputKey(edge.to);
        const previousOutput = beforeByAfter.get(afterKey) ?? edge.to;
        const previousNullability = nullabilityByOutput.get(outputKey(previousOutput));

        if (previousNullability !== 'not-null') {
          continue;
        }

        const nextWitness: readonly NullabilityWitnessStep[] = [
          ...current.witness,
          {
            from: cloneColumnRef(edge.from),
            to: { ...edge.to },
            kind: 'direct',
          },
        ];

        diagnostics.push({
          code: 'view-output-nullability-loss',
          sourceColumn: { ...sourceColumn },
          previousNullability: 'not-null',
          nextNullability: 'nullable',
          previousOutput: { ...previousOutput },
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
    changedSources,
    diagnostics,
    uncertainties,
  };
}
