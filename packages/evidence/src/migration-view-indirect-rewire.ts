/** Offline comparison of bounded, explicitly linked view-origin chains. */
import type { MigrationSource } from './migration-column-delta.js';
import type { DirectColumnOrigin, ViewColumnOrigin } from './migration-view-column-origin-drift.js';
import type { ViewIdentity } from './migration-view-output-delta.js';

export interface IndirectViewColumn extends ViewColumnOriginEntryShape {
  readonly id: string;
}
interface ViewColumnOriginEntryShape {
  readonly name: string;
  readonly ordinal: number;
  readonly type: string;
  readonly origin: ViewColumnOrigin;
}
export interface IndirectViewProjection extends ViewIdentity {
  readonly complete: boolean;
  readonly source: MigrationSource;
  readonly columns: readonly IndirectViewColumn[];
}
export interface IndirectViewInventory {
  readonly complete: boolean;
  readonly views: readonly IndirectViewProjection[];
}
export interface MigrationViewIndirectRewireInput {
  readonly before: IndirectViewInventory;
  readonly after: IndirectViewInventory;
}
export interface ViewOriginChainLink {
  readonly view: ViewIdentity;
  readonly columnId: string;
  readonly output: string;
  readonly source: DirectColumnOrigin;
}
export interface IndirectViewRewireDiagnostic {
  readonly code: 'indirect-view-rewire';
  readonly view: ViewIdentity;
  readonly output: string;
  readonly ordinal: number;
  readonly previousTerminalOrigin: DirectColumnOrigin;
  readonly nextTerminalOrigin: DirectColumnOrigin;
  readonly previousChain: readonly ViewOriginChainLink[];
  readonly nextChain: readonly ViewOriginChainLink[];
  readonly previousSource: MigrationSource;
  readonly nextSource: MigrationSource;
}
export interface MigrationViewIndirectRewireResult {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly IndirectViewRewireDiagnostic[];
}

