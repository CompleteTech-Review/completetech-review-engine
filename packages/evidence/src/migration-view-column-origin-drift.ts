/** Offline comparison of complete, caller-normalized direct view column origins. */
import type { MigrationSource } from './migration-column-delta.js';
import type { ViewIdentity } from './migration-view-output-delta.js';

export interface RelationIdentity {
  readonly id: string;
  readonly kind: 'table' | 'view';
  readonly schema: string;
  readonly name: string;
}

export interface DirectColumnOrigin {
  readonly relation: RelationIdentity;
  readonly columnId: string;
  readonly column: string;
}

export type ViewColumnOrigin =
  | { readonly kind: 'direct'; readonly source: DirectColumnOrigin }
  | { readonly kind: 'computed' | 'unresolved' };

export interface ViewColumnOriginEntry {
  readonly name: string;
  readonly ordinal: number;
  readonly type: string;
  readonly origin: ViewColumnOrigin;
}

export interface ViewColumnOriginProjection extends ViewIdentity {
  readonly complete: boolean;
  readonly source: MigrationSource;
  readonly columns: readonly ViewColumnOriginEntry[];
}

export interface ViewColumnOriginInventory {
  readonly complete: boolean;
  readonly views: readonly ViewColumnOriginProjection[];
}

export interface MigrationViewColumnOriginDriftInput {
  readonly before: ViewColumnOriginInventory;
  readonly after: ViewColumnOriginInventory;
}

export interface RewiredViewOutputDiagnostic {
  readonly code: 'rewired-view-output';
  readonly view: ViewIdentity;
  readonly output: string;
  readonly ordinal: number;
  readonly previousOrigin: DirectColumnOrigin;
  readonly nextOrigin: DirectColumnOrigin;
  readonly previousSource: MigrationSource;
  readonly nextSource: MigrationSource;
}

export interface MigrationViewColumnOriginDriftResult {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly RewiredViewOutputDiagnostic[];
}

const VERSION = '1.0.0';
const MAX_VIEWS = 1000;
const MAX_COLUMNS_PER_VIEW = 1000;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_SOURCE_PATH_LENGTH = 512;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown, error = 'invalid identity'): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > MAX_IDENTIFIER_LENGTH ||
    [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  ) {
    throw new Error(error);
  }
  return value;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function viewKey(view: ViewIdentity): string {
  return JSON.stringify([view.schema, view.view]);
}

function source(value: unknown): MigrationSource {
  if (
    !isPlainRecord(value) ||
    typeof value.path !== 'string' ||
    value.path.length > MAX_SOURCE_PATH_LENGTH ||
    !/^[A-Za-z0-9_./-]+$/.test(value.path) ||
    value.path.split('/').some((part) => !part || part === '.' || part === '..') ||
    typeof value.line !== 'number' ||
    !Number.isSafeInteger(value.line) ||
    value.line < 1
  ) {
    throw new Error('invalid source');
  }
  return { path: value.path, line: value.line };
}

function origin(value: unknown): ViewColumnOrigin {
  if (!isPlainRecord(value)) throw new Error('invalid origin');
  if (value.kind === 'computed' || value.kind === 'unresolved') return { kind: value.kind };
  if (
    value.kind !== 'direct' ||
    !isPlainRecord(value.source) ||
    !isPlainRecord(value.source.relation)
  ) {
    throw new Error('invalid origin');
  }
  const relation = value.source.relation;
  if (relation.kind !== 'table' && relation.kind !== 'view')
    throw new Error('invalid relation identity');
  return {
    kind: 'direct',
    source: {
      relation: {
        id: text(relation.id),
        kind: relation.kind,
        schema: text(relation.schema),
        name: text(relation.name),
      },
      columnId: text(value.source.columnId),
      column: text(value.source.column),
    },
  };
}

