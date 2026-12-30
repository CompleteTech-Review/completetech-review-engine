/** Offline comparison of caller-normalized complete public view projections. */
import type { MigrationSource } from './migration-column-delta.js';

export interface ViewIdentity {
  readonly schema: string;
  readonly view: string;
}

export interface ViewOutputColumn {
  readonly name: string;
  readonly ordinal: number;
  readonly type: string;
}

export interface ViewProjection extends ViewIdentity {
  readonly complete: boolean;
  readonly columns: readonly ViewOutputColumn[];
}

export interface MigrationViewInventory {
  readonly complete: boolean;
  readonly views: readonly ViewProjection[];
}

export interface MigrationViewOutputDeltaInput {
  readonly before: MigrationViewInventory;
  readonly after: MigrationViewInventory;
  readonly sources: readonly MigrationSource[];
}

export interface RemovedViewOutputDiagnostic {
  readonly code: 'removed-output';
  readonly view: ViewIdentity;
  readonly column: string;
  readonly previousOrdinal: number;
  readonly sources: readonly MigrationSource[];
}

export interface ViewOutputTypeChangeDiagnostic {
  readonly code: 'type-changed';
  readonly view: ViewIdentity;
  readonly column: string;
  readonly previousType: string;
  readonly nextType: string;
  readonly sources: readonly MigrationSource[];
}

export interface ReorderedViewOutputDiagnostic {
  readonly code: 'reordered-outputs';
  readonly view: ViewIdentity;
  readonly previousOrder: readonly string[];
  readonly nextOrder: readonly string[];
  readonly sources: readonly MigrationSource[];
}

export type MigrationViewOutputDeltaDiagnostic =
  RemovedViewOutputDiagnostic | ViewOutputTypeChangeDiagnostic | ReorderedViewOutputDiagnostic;

export interface MigrationViewOutputDeltaResult {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationViewOutputDeltaDiagnostic[];
}

const MAX_VIEWS = 1000;
const MAX_COLUMNS_PER_VIEW = 1000;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_SOURCES = 100;
const MAX_SOURCE_PATH_LENGTH = 512;
const VERSION = '1.0.0';

