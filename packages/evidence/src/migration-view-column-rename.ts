/**
 * Offline comparison of renamed public output columns on retained views using
 * caller-supplied stable output identities and explicit one-to-one correspondence.
 */
import type { MigrationSource } from './migration-column-delta.js';
import type { ViewIdentity, ViewOutputColumn } from './migration-view-output-delta.js';

export interface IdentifiedViewOutputColumn extends ViewOutputColumn {
  readonly outputId: string;
}

export interface IdentifiedViewProjection extends ViewIdentity {
  readonly complete: boolean;
  readonly columns: readonly IdentifiedViewOutputColumn[];
}

export interface MigrationIdentifiedViewInventory {
  readonly complete: boolean;
  readonly views: readonly IdentifiedViewProjection[];
}

export interface ViewOutputCorrespondence {
  readonly view: ViewIdentity;
  readonly beforeOutputId: string;
  readonly afterOutputId: string;
}

export interface MigrationViewColumnRenameInput {
  readonly before: MigrationIdentifiedViewInventory;
  readonly after: MigrationIdentifiedViewInventory;
  readonly correspondence: readonly ViewOutputCorrespondence[];
  readonly sources: readonly MigrationSource[];
}

export interface RenamedViewOutputDiagnostic {
  readonly code: 'renamed-output';
  readonly view: ViewIdentity;
  readonly beforeOutputId: string;
  readonly afterOutputId: string;
  readonly previousName: string;
  readonly nextName: string;
  readonly previousOrdinal: number;
  readonly nextOrdinal: number;
  readonly sources: readonly MigrationSource[];
}

export interface MigrationViewColumnRenameResult {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly RenamedViewOutputDiagnostic[];
}

const MAX_VIEWS = 1000;
const MAX_COLUMNS_PER_VIEW = 1000;
const MAX_CORRESPONDENCES = 100_000;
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

interface NormalizedIdentifiedProjection {
  readonly view: ViewIdentity;
  readonly byOutputId: ReadonlyMap<string, IdentifiedViewOutputColumn>;
}

function validateProjection(value: unknown): NormalizedIdentifiedProjection {
  if (!isPlainRecord(value)) throw new Error('invalid projection');
  const view = validateViewIdentity(value);
  if (typeof value.complete !== 'boolean') throw new Error('invalid projection');
  if (!value.complete) throw new Error('incomplete projection');
  if (!Array.isArray(value.columns) || value.columns.length > MAX_COLUMNS_PER_VIEW) {
    throw new Error('invalid projection');
  }

  const byOutputId = new Map<string, IdentifiedViewOutputColumn>();
  const names = new Set<string>();
  const ordinals = new Set<number>();

  for (const entry of value.columns) {
    if (!isPlainRecord(entry)) throw new Error('invalid column');
    const outputId = assertText(entry.outputId, 'invalid column');
    const name = assertText(entry.name, 'invalid column');
    const type = assertText(entry.type, 'invalid column');
    const { ordinal } = entry;
    if (typeof ordinal !== 'number' || !Number.isSafeInteger(ordinal) || ordinal < 1) {
      throw new Error('invalid ordinal');
    }
    if (ordinals.has(ordinal)) throw new Error('duplicate ordinal');
    if (names.has(name)) throw new Error('duplicate column');
    if (byOutputId.has(outputId)) throw new Error('duplicate output id');

    ordinals.add(ordinal);
    names.add(name);
    byOutputId.set(outputId, { outputId, name, ordinal, type });
  }

  return { view, byOutputId };
}

function validateInventory(value: unknown): Map<string, NormalizedIdentifiedProjection> {
  if (!isPlainRecord(value)) throw new Error('invalid inventory');
  if (typeof value.complete !== 'boolean') throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  if (!Array.isArray(value.views) || value.views.length > MAX_VIEWS) {
    throw new Error('invalid inventory');
  }

  const result = new Map<string, NormalizedIdentifiedProjection>();
  for (const entry of value.views) {
    const projection = validateProjection(entry);
    const id = viewKey(projection.view);
    if (result.has(id)) throw new Error('duplicate view');
    result.set(id, projection);
  }
  return result;
}

interface NormalizedCorrespondence {
  readonly viewKey: string;
  readonly view: ViewIdentity;
  readonly beforeOutputId: string;
  readonly afterOutputId: string;
}

