/** Offline comparison of caller-normalized, complete sequence cycle inventories. */
import type { MigrationSource } from './migration-column-delta.js';

export type SequenceCycleMode = 'cycle' | 'no-cycle' | 'unknown';
export type SequenceIncrementDirection = 'ascending' | 'descending' | 'unknown';

export interface SequenceIdentity {
  readonly schema: string;
  readonly sequence: string;
}

export interface SequenceDefinition extends SequenceIdentity {
  readonly cycle: SequenceCycleMode;
  readonly increment?: string;
  readonly minValue?: string;
  readonly maxValue?: string;
}

export interface SequenceInventorySnapshot {
  readonly complete: boolean;
  readonly sequences: readonly SequenceDefinition[];
}

export interface SequenceRename {
  readonly from: SequenceIdentity;
  readonly to: SequenceIdentity;
}

export interface MigrationSequenceCycleDriftInput {
  readonly before: SequenceInventorySnapshot;
  readonly after: SequenceInventorySnapshot;
  readonly renames: readonly SequenceRename[];
  readonly sources: readonly MigrationSource[];
}

export interface SequenceBounds {
  readonly increment?: string;
  readonly incrementDirection: SequenceIncrementDirection;
  readonly minValue?: string;
  readonly maxValue?: string;
}

export interface SequenceCycleDriftDiagnostic {
  readonly code: 'sequence-cycle-enabled' | 'sequence-cycle-disabled';
  readonly sequence: SequenceIdentity;
  readonly renamedTo?: SequenceIdentity;
  readonly beforeCycle: 'cycle' | 'no-cycle';
  readonly afterCycle: 'cycle' | 'no-cycle';
  readonly before: SequenceBounds;
  readonly after: SequenceBounds;
  readonly sources: readonly MigrationSource[];
}

export interface SequenceCycleDriftInconclusive {
  readonly code: 'inconclusive';
  readonly reason: 'missing-cycle-metadata';
  readonly sequence: SequenceIdentity;
  readonly renamedTo?: SequenceIdentity;
  readonly beforeCycle: SequenceCycleMode;
  readonly afterCycle: SequenceCycleMode;
  readonly before: SequenceBounds;
  readonly after: SequenceBounds;
  readonly sources: readonly MigrationSource[];
}

export interface MigrationSequenceCycleDriftResult {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly SequenceCycleDriftDiagnostic[];
  readonly inconclusive: readonly SequenceCycleDriftInconclusive[];
}

const LIMIT = 10000;
const MAX_SOURCES = 100;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_PATH_LENGTH = 512;
const MAX_NUMERIC_LENGTH = 128;
const VERSION = '1.0.0';
const CYCLE_MODES = new Set<SequenceCycleMode>(['cycle', 'no-cycle', 'unknown']);
const DECIMAL_INTEGER = /^(0|-?[1-9][0-9]*)$/;
const SOURCE_PATH = /^[A-Za-z0-9_./-]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validText(value: unknown, max = MAX_IDENTIFIER_LENGTH): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= max &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function parseIdentity(value: unknown): SequenceIdentity {
  if (!isRecord(value)) throw new Error('invalid identity');
  const { schema, sequence } = value;
  if (!validText(schema) || !validText(sequence)) throw new Error('invalid identity');
  return { schema, sequence };
}

function key(value: SequenceIdentity): string {
  return JSON.stringify([value.schema, value.sequence]);
}

function parseOptionalInteger(value: unknown): { text: string; numeric: bigint } | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_NUMERIC_LENGTH ||
    !DECIMAL_INTEGER.test(value)
  ) {
    throw new Error('invalid sequence metadata');
  }
  return { text: value, numeric: BigInt(value) };
}

interface NormalizedSequence {
  readonly identity: SequenceIdentity;
  readonly cycle: SequenceCycleMode;
  readonly bounds: SequenceBounds;
}

function parseSequence(entry: unknown): NormalizedSequence {
  const identity = parseIdentity(entry);
  if (!isRecord(entry) || !CYCLE_MODES.has(entry.cycle as SequenceCycleMode)) {
    throw new Error('invalid sequence metadata');
  }
  const increment = parseOptionalInteger(entry.increment);
  if (increment && increment.numeric === 0n) throw new Error('invalid sequence metadata');
  const minValue = parseOptionalInteger(entry.minValue);
  const maxValue = parseOptionalInteger(entry.maxValue);
  if (minValue && maxValue && minValue.numeric > maxValue.numeric) {
    throw new Error('invalid sequence metadata');
  }
  const incrementDirection: SequenceIncrementDirection = !increment
    ? 'unknown'
    : increment.numeric > 0n
      ? 'ascending'
      : 'descending';
  const bounds: SequenceBounds = {
    ...(increment ? { increment: increment.text } : {}),
    incrementDirection,
    ...(minValue ? { minValue: minValue.text } : {}),
    ...(maxValue ? { maxValue: maxValue.text } : {}),
  };
  return { identity, cycle: entry.cycle as SequenceCycleMode, bounds };
}

