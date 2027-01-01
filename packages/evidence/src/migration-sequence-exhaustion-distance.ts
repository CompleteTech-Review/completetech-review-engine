/** Offline comparison of configured reachable values in noncycling sequences. */
import type { MigrationSource } from './migration-column-delta.js';

export interface SequenceIdentity {
  readonly schema: string;
  readonly name: string;
}

export type SequenceCycleMode = 'no-cycle' | 'cycle' | 'unknown';

export interface SequenceDefinition extends SequenceIdentity {
  readonly cycle: SequenceCycleMode;
  readonly increment?: string;
  readonly start?: string;
  readonly restart?: string;
  readonly minValue?: string;
  readonly maxValue?: string;
}

export interface MigrationSequenceExhaustionDistanceInput {
  readonly before: {
    readonly complete: boolean;
    readonly sequences: readonly SequenceDefinition[];
  };
  readonly after: { readonly complete: boolean; readonly sequences: readonly SequenceDefinition[] };
  readonly renames: readonly {
    readonly from: SequenceIdentity;
    readonly to: SequenceIdentity;
  }[];
  readonly sources: readonly MigrationSource[];
}

export interface SequenceCapacitySnapshot {
  readonly start: string;
  readonly increment: string;
  readonly bound: string;
  readonly reachableValues: string;
}

export interface MigrationSequenceExhaustionDistanceDiagnostic {
  readonly code: 'sequence-reachable-capacity-reduced';
  readonly sequence: SequenceIdentity;
  readonly renamedTo?: SequenceIdentity;
  readonly before: SequenceCapacitySnapshot;
  readonly after: SequenceCapacitySnapshot;
  readonly sources: readonly MigrationSource[];
}

export interface MigrationSequenceExhaustionDistanceInconclusive {
  readonly code: 'inconclusive';
  readonly reason:
    | 'incomplete-inventory'
    | 'unknown-cycle-mode'
    | 'cycling-sequence'
    | 'missing-sequence-metadata';
  readonly sequence?: SequenceIdentity;
  readonly renamedTo?: SequenceIdentity;
  readonly sources?: readonly MigrationSource[];
}

const LIMIT = 10000;
const VERSION = '1.0.0';
const INTEGER_TEXT = /^(0|-?[1-9][0-9]*)$/;

function validText(value: unknown, max = 256): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= max &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function identity(value: unknown): SequenceIdentity {
  if (!record(value) || !validText(value.schema) || !validText(value.name))
    throw new Error('invalid identity');
  return { schema: value.schema, name: value.name };
}

function key(value: SequenceIdentity): string {
  return JSON.stringify([value.schema, value.name]);
}

function integer(value: unknown): bigint | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > 256 || !INTEGER_TEXT.test(value))
    throw new Error('invalid sequence metadata');
  return BigInt(value);
}

interface NormalizedSequence {
  readonly id: SequenceIdentity;
  readonly cycle: SequenceCycleMode;
  readonly increment?: bigint;
  readonly start?: bigint;
  readonly restart?: bigint;
  readonly minValue?: bigint;
  readonly maxValue?: bigint;
}

function inventory(value: unknown): Map<string, NormalizedSequence> {
  if (
    !record(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sequences) ||
    value.sequences.length > LIMIT
  )
    throw new Error('invalid inventory');
  const result = new Map<string, NormalizedSequence>();
  for (let i = 0; i < value.sequences.length; i++) {
    if (!Object.hasOwn(value.sequences, i)) throw new Error('invalid inventory');
    const entry = value.sequences[i];
    const id = identity(entry);
    if (!record(entry) || !['no-cycle', 'cycle', 'unknown'].includes(String(entry.cycle)))
      throw new Error('invalid sequence metadata');
    const increment = integer(entry.increment);
    if (increment === 0n) throw new Error('invalid sequence metadata');
    const start = integer(entry.start);
    const restart = integer(entry.restart);
    const minValue = integer(entry.minValue);
    const maxValue = integer(entry.maxValue);
    if (minValue !== undefined && maxValue !== undefined && minValue > maxValue)
      throw new Error('invalid sequence metadata');
    const idKey = key(id);
    if (result.has(idKey)) throw new Error('duplicate sequence definition');
    result.set(idKey, {
      id,
      cycle: entry.cycle as SequenceCycleMode,
      ...(increment === undefined ? {} : { increment }),
      ...(start === undefined ? {} : { start }),
      ...(restart === undefined ? {} : { restart }),
      ...(minValue === undefined ? {} : { minValue }),
      ...(maxValue === undefined ? {} : { maxValue }),
    });
  }
  return result;
}

