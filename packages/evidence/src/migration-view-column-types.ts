/** Offline comparison of resolved canonical types for retained view output columns. */
import type { MigrationSource } from './migration-column-delta.js';
import type { ViewIdentity } from './migration-view-output-delta.js';

export interface CanonicalTypeIdentity {
  readonly schema: string;
  readonly name: string;
}

export interface ViewColumnTypeEntry {
  readonly name: string;
  readonly ordinal: number;
  readonly displayType?: string;
  readonly resolvedType: CanonicalTypeIdentity | null;
}

export interface ViewColumnTypeProjection extends ViewIdentity {
  readonly complete: boolean;
  readonly source: MigrationSource;
  readonly columns: readonly ViewColumnTypeEntry[];
}

export interface ViewColumnTypeInventory {
  readonly complete: boolean;
  readonly views: readonly ViewColumnTypeProjection[];
}

export interface MigrationViewColumnTypesInput {
  readonly before: ViewColumnTypeInventory;
  readonly after: ViewColumnTypeInventory;
}

export interface ViewColumnTypeChangeDiagnostic {
  readonly code: 'view-column-type-changed';
  readonly view: ViewIdentity;
  readonly column: string;
  readonly ordinal: number;
  readonly previousType: CanonicalTypeIdentity;
  readonly nextType: CanonicalTypeIdentity;
  readonly previousSource: MigrationSource;
  readonly nextSource: MigrationSource;
}

export interface MigrationViewColumnTypesResult {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly ViewColumnTypeChangeDiagnostic[];
}

const MAX_VIEWS = 1000;
const MAX_COLUMNS_PER_VIEW = 1000;
const MAX_IDENTIFIER_LENGTH = 256;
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

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareViews(a: ViewIdentity, b: ViewIdentity): number {
  return compareStrings(a.schema, b.schema) || compareStrings(a.view, b.view);
}

function viewKey(value: ViewIdentity): string {
  return JSON.stringify([value.schema, value.view]);
}

function validateViewIdentity(value: Record<string, unknown>): ViewIdentity {
  return {
    schema: assertText(value.schema, 'invalid view identity'),
    view: assertText(value.view, 'invalid view identity'),
  };
}

function validateSource(value: unknown): MigrationSource {
  if (!isPlainRecord(value)) throw new Error('invalid source');
  const { path, line } = value;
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
}

function validateCanonicalType(value: unknown): CanonicalTypeIdentity | null {
  if (value === null) return null;
  if (!isPlainRecord(value)) throw new Error('invalid type identity');
  return {
    schema: assertText(value.schema, 'invalid type identity'),
    name: assertText(value.name, 'invalid type identity'),
  };
}

interface NormalizedColumn {
  readonly name: string;
  readonly ordinal: number;
  readonly resolvedType: CanonicalTypeIdentity | null;
}

interface NormalizedProjection {
  readonly view: ViewIdentity;
  readonly source: MigrationSource;
  readonly byName: ReadonlyMap<string, NormalizedColumn>;
}

function validateProjection(value: unknown): NormalizedProjection {
  if (!isPlainRecord(value)) throw new Error('invalid projection');
  const view = validateViewIdentity(value);
  if (typeof value.complete !== 'boolean') throw new Error('invalid projection');
  if (!value.complete) throw new Error('incomplete projection');
  const source = validateSource(value.source);
  if (!Array.isArray(value.columns) || value.columns.length > MAX_COLUMNS_PER_VIEW) {
    throw new Error('invalid projection');
  }

  const byName = new Map<string, NormalizedColumn>();
  const ordinals = new Set<number>();

  for (let i = 0; i < value.columns.length; i++) {
    if (!(i in value.columns)) throw new Error('invalid column');
    const entry: unknown = value.columns[i];
    if (!isPlainRecord(entry)) throw new Error('invalid column');

    const name = assertText(entry.name, 'invalid column');
    const { ordinal } = entry;
    if (typeof ordinal !== 'number' || !Number.isSafeInteger(ordinal) || ordinal < 1) {
      throw new Error('invalid ordinal');
    }
    if (ordinals.has(ordinal)) throw new Error('duplicate ordinal');
    if (byName.has(name)) throw new Error('duplicate column');

    if (entry.displayType !== undefined) {
      assertText(entry.displayType, 'invalid column');
    }
    const resolvedType = validateCanonicalType(entry.resolvedType);

    ordinals.add(ordinal);
    byName.set(name, { name, ordinal, resolvedType });
  }

  return { view, source, byName };
}

function validateInventory(value: unknown): Map<string, NormalizedProjection> {
  if (!isPlainRecord(value)) throw new Error('invalid inventory');
  if (typeof value.complete !== 'boolean') throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  if (!Array.isArray(value.views) || value.views.length > MAX_VIEWS) {
    throw new Error('invalid inventory');
  }

  const result = new Map<string, NormalizedProjection>();
  for (let i = 0; i < value.views.length; i++) {
    if (!(i in value.views)) throw new Error('invalid projection');
    const projection = validateProjection(value.views[i]);
    const id = viewKey(projection.view);
    if (result.has(id)) throw new Error('duplicate view');
    result.set(id, projection);
  }
  return result;
}

function typesEqual(a: CanonicalTypeIdentity, b: CanonicalTypeIdentity): boolean {
  return a.schema === b.schema && a.name === b.name;
}

function compareDiagnostics(
  a: ViewColumnTypeChangeDiagnostic,
  b: ViewColumnTypeChangeDiagnostic,
): number {
  return (
    compareViews(a.view, b.view) || a.ordinal - b.ordinal || compareStrings(a.column, b.column)
  );
}

/**
 * Compares caller-resolved canonical types for retained view output columns whose
 * name and ordinal position stay stable. Performs no SQL parsing, dialect-specific
 * compatibility inference, or I/O.
 */
export function compareMigrationViewColumnTypes(
  input: MigrationViewColumnTypesInput,
): MigrationViewColumnTypesResult {
  if (!isPlainRecord(input)) throw new Error('invalid input');
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);

  const diagnostics: ViewColumnTypeChangeDiagnostic[] = [];

  for (const [id, previous] of before) {
    const next = after.get(id);
    if (!next) continue;

    for (const [columnName, prevColumn] of previous.byName) {
      const nextColumn = next.byName.get(columnName);
      if (!nextColumn) continue;
      if (prevColumn.ordinal !== nextColumn.ordinal) continue;
      if (prevColumn.resolvedType === null || nextColumn.resolvedType === null) continue;

      if (!typesEqual(prevColumn.resolvedType, nextColumn.resolvedType)) {
        diagnostics.push({
          code: 'view-column-type-changed',
          view: { schema: previous.view.schema, view: previous.view.view },
          column: columnName,
          ordinal: prevColumn.ordinal,
          previousType: {
            schema: prevColumn.resolvedType.schema,
            name: prevColumn.resolvedType.name,
          },
          nextType: {
            schema: nextColumn.resolvedType.schema,
            name: nextColumn.resolvedType.name,
          },
          previousSource: { path: previous.source.path, line: previous.source.line },
          nextSource: { path: next.source.path, line: next.source.line },
        });
      }
    }
  }

  diagnostics.sort(compareDiagnostics);

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
