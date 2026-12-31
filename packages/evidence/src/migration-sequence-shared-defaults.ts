/** Offline comparison of surviving column defaults bound to sequences whose owners are removed. */
import type { ColumnIdentity, MigrationSource } from './migration-column-delta.js';
import type {
  MigrationSequenceInventory,
  SequenceDefinition,
  SequenceIdentity,
  SequenceOwnership,
} from './migration-sequence-ownership.js';

export type DefaultDependencyState =
  | { readonly state: 'sequence'; readonly sequence: SequenceIdentity }
  | { readonly state: 'none' }
  | { readonly state: 'unknown' };

export interface ColumnDefaultDependency {
  readonly column: ColumnIdentity;
  readonly dependency: DefaultDependencyState;
  readonly sources?: readonly MigrationSource[];
}

export interface MigrationDefaultInventory {
  readonly complete: boolean;
  readonly defaults: readonly ColumnDefaultDependency[];
}

export interface ColumnCorrespondence {
  readonly before: ColumnIdentity;
  readonly after: ColumnIdentity;
}

export interface PlannedColumnRemoval {
  readonly column: ColumnIdentity;
  readonly order?: number;
  readonly sources: readonly MigrationSource[];
}

export type OwnershipChange =
  | {
      readonly kind: 'transfer';
      readonly sequence: SequenceIdentity;
      readonly newOwner: ColumnIdentity;
      readonly order?: number;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly kind: 'detach';
      readonly sequence: SequenceIdentity;
      readonly order?: number;
      readonly sources: readonly MigrationSource[];
    };

export interface MigrationSequenceSharedDefaultsInput {
  readonly before: MigrationSequenceInventory;
  readonly columnCorrespondence?: readonly ColumnCorrespondence[];
  readonly beforeDefaults: MigrationDefaultInventory;
  readonly afterDefaults: MigrationDefaultInventory;
  readonly removals: readonly PlannedColumnRemoval[];
  readonly ownershipChanges?: readonly OwnershipChange[];
  readonly sources: readonly MigrationSource[];
}

export interface SurvivingSequenceConsumer {
  readonly beforeColumn: ColumnIdentity;
  readonly afterColumn: ColumnIdentity;
  readonly dependencyState: 'sequence' | 'unknown';
}

export type SharedDefaultDiagnosticCode =
  | 'sequence-lost-with-owner'
  | 'sequence-ownership-order-ambiguous'
  | 'sequence-consumer-inconclusive';