function parseInventory(snapshot: unknown): Map<string, NormalizedSequence> {
  if (
    !isRecord(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.sequences) ||
    snapshot.sequences.length > LIMIT
  ) {
    throw new Error('invalid inventory');
  }
  if (!snapshot.complete) throw new Error('incomplete inventory');
  const result = new Map<string, NormalizedSequence>();
  for (let i = 0; i < snapshot.sequences.length; i++) {
    if (!Object.hasOwn(snapshot.sequences, i)) throw new Error('invalid inventory');
    const normalized = parseSequence(snapshot.sequences[i]);
    const idKey = key(normalized.identity);
    if (result.has(idKey)) throw new Error('duplicate sequence definition');
    result.set(idKey, normalized);
  }
  return result;
}

function parseSources(value: unknown): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SOURCES) {
    throw new Error('invalid sources');
  }
  const sources: MigrationSource[] = [];
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) throw new Error('invalid source');
    const source = value[i];
    if (
      !isRecord(source) ||
      !validText(source.path, MAX_PATH_LENGTH) ||
      !SOURCE_PATH.test(source.path) ||
      source.path.split('/').some((part) => !part || part === '.' || part === '..') ||
      !Number.isSafeInteger(source.line) ||
      (source.line as number) < 1
    ) {
      throw new Error('invalid source');
    }
    sources.push({ path: source.path, line: source.line as number });
  }
  sources.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line) {
      throw new Error('invalid source');
    }
  }
  return sources;
}

function parseRenames(
  value: unknown,
  before: Map<string, NormalizedSequence>,
  after: Map<string, NormalizedSequence>,
): Map<string, SequenceIdentity> {
  if (!Array.isArray(value) || value.length > LIMIT) throw new Error('invalid input');
  const renames = new Map<string, SequenceIdentity>();
  const targets = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) throw new Error('invalid rename');
    const rename = value[i];
    if (!isRecord(rename)) throw new Error('invalid rename');
    const from = parseIdentity(rename.from);
    const to = parseIdentity(rename.to);
    const fromKey = key(from);
    const toKey = key(to);
    if (
      fromKey === toKey ||
      !before.has(fromKey) ||
      !after.has(toKey) ||
      renames.has(fromKey) ||
      targets.has(toKey)
    ) {
      throw new Error('conflicting rename');
    }
    renames.set(fromKey, to);
    targets.add(toKey);
  }
  for (const idKey of before.keys()) {
    if (!renames.has(idKey) && after.has(idKey) && targets.has(idKey)) {
      throw new Error('conflicting rename');
    }
  }
  return renames;
}

/** Reports only static cycle-mode changes on retained sequences; no SQL or DB access is performed. */
export function analyzeMigrationSequenceCycleDrift(
  input: MigrationSequenceCycleDriftInput,
): MigrationSequenceCycleDriftResult {
  if (!isRecord(input)) throw new Error('invalid input');
  const sources = parseSources(input.sources);
  const before = parseInventory(input.before);
  const after = parseInventory(input.after);
  const renames = parseRenames(input.renames, before, after);

  const diagnostics: SequenceCycleDriftDiagnostic[] = [];
  const inconclusive: SequenceCycleDriftInconclusive[] = [];

  for (const [idKey, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const renamedTo = renames.get(idKey);
    const next = after.get(renamedTo ? key(renamedTo) : idKey);
    if (!next) continue;

    if (previous.cycle === 'unknown' || next.cycle === 'unknown') {
      inconclusive.push({
        code: 'inconclusive',
        reason: 'missing-cycle-metadata',
        sequence: previous.identity,
        ...(renamedTo ? { renamedTo } : {}),
        beforeCycle: previous.cycle,
        afterCycle: next.cycle,
        before: previous.bounds,
        after: next.bounds,
        sources,
      });
      continue;
    }

    if (previous.cycle === next.cycle) continue;

    diagnostics.push({
      code: next.cycle === 'cycle' ? 'sequence-cycle-enabled' : 'sequence-cycle-disabled',
      sequence: previous.identity,
      ...(renamedTo ? { renamedTo } : {}),
      beforeCycle: previous.cycle,
      afterCycle: next.cycle,
      before: previous.bounds,
      after: next.bounds,
      sources,
    });
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
    inconclusive,
  };
}