interface Projection {
  readonly view: ViewIdentity;
  readonly source: MigrationSource;
  readonly columns: ReadonlyMap<string, ViewColumnOriginEntry>;
}

function inventory(value: unknown): Map<string, Projection> {
  if (!isPlainRecord(value) || typeof value.complete !== 'boolean')
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  if (!Array.isArray(value.views) || value.views.length > MAX_VIEWS)
    throw new Error('invalid inventory');
  const result = new Map<string, Projection>();
  for (let i = 0; i < value.views.length; i++) {
    if (!(i in value.views)) throw new Error('invalid projection');
    const entry: unknown = value.views[i];
    if (!isPlainRecord(entry) || typeof entry.complete !== 'boolean')
      throw new Error('invalid projection');
    if (!entry.complete) throw new Error('incomplete projection');
    const view = { schema: text(entry.schema), view: text(entry.view) };
    const key = viewKey(view);
    if (result.has(key)) throw new Error('duplicate view');
    const projectionSource = source(entry.source);
    if (!Array.isArray(entry.columns) || entry.columns.length > MAX_COLUMNS_PER_VIEW)
      throw new Error('invalid projection');
    const columns = new Map<string, ViewColumnOriginEntry>();
    const ordinals = new Set<number>();
    for (let j = 0; j < entry.columns.length; j++) {
      if (!(j in entry.columns)) throw new Error('invalid column');
      const raw: unknown = entry.columns[j];
      if (!isPlainRecord(raw)) throw new Error('invalid column');
      const name = text(raw.name, 'invalid column');
      const type = text(raw.type, 'invalid column');
      if (typeof raw.ordinal !== 'number' || !Number.isSafeInteger(raw.ordinal) || raw.ordinal < 1)
        throw new Error('invalid ordinal');
      if (columns.has(name)) throw new Error('duplicate column');
      if (ordinals.has(raw.ordinal)) throw new Error('duplicate ordinal');
      columns.set(name, { name, type, ordinal: raw.ordinal, origin: origin(raw.origin) });
      ordinals.add(raw.ordinal);
    }
    result.set(key, { view, source: projectionSource, columns });
  }
  return result;
}

function sameOrigin(a: DirectColumnOrigin, b: DirectColumnOrigin): boolean {
  return (
    a.relation.kind === b.relation.kind &&
    a.relation.id === b.relation.id &&
    a.columnId === b.columnId
  );
}

/** Reports retained, fixed-shape public outputs whose direct source binding changed. */
export function compareMigrationViewColumnOriginDrift(
  input: MigrationViewColumnOriginDriftInput,
): MigrationViewColumnOriginDriftResult {
  if (!isPlainRecord(input)) throw new Error('invalid input');
  const before = inventory(input.before);
  const after = inventory(input.after);
  const diagnostics: RewiredViewOutputDiagnostic[] = [];
  for (const [key, previous] of before) {
    const next = after.get(key);
    if (!next) continue;
    for (const [name, oldColumn] of previous.columns) {
      const newColumn = next.columns.get(name);
      if (
        !newColumn ||
        oldColumn.ordinal !== newColumn.ordinal ||
        oldColumn.type !== newColumn.type
      )
        continue;
      if (oldColumn.origin.kind !== 'direct' || newColumn.origin.kind !== 'direct') continue;
      if (sameOrigin(oldColumn.origin.source, newColumn.origin.source)) continue;
      diagnostics.push({
        code: 'rewired-view-output',
        view: { ...previous.view },
        output: name,
        ordinal: oldColumn.ordinal,
        previousOrigin: oldColumn.origin.source,
        nextOrigin: newColumn.origin.source,
        previousSource: previous.source,
        nextSource: next.source,
      });
    }
  }
  diagnostics.sort(
    (a, b) =>
      compare(a.view.schema, b.view.schema) ||
      compare(a.view.view, b.view.view) ||
      a.ordinal - b.ordinal ||
      compare(a.output, b.output),
  );
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