export interface MigrationSequenceSharedDefaultsDiagnostic {
  readonly code: SharedDefaultDiagnosticCode;
  readonly sequence: SequenceIdentity;
  readonly owner: ColumnIdentity;
  readonly removalOrder?: number;
  readonly consumers: readonly SurvivingSequenceConsumer[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationSequenceSharedDefaultsResult {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationSequenceSharedDefaultsDiagnostic[];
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

function normalizeDependency(value: DefaultDependencyState): DefaultDependencyState {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid dependency');
  if (value.state === 'sequence') {
    if (!('sequence' in value) || value.sequence === undefined)
      throw new Error('invalid dependency');
    return { state: 'sequence', sequence: sequenceIdentity(value.sequence) };
  }
  if (value.state === 'none' || value.state === 'unknown') {
    if ('sequence' in value && (value as { sequence?: unknown }).sequence !== undefined)
      throw new Error('invalid dependency');
    return { state: value.state };
  }
  throw new Error('invalid dependency');
}

function validateOrder(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('invalid order');
  return value;
}

function validateSourceList(value: unknown, allowEmpty: boolean): readonly MigrationSource[] {
  if (!Array.isArray(value)) throw new Error('invalid source');
  if (!allowEmpty && value.length === 0) throw new Error('invalid input');
  if (value.length > MAX_SOURCES) throw new Error('invalid input');
  const sources = Array.from(value, (source: MigrationSource) => {
    if (
      !source ||
      typeof source !== 'object' ||
      Array.isArray(source) ||
      typeof source.path !== 'string' ||
      source.path.length > MAX_SOURCE_PATH_LENGTH ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((part) => !part || part === '.' || part === '..') ||
      !Number.isSafeInteger(source.line) ||
      source.line < 1
    )
      throw new Error('invalid source');
    return { path: source.path, line: source.line };
  }).sort(compareSources);
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line)
      throw new Error('invalid source');
  }
  return sources;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareSources(a: MigrationSource, b: MigrationSource): number {
  return compareText(a.path, b.path) || a.line - b.line;
}

function compareSequences(a: SequenceIdentity, b: SequenceIdentity): number {
  return compareText(a.schema, b.schema) || compareText(a.sequence, b.sequence);
}

function compareColumns(a: ColumnIdentity, b: ColumnIdentity): number {
  return (
    compareText(a.schema, b.schema) ||
    compareText(a.table, b.table) ||
    compareText(a.column, b.column)
  );
}

function compareConsumers(a: SurvivingSequenceConsumer, b: SurvivingSequenceConsumer): number {
  return (
    compareColumns(a.afterColumn, b.afterColumn) ||
    compareColumns(a.beforeColumn, b.beforeColumn) ||
    compareText(a.dependencyState, b.dependencyState)
  );
}

function sequenceKey(value: SequenceIdentity): string {
  return JSON.stringify([value.schema, value.sequence]);
}

function columnKey(value: ColumnIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}

function mergeSources(groups: readonly (readonly MigrationSource[])[]): MigrationSource[] {
  const seen = new Set<string>();
  const merged: MigrationSource[] = [];
  for (const group of groups) {
    for (const source of group) {
      const key = JSON.stringify([source.path, source.line]);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push({ path: source.path, line: source.line });
    }
  }
  merged.sort(compareSources);
  return merged;
}

function parseSequenceInventory(
  value: MigrationSequenceInventory,
): Map<string, SequenceDefinition> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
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

interface ParsedDefault {
  readonly column: ColumnIdentity;
  readonly dependency: DefaultDependencyState;
  readonly sources: readonly MigrationSource[];
}

function parseDefaultInventory(value: MigrationDefaultInventory): Map<string, ParsedDefault> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.defaults) ||
    value.defaults.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const result = new Map<string, ParsedDefault>();
  for (const entry of value.defaults) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error('invalid dependency');
    const col = columnIdentity(entry.column);
    const key = columnKey(col);
    if (result.has(key)) throw new Error('invalid inventory');
    const dependency = normalizeDependency(entry.dependency);
    const sources = entry.sources === undefined ? [] : validateSourceList(entry.sources, true);
    result.set(key, { column: col, dependency, sources });
  }
  return result;
}

function parseColumnCorrespondence(
  value: readonly ColumnCorrespondence[] | undefined,
): Map<string, ColumnIdentity> {
  const result = new Map<string, ColumnIdentity>();
  if (value === undefined) return result;
  if (!Array.isArray(value) || value.length > LIMIT) throw new Error('invalid input');
  const targets = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error('invalid correspondence');
    const before = columnIdentity(entry.before);
    const after = columnIdentity(entry.after);
    const fromKey = columnKey(before);
    const toKey = columnKey(after);
    if (result.has(fromKey) || targets.has(toKey)) throw new Error('invalid correspondence');
    result.set(fromKey, after);
    targets.add(toKey);
  }
  return result;
}

interface ParsedRemoval {
  readonly column: ColumnIdentity;
  readonly order?: number;
  readonly sources: readonly MigrationSource[];
}

