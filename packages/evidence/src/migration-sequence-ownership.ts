/** Offline comparison of caller-normalized column ownership on retained sequences. */
import type { ColumnIdentity, MigrationSource } from './migration-column-delta.js';

export interface SequenceIdentity {
  readonly schema: string;
  readonly sequence: string;
}

export type SequenceOwnership =
  | { readonly state: 'owned'; readonly owner: ColumnIdentity }
  | { readonly state: 'unowned' }
  | { readonly state: 'unknown' };

export interface SequenceDefinition extends SequenceIdentity {
  readonly ownership: SequenceOwnership;
}

export interface MigrationSequenceInventory {
  readonly complete: boolean;
  readonly sequences: readonly SequenceDefinition[];
}

export interface MigrationSequenceOwnershipInput {
  readonly before: MigrationSequenceInventory;
  readonly after: MigrationSequenceInventory;
  readonly sources: readonly MigrationSource[];
}

export interface MigrationSequenceOwnershipDiagnostic {
  readonly code:
    | 'sequence-ownership-lost'
    | 'sequence-ownership-transferred'
    | 'sequence-ownership-inconclusive';
  readonly sequence: SequenceIdentity;
  readonly beforeOwner: ColumnIdentity;
  readonly afterOwnership: SequenceOwnership;
  readonly sources: readonly MigrationSource[];
}

export interface MigrationSequenceOwnershipResult {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationSequenceOwnershipDiagnostic[];
}

const LIMIT = 10000;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_SOURCES = 100;
const MAX_SOURCE_PATH_LENGTH = 512;
const VERSION = '1.0.0';

function validateIdentifier(part: unknown): string {
  if (
    typeof part !== 'string' ||
    !part.trim() ||
    part.length > MAX_IDENTIFIER_LENGTH ||
    [...part].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  )
    throw new Error('invalid identity');
  return part;
}

function sequenceIdentity(value: SequenceIdentity): SequenceIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  return {
    schema: validateIdentifier(value.schema),
    sequence: validateIdentifier(value.sequence),
  };
}

function columnIdentity(value: ColumnIdentity): ColumnIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  return {
    schema: validateIdentifier(value.schema),
    table: validateIdentifier(value.table),
    column: validateIdentifier(value.column),
  };
}

function normalizeOwnership(value: SequenceOwnership): SequenceOwnership {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid ownership');
  if (value.state === 'owned') {
    if (!('owner' in value) || value.owner === undefined) throw new Error('invalid ownership');
    return { state: 'owned', owner: columnIdentity(value.owner) };
  }
  if (value.state === 'unowned' || value.state === 'unknown') {
    if ('owner' in value && (value as { owner?: unknown }).owner !== undefined)
      throw new Error('invalid ownership');
    return { state: value.state };
  }
  throw new Error('invalid ownership');
}

function cloneOwnership(value: SequenceOwnership): SequenceOwnership {
  if (value.state === 'owned') {
    return { state: 'owned', owner: { ...value.owner } };
  }
  return { state: value.state };
}

function sequenceKey(value: SequenceIdentity): string {
  return JSON.stringify([value.schema, value.sequence]);
}

function ownerKey(value: ColumnIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}

function compareSequences(a: SequenceIdentity, b: SequenceIdentity): number {
  if (a.schema < b.schema) return -1;
  if (a.schema > b.schema) return 1;
  if (a.sequence < b.sequence) return -1;
  if (a.sequence > b.sequence) return 1;
  return 0;
}

function parseInventory(value: MigrationSequenceInventory): Map<string, SequenceDefinition> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sequences) ||
    value.sequences.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const result = new Map<string, SequenceDefinition>();
  for (const entry of value.sequences) {
    const id = sequenceIdentity(entry);
    const idKey = sequenceKey(id);
    if (result.has(idKey)) throw new Error('invalid inventory');
    result.set(idKey, { ...id, ownership: normalizeOwnership(entry.ownership) });
  }
  return result;
}

/** Compares supplied sequence ownership metadata only; performs no SQL parsing or I/O. */
export function compareMigrationSequenceOwnership(
  input: MigrationSequenceOwnershipInput,
): MigrationSequenceOwnershipResult {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.sources) ||
    input.sources.length === 0 ||
    input.sources.length > MAX_SOURCES
  )
    throw new Error('invalid input');

  const sources = Array.from(input.sources, (source: MigrationSource) => {
    if (
      !source ||
      typeof source.path !== 'string' ||
      source.path.length > MAX_SOURCE_PATH_LENGTH ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((part) => !part || part === '.' || part === '..') ||
      !Number.isSafeInteger(source.line) ||
      source.line < 1
    )
      throw new Error('invalid source');
    return { path: source.path, line: source.line };
  }).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line)
      throw new Error('invalid source');
  }

  const before = parseInventory(input.before);
  const after = parseInventory(input.after);

  const diagnostics: MigrationSequenceOwnershipDiagnostic[] = [];
  for (const [idKey, previous] of before) {
    const next = after.get(idKey);
    if (!next) continue;
    if (previous.ownership.state !== 'owned') continue;

    if (next.ownership.state === 'unowned') {
      diagnostics.push({
        code: 'sequence-ownership-lost',
        sequence: { schema: previous.schema, sequence: previous.sequence },
        beforeOwner: { ...previous.ownership.owner },
        afterOwnership: { state: 'unowned' },
        sources: sources.map((s) => ({ ...s })),
      });
    } else if (next.ownership.state === 'unknown') {
      diagnostics.push({
        code: 'sequence-ownership-inconclusive',
        sequence: { schema: previous.schema, sequence: previous.sequence },
        beforeOwner: { ...previous.ownership.owner },
        afterOwnership: { state: 'unknown' },
        sources: sources.map((s) => ({ ...s })),
      });
    } else if (ownerKey(previous.ownership.owner) !== ownerKey(next.ownership.owner)) {
      diagnostics.push({
        code: 'sequence-ownership-transferred',
        sequence: { schema: previous.schema, sequence: previous.sequence },
        beforeOwner: { ...previous.ownership.owner },
        afterOwnership: cloneOwnership(next.ownership),
        sources: sources.map((s) => ({ ...s })),
      });
    }
  }
  diagnostics.sort((a, b) => compareSequences(a.sequence, b.sequence));

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