function sourceList(value: unknown): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error('invalid sources');
  const sources: MigrationSource[] = [];
  for (let i = 0; i < value.length; i++) {
    const source = value[i];
    if (
      !record(source) ||
      !validText(source.path, 512) ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((part: string) => !part || part === '.' || part === '..') ||
      !Number.isSafeInteger(source.line) ||
      (source.line as number) < 1
    )
      throw new Error('invalid source');
    sources.push({ path: source.path, line: source.line as number });
  }
  sources.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line)
      throw new Error('invalid source');
  }
  return sources;
}

function capacity(sequence: NormalizedSequence): SequenceCapacitySnapshot | undefined {
  if (sequence.cycle !== 'no-cycle' || sequence.increment === undefined) return undefined;
  const start = sequence.restart ?? sequence.start;
  const increment = sequence.increment;
  const bound = increment > 0n ? sequence.maxValue : sequence.minValue;
  if (
    start === undefined ||
    bound === undefined ||
    (increment > 0n ? bound < start : bound > start)
  )
    return undefined;
  const distance = increment > 0n ? bound - start : start - bound;
  return {
    start: start.toString(),
    increment: increment.toString(),
    bound: bound.toString(),
    reachableValues: (distance / (increment > 0n ? increment : -increment) + 1n).toString(),
  };
}

/** Reports only configured reachable-capacity reductions; it never reads database state. */
export function compareMigrationSequenceExhaustionDistance(
  input: MigrationSequenceExhaustionDistanceInput,
): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationSequenceExhaustionDistanceDiagnostic[];
  readonly inconclusive: readonly MigrationSequenceExhaustionDistanceInconclusive[];
} {
  if (!record(input) || !Array.isArray(input.renames) || input.renames.length > LIMIT)
    throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  const renames = new Map<string, SequenceIdentity>();
  const targets = new Set<string>();
  for (const rename of input.renames) {
    if (!record(rename)) throw new Error('invalid rename');
    const from = identity(rename.from);
    const to = identity(rename.to);
    const a = key(from);
    const b = key(to);
    if (a === b || !before.has(a) || !after.has(b) || renames.has(a) || targets.has(b))
      throw new Error('conflicting rename');
    renames.set(a, to);
    targets.add(b);
  }
  for (const id of before.keys())
    if (!renames.has(id) && after.has(id) && targets.has(id)) throw new Error('conflicting rename');

  const diagnostics: MigrationSequenceExhaustionDistanceDiagnostic[] = [];
  const inconclusive: MigrationSequenceExhaustionDistanceInconclusive[] = [];
  if (!input.before.complete || !input.after.complete) {
    inconclusive.push({ code: 'inconclusive', reason: 'incomplete-inventory' });
  } else {
    for (const [id, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const renamedTo = renames.get(id);
      const next = after.get(renamedTo ? key(renamedTo) : id);
      if (!next) continue;
      const oldCapacity = capacity(previous);
      const newCapacity = capacity(next);
      if (!oldCapacity || !newCapacity) {
        const reason =
          previous.cycle === 'unknown' || next.cycle === 'unknown'
            ? 'unknown-cycle-mode'
            : previous.cycle === 'cycle' || next.cycle === 'cycle'
              ? 'cycling-sequence'
              : 'missing-sequence-metadata';
        inconclusive.push({
          code: 'inconclusive',
          reason,
          sequence: previous.id,
          ...(renamedTo ? { renamedTo } : {}),
          sources,
        });
        continue;
      }
      if (BigInt(newCapacity.reachableValues) < BigInt(oldCapacity.reachableValues)) {
        diagnostics.push({
          code: 'sequence-reachable-capacity-reduced',
          sequence: previous.id,
          ...(renamedTo ? { renamedTo } : {}),
          before: oldCapacity,
          after: newCapacity,
          sources,
        });
      }
    }
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
    inconclusive,
  };
}