function parseRemovals(value: readonly PlannedColumnRemoval[]): Map<string, ParsedRemoval> {
  if (!Array.isArray(value) || value.length > LIMIT) throw new Error('invalid input');
  const result = new Map<string, ParsedRemoval>();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error('invalid removal');
    const column = columnIdentity(entry.column);
    const key = columnKey(column);
    if (result.has(key)) throw new Error('invalid removal');
    const order = validateOrder(entry.order);
    const sources = validateSourceList(entry.sources, false);
    result.set(key, order === undefined ? { column, sources } : { column, order, sources });
  }
  return result;
}

type ParsedOwnershipChange =
  | {
      readonly kind: 'transfer';
      readonly sequence: SequenceIdentity;
      readonly newOwner: ColumnIdentity;
      readonly order?: number;
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly kind: 'detach';
      readonly sequence: SequenceIdentity;
      readonly order?: number;
      readonly sources: readonly MigrationSource[];
    };

function parseOwnershipChanges(
  value: readonly OwnershipChange[] | undefined,
): Map<string, ParsedOwnershipChange[]> {
  const result = new Map<string, ParsedOwnershipChange[]>();
  if (value === undefined) return result;
  if (!Array.isArray(value) || value.length > LIMIT) throw new Error('invalid input');
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error('invalid ownership change');
    const sequence = sequenceIdentity(entry.sequence);
    const order = validateOrder(entry.order);
    const sources = validateSourceList(entry.sources, false);
    let parsed: ParsedOwnershipChange;
    if (entry.kind === 'transfer') {
      if (!('newOwner' in entry) || entry.newOwner === undefined)
        throw new Error('invalid ownership change');
      const newOwner = columnIdentity(entry.newOwner);
      parsed =
        order === undefined
          ? { kind: 'transfer', sequence, newOwner, sources }
          : { kind: 'transfer', sequence, newOwner, order, sources };
    } else if (entry.kind === 'detach') {
      if ('newOwner' in entry && (entry as { newOwner?: unknown }).newOwner !== undefined)
        throw new Error('invalid ownership change');
      parsed =
        order === undefined
          ? { kind: 'detach', sequence, sources }
          : { kind: 'detach', sequence, order, sources };
    } else {
      throw new Error('invalid ownership change');
    }
    const key = sequenceKey(sequence);
    const list = result.get(key);
    if (list) list.push(parsed);
    else result.set(key, [parsed]);
  }
  return result;
}

/**
 * Compares explicit normalized sequence ownership, column correspondence, default
 * dependencies, planned removals, and optional ordered ownership changes.
 * Performs no SQL parsing or I/O.
 */