const VERSION = '1.0.0';
const MAX_VIEWS = 1000;
const MAX_COLUMNS_PER_VIEW = 1000;
const MAX_HOPS = 32;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_SOURCE_PATH_LENGTH = 512;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function text(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > MAX_IDENTIFIER_LENGTH ||
    [...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    throw new Error('invalid identity');
  return value;
}
function viewKey(view: ViewIdentity): string {
  return JSON.stringify([view.schema, view.view]);
}
function relationKey(relation: DirectColumnOrigin['relation']): string {
  return JSON.stringify([relation.kind, relation.id, relation.schema, relation.name]);
}
function origin(value: unknown): ViewColumnOrigin {
  if (!record(value)) throw new Error('invalid origin');
  if (value.kind === 'computed' || value.kind === 'unresolved') return { kind: value.kind };
  if (value.kind !== 'direct' || !record(value.source) || !record(value.source.relation))
    throw new Error('invalid origin');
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
function source(value: unknown): MigrationSource {
  if (
    !record(value) ||
    typeof value.path !== 'string' ||
    value.path.length > MAX_SOURCE_PATH_LENGTH ||
    !/^[A-Za-z0-9_./-]+$/.test(value.path) ||
    value.path.split('/').some((p) => !p || p === '.' || p === '..') ||
    typeof value.line !== 'number' ||
    !Number.isSafeInteger(value.line) ||
    value.line < 1
  )
    throw new Error('invalid source');
  return { path: value.path, line: value.line };
}
interface Projection {
  view: ViewIdentity;
  source: MigrationSource;
  columns: Map<string, IndirectViewColumn>;
}
function inventory(value: unknown): Map<string, Projection> {
  if (!record(value) || typeof value.complete !== 'boolean') throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  if (!Array.isArray(value.views) || value.views.length > MAX_VIEWS)
    throw new Error('invalid inventory');
  const out = new Map<string, Projection>();
  for (const raw of value.views) {
    if (!record(raw) || typeof raw.complete !== 'boolean') throw new Error('invalid projection');
    if (!raw.complete) throw new Error('incomplete projection');
    const view = { schema: text(raw.schema), view: text(raw.view) };
    const key = viewKey(view);
    if (out.has(key)) throw new Error('duplicate view');
    if (!Array.isArray(raw.columns) || raw.columns.length > MAX_COLUMNS_PER_VIEW)
      throw new Error('invalid projection');
    const columns = new Map<string, IndirectViewColumn>();
    const ids = new Set<string>();
    const ordinals = new Set<number>();
    for (const item of raw.columns) {
      if (!record(item)) throw new Error('invalid column');
      const id = text(item.id);
      const name = text(item.name);
      const type = text(item.type);
      if (
        typeof item.ordinal !== 'number' ||
        !Number.isSafeInteger(item.ordinal) ||
        item.ordinal < 1
      )
        throw new Error('invalid ordinal');
      if (ids.has(id) || columns.has(name) || ordinals.has(item.ordinal))
        throw new Error('duplicate column identity');
      ids.add(id);
      ordinals.add(item.ordinal);
      columns.set(id, { id, name, type, ordinal: item.ordinal, origin: origin(item.origin) });
    }
    out.set(key, { view, source: source(raw.source), columns });
  }
  return out;
}
function sameTerminal(a: DirectColumnOrigin, b: DirectColumnOrigin): boolean {
  return (
    a.relation.kind === b.relation.kind &&
    a.relation.id === b.relation.id &&
    a.columnId === b.columnId
  );
}
function resolve(
  start: Projection,
  column: IndirectViewColumn,
  views: Map<string, Projection>,
): { terminal: DirectColumnOrigin; chain: ViewOriginChainLink[] } | undefined {
  let current = start;
  let currentColumn = column;
  const chain: ViewOriginChainLink[] = [];
  const seen = new Set<string>();
  for (let hops = 0; hops < MAX_HOPS; hops++) {
    const key = JSON.stringify([viewKey(current.view), currentColumn.id]);
    if (seen.has(key) || currentColumn.origin.kind !== 'direct') return undefined;
    seen.add(key);
    const link = currentColumn.origin.source;
    chain.push({
      view: { ...current.view },
      columnId: currentColumn.id,
      output: currentColumn.name,
      source: link,
    });
    if (link.relation.kind === 'table') return { terminal: link, chain };
    const target = views.get(JSON.stringify([link.relation.schema, link.relation.name]));
    if (
      !target ||
      relationKey({ ...link.relation, kind: 'view' }) !==
        relationKey({
          kind: 'view',
          id: link.relation.id,
          schema: target.view.schema,
          name: target.view.view,
        })
    )
      return undefined;
    const targetColumn = [...target.columns.values()].find(
      (candidate) => candidate.id === link.columnId,
    );
    if (!targetColumn) return undefined;
    current = target;
    currentColumn = targetColumn;
  }
  return undefined;
}

/** Reports changed terminal table origins reached through at least one intermediate view. */
export function compareMigrationViewIndirectRewire(
  input: MigrationViewIndirectRewireInput,
): MigrationViewIndirectRewireResult {
  if (!record(input)) throw new Error('invalid input');
  const before = inventory(input.before);
  const after = inventory(input.after);
  const diagnostics: IndirectViewRewireDiagnostic[] = [];
  for (const [key, oldView] of before) {
    const newView = after.get(key);
    if (!newView) continue;
    for (const oldColumn of oldView.columns.values()) {
      const newColumn = newView.columns.get(oldColumn.id);
      if (
        !newColumn ||
        oldColumn.name !== newColumn.name ||
        oldColumn.ordinal !== newColumn.ordinal ||
        oldColumn.type !== newColumn.type
      )
        continue;
      const oldResolved = resolve(oldView, oldColumn, before);
      const newResolved = resolve(newView, newColumn, after);
      if (
        !oldResolved ||
        !newResolved ||
        oldResolved.chain.length < 2 ||
        newResolved.chain.length < 2 ||
        sameTerminal(oldResolved.terminal, newResolved.terminal)
      )
        continue;
      diagnostics.push({
        code: 'indirect-view-rewire',
        view: { ...oldView.view },
        output: oldColumn.name,
        ordinal: oldColumn.ordinal,
        previousTerminalOrigin: oldResolved.terminal,
        nextTerminalOrigin: newResolved.terminal,
        previousChain: oldResolved.chain,
        nextChain: newResolved.chain,
        previousSource: oldView.source,
        nextSource: newView.source,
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
