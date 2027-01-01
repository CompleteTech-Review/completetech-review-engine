/** Resolves numbered partial-support notes from a pinned offline table inventory. */
import {
  checkBrowserSupport,
  type BrowserSupportInput,
  type BrowserTarget,
  type FeatureUsage,
} from './browser-support-check.js';

export const BROWSER_PARTIAL_SUPPORT_NOTES_VERSION = '1.0.0';
const LIMIT = 1000;

export interface BrowserSupportNoteEntry extends BrowserTarget {
  readonly feature: string;
  readonly support: 'supported' | 'unsupported' | 'partial' | 'unknown';
  readonly flags?: readonly string[];
  /** Numbered markers exactly as supplied by the compatibility table parser. */
  readonly noteTokens?: readonly string[];
}
export interface BrowserSupportNoteDefinition {
  readonly feature: string;
  readonly number: string;
  readonly id: string;
}
export interface BrowserSupportNoteInput {
  readonly usages: readonly FeatureUsage[];
  readonly targets: readonly BrowserTarget[];
  readonly table?: {
    readonly revision?: string;
    readonly entries: readonly BrowserSupportNoteEntry[];
  };
  /** Must describe the exact table revision above. */
  readonly noteInventory?: {
    readonly tableRevision: string;
    readonly definitions: readonly BrowserSupportNoteDefinition[];
  };
}
export interface BrowserPartialSupportNote {
  readonly number: string;
  readonly id: string;
  readonly feature: string;
  readonly target: BrowserTarget;
  readonly usage: FeatureUsage['source'];
}
type NoteReason =
  | 'resolved'
  | 'missing-note-metadata'
  | 'stale-note-inventory'
  | 'unrecognized-token'
  | 'duplicate-definition';
export interface BrowserPartialSupportNoteDiagnostic {
  readonly feature: string;
  readonly usage: FeatureUsage['source'];
  readonly target: BrowserTarget | null;
  readonly status: 'supported' | 'unsupported' | 'partial' | 'unknown';
  readonly supportReason: string;
  readonly notes: readonly BrowserPartialSupportNote[];
  readonly noteReasons: readonly NoteReason[];
  readonly noteNumbers: readonly string[];
}
function obj(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function id(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}
function invalid(): never {
  throw new Error('invalid normalized input');
}

/** Resolves only numbered markers on partial support; it never promotes support. */
export function checkBrowserPartialSupportNotes(input: BrowserSupportNoteInput) {
  if (!obj(input) || !Array.isArray(input.usages) || !Array.isArray(input.targets))
    return invalid();
  const table = input.table;
  if (table && (!obj(table) || !Array.isArray(table.entries) || table.entries.length > LIMIT))
    return invalid();
  for (const entry of table?.entries ?? []) {
    if (
      !obj(entry) ||
      (entry.noteTokens !== undefined &&
        (!Array.isArray(entry.noteTokens) ||
          entry.noteTokens.length > 32 ||
          !entry.noteTokens.every((token) => typeof token === 'string' && token.length <= 32)))
    )
      return invalid();
  }
  const inventory = input.noteInventory;
  if (
    inventory &&
    (!obj(inventory) ||
      !id(inventory.tableRevision) ||
      !Array.isArray(inventory.definitions) ||
      inventory.definitions.length > LIMIT)
  )
    return invalid();
  for (const definition of inventory?.definitions ?? [])
    if (
      !obj(definition) ||
      !id(definition.feature) ||
      !/^[1-9][0-9]{0,5}$/.test(definition.number) ||
      !id(definition.id)
    )
      return invalid();

  const checked = checkBrowserSupport({
    usages: input.usages,
    targets: input.targets,
    ...(table ? { table: { revision: table.revision, entries: table.entries } } : {}),
  } as BrowserSupportInput);
  const definitions = new Map<string, BrowserSupportNoteDefinition[]>();
  for (const definition of inventory?.definitions ?? []) {
    const key = JSON.stringify([definition.feature, definition.number]);
    definitions.set(key, [...(definitions.get(key) ?? []), definition]);
  }
  const entries = new Map<string, BrowserSupportNoteEntry[]>();
  for (const entry of table?.entries ?? []) {
    const key = JSON.stringify([entry.feature, entry.browser, entry.version]);
    entries.set(key, [...(entries.get(key) ?? []), entry]);
  }
  const diagnostics = checked.diagnostics.map((diagnostic) => {
    const target = diagnostic.target;
    const matching = target
      ? (entries.get(JSON.stringify([diagnostic.feature, target.browser, target.version])) ?? [])
      : [];
    const tokens =
      diagnostic.status === 'partial'
        ? [...new Set(matching.flatMap((entry) => [...(entry.noteTokens ?? [])]))].sort()
        : [];
    const notes: BrowserPartialSupportNote[] = [];
    const noteReasons: NoteReason[] = [];
    const stale = !!inventory && !!table?.revision && inventory.tableRevision !== table.revision;
    for (const token of tokens) {
      if (!/^[1-9][0-9]{0,5}$/.test(token)) {
        noteReasons.push('unrecognized-token');
        continue;
      }
      if (!inventory || !inventory.tableRevision) {
        noteReasons.push('missing-note-metadata');
        continue;
      }
      if (stale) {
        noteReasons.push('stale-note-inventory');
        continue;
      }
      const found = definitions.get(JSON.stringify([diagnostic.feature, token])) ?? [];
      if (found.length > 1) {
        noteReasons.push('duplicate-definition');
        continue;
      }
      const definition = found[0];
      if (!definition) {
        noteReasons.push('missing-note-metadata');
        continue;
      }
      notes.push({
        number: token,
        id: definition.id,
        feature: diagnostic.feature,
        target: { ...target! },
        usage: { ...diagnostic.source },
      });
      noteReasons.push('resolved');
    }
    return {
      feature: diagnostic.feature,
      usage: diagnostic.source,
      target,
      status: diagnostic.status,
      supportReason: diagnostic.reason,
      notes,
      noteReasons: [...new Set(noteReasons)],
      noteNumbers: tokens,
    };
  });
  return {
    provenance: {
      validatorVersion: BROWSER_PARTIAL_SUPPORT_NOTES_VERSION,
      supportCheckVersion: checked.provenance.validatorVersion,
      tableRevision: checked.provenance.tableRevision,
      noteInventoryRevision: inventory?.tableRevision ?? null,
      evidenceLevel: 'static_tool' as const,
    },
    diagnostics,
  };
}