export function compareMigrationSequenceSharedDefaults(
  input: MigrationSequenceSharedDefaultsInput,
): MigrationSequenceSharedDefaultsResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid input');
  }

  const topSources = validateSourceList(input.sources, false);
  const beforeSequences = parseSequenceInventory(input.before);
  const correspondence = parseColumnCorrespondence(input.columnCorrespondence);
  const beforeDefaults = parseDefaultInventory(input.beforeDefaults);
  const afterDefaults = parseDefaultInventory(input.afterDefaults);
  const removals = parseRemovals(input.removals);
  const ownershipChanges = parseOwnershipChanges(input.ownershipChanges);

  // Index before-defaults by referenced sequence identity.
  const consumersBySequence = new Map<string, ParsedDefault[]>();
  for (const entry of beforeDefaults.values()) {
    if (entry.dependency.state !== 'sequence') continue;
    const key = sequenceKey(entry.dependency.sequence);
    const list = consumersBySequence.get(key);
    if (list) list.push(entry);
    else consumersBySequence.set(key, [entry]);
  }

  const diagnostics: MigrationSequenceSharedDefaultsDiagnostic[] = [];

  for (const [seqKey, seqDef] of beforeSequences) {
    if (seqDef.ownership.state !== 'owned') continue;

    const owner = seqDef.ownership.owner;
    const ownerColKey = columnKey(owner);
    const removal = removals.get(ownerColKey);
    if (!removal) continue;

    const candidateDefaults = consumersBySequence.get(seqKey);
    if (!candidateDefaults || candidateDefaults.length === 0) continue;

    const survivingConsumers: SurvivingSequenceConsumer[] = [];
    const sourceGroups: (readonly MigrationSource[])[] = [topSources, removal.sources];
    let hasKnownRetainedConsumer = false;
    let hasUnknownConsumer = false;

    for (const beforeDefault of candidateDefaults) {
      const beforeColKey = columnKey(beforeDefault.column);
      if (removals.has(beforeColKey)) continue;

      const afterColumn = correspondence.get(beforeColKey) ?? beforeDefault.column;
      const afterDefault = afterDefaults.get(columnKey(afterColumn));
      if (!afterDefault) continue;

      if (
        afterDefault.dependency.state === 'sequence' &&
        sequenceKey(afterDefault.dependency.sequence) === seqKey
      ) {
        hasKnownRetainedConsumer = true;
        survivingConsumers.push({
          beforeColumn: { ...beforeDefault.column },
          afterColumn: { ...afterColumn },
          dependencyState: 'sequence',
        });
        sourceGroups.push(beforeDefault.sources, afterDefault.sources);
      } else if (afterDefault.dependency.state === 'unknown') {
        hasUnknownConsumer = true;
        survivingConsumers.push({
          beforeColumn: { ...beforeDefault.column },
          afterColumn: { ...afterColumn },
          dependencyState: 'unknown',
        });
        sourceGroups.push(beforeDefault.sources, afterDefault.sources);
      }
    }

    if (survivingConsumers.length === 0) continue;
    survivingConsumers.sort(compareConsumers);

    const changes = ownershipChanges.get(seqKey) ?? [];
    for (const change of changes) {
      sourceGroups.push(change.sources);
    }

    let code: SharedDefaultDiagnosticCode | undefined;

    if (changes.length === 0) {
      code = hasKnownRetainedConsumer
        ? 'sequence-lost-with-owner'
        : 'sequence-consumer-inconclusive';
    } else if (changes.length > 1) {
      code = 'sequence-ownership-order-ambiguous';
    } else {
      const change = changes[0]!;
      if (change.order === undefined || removal.order === undefined) {
        code = 'sequence-ownership-order-ambiguous';
      } else if (change.order === removal.order) {
        code = 'sequence-ownership-order-ambiguous';
      } else if (change.order < removal.order) {
        if (change.kind === 'detach') {
          code = undefined;
        } else {
          // Transfer before removal is only safe if the new owner itself is not removed.
          const newOwnerRemoval = removals.get(columnKey(change.newOwner));
          if (newOwnerRemoval) {
            sourceGroups.push(newOwnerRemoval.sources);
            code = hasKnownRetainedConsumer
              ? 'sequence-lost-with-owner'
              : 'sequence-consumer-inconclusive';
          } else {
            code = undefined;
          }
        }
      } else {
        // change.order > removal.order: removal already dropped the sequence.
        code = hasKnownRetainedConsumer
          ? 'sequence-lost-with-owner'
          : 'sequence-consumer-inconclusive';
      }
    }

    if (code === undefined) continue;
    // Keep explicit note when only unknown consumers exist on a lost/ambiguous path.
    const resolvedCode: SharedDefaultDiagnosticCode =
      code === 'sequence-ownership-order-ambiguous' &&
      !hasKnownRetainedConsumer &&
      hasUnknownConsumer
        ? 'sequence-consumer-inconclusive'
        : code;

    diagnostics.push({
      code: resolvedCode,
      sequence: { schema: seqDef.schema, sequence: seqDef.sequence },
      owner: { ...owner },
      ...(removal.order !== undefined ? { removalOrder: removal.order } : {}),
      consumers: survivingConsumers,
      sources: mergeSources(sourceGroups),
    });
  }

  diagnostics.sort((a, b) => compareSequences(a.sequence, b.sequence));

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