function validateCorrespondence(
  value: unknown,
  before: ReadonlyMap<string, NormalizedIdentifiedProjection>,
  after: ReadonlyMap<string, NormalizedIdentifiedProjection>,
): readonly NormalizedCorrespondence[] {
  if (!Array.isArray(value) || value.length > MAX_CORRESPONDENCES) {
    throw new Error('invalid correspondence');
  }

  const mappedBefore = new Map<string, Map<string, string>>();
  const mappedAfter = new Map<string, Map<string, string>>();
  const normalized: NormalizedCorrespondence[] = [];

  for (let i = 0; i < value.length; i++) {
    const entry: unknown = value[i];
    if (!isPlainRecord(entry)) throw new Error('invalid correspondence');
    if (!isPlainRecord(entry.view)) throw new Error('invalid correspondence');
    const view: ViewIdentity = {
      schema: assertText(entry.view.schema, 'invalid correspondence'),
      view: assertText(entry.view.view, 'invalid correspondence'),
    };
    const beforeOutputId = assertText(entry.beforeOutputId, 'invalid correspondence');
    const afterOutputId = assertText(entry.afterOutputId, 'invalid correspondence');

    const id = viewKey(view);
    const prevProjection = before.get(id);
    const nextProjection = after.get(id);
    if (!prevProjection || !nextProjection) {
      throw new Error('unknown correspondence view');
    }
    if (!prevProjection.byOutputId.has(beforeOutputId)) {
      throw new Error('unknown correspondence output');
    }
    if (!nextProjection.byOutputId.has(afterOutputId)) {
      throw new Error('unknown correspondence output');
    }

    let beforeMap = mappedBefore.get(id);
    if (!beforeMap) {
      beforeMap = new Map<string, string>();
      mappedBefore.set(id, beforeMap);
    }
    let afterMap = mappedAfter.get(id);
    if (!afterMap) {
      afterMap = new Map<string, string>();
      mappedAfter.set(id, afterMap);
    }

    const existingAfter = beforeMap.get(beforeOutputId);
    if (existingAfter !== undefined) {
      if (existingAfter === afterOutputId) {
        throw new Error('duplicate correspondence');
      }
      throw new Error('ambiguous correspondence');
    }
    if (afterMap.has(afterOutputId)) {
      throw new Error('ambiguous correspondence');
    }

    beforeMap.set(beforeOutputId, afterOutputId);
    afterMap.set(afterOutputId, beforeOutputId);
    normalized.push({ viewKey: id, view, beforeOutputId, afterOutputId });
  }

  return normalized;
}

function compareDiagnostics(
  a: RenamedViewOutputDiagnostic,
  b: RenamedViewOutputDiagnostic,
): number {
  return (
    compareViews(a.view, b.view) ||
    compareStrings(a.previousName, b.previousName) ||
    compareStrings(a.nextName, b.nextName) ||
    compareStrings(a.beforeOutputId, b.beforeOutputId) ||
    compareStrings(a.afterOutputId, b.afterOutputId)
  );
}

/**
 * Identifies renamed public output columns on retained views using explicit
 * one-to-one correspondence between stable output identities.
 * Performs no SQL parsing, rename guessing, data-loss inference, or I/O.
 */
export function compareMigrationViewColumnRenames(
  input: MigrationViewColumnRenameInput,
): MigrationViewColumnRenameResult {
  if (!isPlainRecord(input)) throw new Error('invalid input');
  const sources = validateSources(input.sources);
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const correspondence = validateCorrespondence(input.correspondence, before, after);

  const diagnostics: RenamedViewOutputDiagnostic[] = [];

  for (const mapping of correspondence) {
    const prevColumn = before.get(mapping.viewKey)!.byOutputId.get(mapping.beforeOutputId)!;
    const nextColumn = after.get(mapping.viewKey)!.byOutputId.get(mapping.afterOutputId)!;

    if (prevColumn.name !== nextColumn.name) {
      diagnostics.push({
        code: 'renamed-output',
        view: { schema: mapping.view.schema, view: mapping.view.view },
        beforeOutputId: mapping.beforeOutputId,
        afterOutputId: mapping.afterOutputId,
        previousName: prevColumn.name,
        nextName: nextColumn.name,
        previousOrdinal: prevColumn.ordinal,
        nextOrdinal: nextColumn.ordinal,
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
