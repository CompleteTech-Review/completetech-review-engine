/** Offline ordinal-contract checker for caller-normalized complete public view projections. */
import type { MigrationSource } from './migration-column-delta.js';
import type {
  MigrationViewOutputDeltaInput,
  ViewIdentity,
  ViewOutputColumn,
} from './migration-view-output-delta.js';

export type MigrationViewOutputOrderInput = MigrationViewOutputDeltaInput;

export interface ShiftedViewOutputDiagnostic {
  readonly code: 'shifted-outputs';
  readonly view: ViewIdentity;
  readonly earliestPosition: number;
  readonly displacedColumns: readonly string[];
  readonly sources: readonly MigrationSource[];
}

export type MigrationViewOutputOrderDiagnostic = ShiftedViewOutputDiagnostic;

export interface MigrationViewOutputOrderResult {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationViewOutputOrderDiagnostic[];
}

const MAX_VIEWS = 1000;
const MAX_COLUMNS_PER_VIEW = 1000;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_SOURCES = 100;
const MAX_SOURCE_PATH_LENGTH = 512;
const VERSION = '1.0.0';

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

/**
 * Checks the ordinal contract of retained public views when relative order of
 * retained columns is preserved. Leaves pure reorders, removals, type changes,
 * SQL parsing, and I/O to other checks.
 */
export function compareMigrationViewOutputOrder(
  input: MigrationViewOutputOrderInput,
): MigrationViewOutputOrderResult {
  if (!isPlainRecord(input)) throw new Error('invalid input');
  const sources = validateSources(input.sources);
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);

  const diagnostics: MigrationViewOutputOrderDiagnostic[] = [];

  for (const [id, previous] of before) {
    const next = after.get(id);
    if (!next) continue;

    const previousRetained: ViewOutputColumn[] = [];
    let hasRemovals = false;
    for (const prevColumn of previous.orderedColumns) {
      if (next.byName.has(prevColumn.name)) {
        previousRetained.push(prevColumn);
      } else {
        hasRemovals = true;
      }
    }

    const nextRetained = next.orderedColumns.filter((column) => previous.byName.has(column.name));

    const relativeOrderChanged =
      previousRetained.length !== nextRetained.length ||
      previousRetained.some((column, index) => column.name !== nextRetained[index]!.name);

    if (relativeOrderChanged) continue;

    const displacedColumns: string[] = [];
    let earliestPosition: number | undefined;

    for (let i = 0; i < previousRetained.length; i++) {
      const prevColumn = previousRetained[i]!;
      const nextColumn = nextRetained[i]!;
      const shifted = hasRemovals
        ? nextColumn.ordinal > prevColumn.ordinal
        : nextColumn.ordinal !== prevColumn.ordinal;

      if (shifted) {
        if (earliestPosition === undefined) {
          earliestPosition = prevColumn.ordinal;
        }
        displacedColumns.push(prevColumn.name);
      }
    }

    if (earliestPosition !== undefined && displacedColumns.length > 0) {
      diagnostics.push({
        code: 'shifted-outputs',
        view: { schema: previous.view.schema, view: previous.view.view },
        earliestPosition,
        displacedColumns,
        sources,
      });
    }
  }

  diagnostics.sort((a, b) => compareViews(a.view, b.view));

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