const DIAGNOSTIC_ORDER: Record<MigrationViewOutputDeltaDiagnostic['code'], number> = {
  'removed-output': 0,
  'type-changed': 1,
  'reordered-outputs': 2,
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertText(value: unknown, errorMessage: string): string {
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

function validateViewIdentity(value: unknown): ViewIdentity {
  if (!isPlainRecord(value)) throw new Error('invalid view identity');
  return {
    schema: assertText(value.schema, 'invalid view identity'),
    view: assertText(value.view, 'invalid view identity'),
  };
}

function viewKey(value: ViewIdentity): string {
  return JSON.stringify([value.schema, value.view]);
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareViews(a: ViewIdentity, b: ViewIdentity): number {
  return compareStrings(a.schema, b.schema) || compareStrings(a.view, b.view);
}

function validateSources(sources: unknown): readonly MigrationSource[] {
  if (!Array.isArray(sources) || sources.length === 0 || sources.length > MAX_SOURCES) {
    throw new Error('invalid input');
  }
  const normalized = Array.from(sources, (source: unknown) => {
    if (!isPlainRecord(source)) throw new Error('invalid source');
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

interface NormalizedProjection {
  readonly view: ViewIdentity;
  readonly orderedColumns: readonly ViewOutputColumn[];
  readonly byName: ReadonlyMap<string, ViewOutputColumn>;
}

function validateProjection(value: unknown): NormalizedProjection {
  if (!isPlainRecord(value)) throw new Error('invalid projection');
  const view = validateViewIdentity(value);
  if (typeof value.complete !== 'boolean') throw new Error('invalid projection');
  if (!value.complete) throw new Error('incomplete projection');
  if (!Array.isArray(value.columns) || value.columns.length > MAX_COLUMNS_PER_VIEW) {
    throw new Error('invalid projection');
  }

  const byName = new Map<string, ViewOutputColumn>();
  const ordinals = new Set<number>();
  const orderedColumns: ViewOutputColumn[] = [];

  for (const entry of value.columns) {
    if (!isPlainRecord(entry)) throw new Error('invalid column');
    const name = assertText(entry.name, 'invalid column');
    const type = assertText(entry.type, 'invalid column');
    const { ordinal } = entry;
    if (typeof ordinal !== 'number' || !Number.isSafeInteger(ordinal) || ordinal < 1) {
      throw new Error('invalid ordinal');
    }
    if (ordinals.has(ordinal)) throw new Error('duplicate ordinal');
    if (byName.has(name)) throw new Error('duplicate column');

    const normalized: ViewOutputColumn = { name, ordinal, type };
    ordinals.add(ordinal);
    byName.set(name, normalized);
    orderedColumns.push(normalized);
  }

  orderedColumns.sort((a, b) => a.ordinal - b.ordinal);
  return { view, orderedColumns, byName };
}

function validateInventory(value: unknown): Map<string, NormalizedProjection> {
  if (!isPlainRecord(value)) throw new Error('invalid inventory');
  if (typeof value.complete !== 'boolean') throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  if (!Array.isArray(value.views) || value.views.length > MAX_VIEWS) {
    throw new Error('invalid inventory');
  }

  const result = new Map<string, NormalizedProjection>();
  for (const entry of value.views) {
    const projection = validateProjection(entry);
    const id = viewKey(projection.view);
    if (result.has(id)) throw new Error('duplicate view');
    result.set(id, projection);
  }
  return result;
}

function compareDiagnostics(
  a: MigrationViewOutputDeltaDiagnostic,
  b: MigrationViewOutputDeltaDiagnostic,
): number {
  const viewCmp = compareViews(a.view, b.view);
  if (viewCmp !== 0) return viewCmp;
  const codeCmp = DIAGNOSTIC_ORDER[a.code] - DIAGNOSTIC_ORDER[b.code];
  if (codeCmp !== 0) return codeCmp;
  const colA = a.code === 'reordered-outputs' ? '' : a.column;
  const colB = b.code === 'reordered-outputs' ? '' : b.column;
  return compareStrings(colA, colB);
}

/**
 * Compares caller-normalized public view output projections for retained views.
 * Performs no SQL parsing, base-table analysis, query semantics, or I/O.
 */
export function compareMigrationViewOutputs(
  input: MigrationViewOutputDeltaInput,
): MigrationViewOutputDeltaResult {
  if (!isPlainRecord(input)) throw new Error('invalid input');
  const sources = validateSources(input.sources);
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);

  const diagnostics: MigrationViewOutputDeltaDiagnostic[] = [];

  for (const [id, previous] of before) {
    const next = after.get(id);
    if (!next) continue;

    const previousRetainedOrder: string[] = [];
    for (const prevColumn of previous.orderedColumns) {
      const nextColumn = next.byName.get(prevColumn.name);
      if (!nextColumn) {
        diagnostics.push({
          code: 'removed-output',
          view: { schema: previous.view.schema, view: previous.view.view },
          column: prevColumn.name,
          previousOrdinal: prevColumn.ordinal,
          sources,
        });
        continue;
      }

      previousRetainedOrder.push(prevColumn.name);
      if (prevColumn.type !== nextColumn.type) {
        diagnostics.push({
          code: 'type-changed',
          view: { schema: previous.view.schema, view: previous.view.view },
          column: prevColumn.name,
          previousType: prevColumn.type,
          nextType: nextColumn.type,
          sources,
        });
      }
    }

    const nextRetainedOrder = next.orderedColumns
      .filter((column) => previous.byName.has(column.name))
      .map((column) => column.name);

    const reordered =
      previousRetainedOrder.length !== nextRetainedOrder.length ||
      previousRetainedOrder.some((name, index) => name !== nextRetainedOrder[index]);

    if (reordered) {
      diagnostics.push({
        code: 'reordered-outputs',
        view: { schema: previous.view.schema, view: previous.view.view },
        previousOrder: previousRetainedOrder,
        nextOrder: nextRetainedOrder,
        sources,
      });
    }
  }

  diagnostics.sort(compareDiagnostics);

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
