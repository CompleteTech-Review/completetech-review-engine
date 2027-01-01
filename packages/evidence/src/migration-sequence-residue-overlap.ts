/** Offline pairwise residue-overlap comparison for caller-normalized ascending noncycling sequences. */
import type { MigrationSource } from './migration-column-delta.js';

export interface SequenceIdentity {
  readonly schema: string;
  readonly name: string;
}

export type SequenceCycleMode = 'no-cycle' | 'cycle' | 'unknown';

/** Unknown increments are retained as explicit uncertainty instead of being guessed. */
export type SequenceIncrement =
  { readonly kind: 'integer'; readonly value: string } | { readonly kind: 'unknown' };

export interface SequenceDefinition extends SequenceIdentity {
  readonly keySpace?: string;
  readonly increment: SequenceIncrement;
  readonly start?: string;
  readonly minValue?: string;
  readonly maxValue?: string;
  readonly cycle?: SequenceCycleMode;
}

export interface MigrationSequenceResidueOverlapInput {
  readonly before: {
    readonly complete: boolean;
    readonly sequences: readonly SequenceDefinition[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly sequences: readonly SequenceDefinition[];
  };
  readonly renames: readonly {
    readonly from: SequenceIdentity;
    readonly to: SequenceIdentity;
  }[];
  readonly sources: readonly MigrationSource[];
}

export interface SequenceResidueSnapshot {
  readonly start: string;
  readonly increment: string;
  readonly minValue: string;
  readonly maxValue: string;
}

export interface MigrationSequenceResidueOverlapDiagnostic {
  readonly code: 'sequence-residue-overlap-introduced';
  readonly assessment: 'possible-overlap-only';
  readonly keySpace: string;
  readonly sequences: readonly [SequenceIdentity, SequenceIdentity];
  readonly firstSharedValue: string;
  readonly rangeAlreadyOverlapped: boolean;
  readonly before?: readonly [SequenceResidueSnapshot, SequenceResidueSnapshot];
  readonly after: readonly [SequenceResidueSnapshot, SequenceResidueSnapshot];
  readonly sources: readonly MigrationSource[];
}

export type ResidueOverlapInconclusiveReason =
  | 'incomplete-inventory'
  | 'pair-limit-exceeded'
  | 'unsupported-cycle-mode'
  | 'unknown-cycle-mode'
  | 'unknown-increment'
  | 'unsupported-direction'
  | 'incomplete-bounds'
  | 'unsupported-start-outside-bounds';

export interface MigrationSequenceResidueOverlapInconclusive {
  readonly code: 'inconclusive';
  readonly reason: ResidueOverlapInconclusiveReason;
  readonly keySpace?: string;
  readonly sequences?: readonly [SequenceIdentity, SequenceIdentity];
}

export interface MigrationSequenceResidueOverlapResult {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationSequenceResidueOverlapDiagnostic[];
  readonly inconclusive: readonly MigrationSequenceResidueOverlapInconclusive[];
}

const LIMIT = 10000;
const MAX_PAIRS = 10000;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_INTEGER_LENGTH = 256;
const MAX_SOURCES = 100;
const MAX_PATH_LENGTH = 512;
const VERSION = '1.0.0';
const INTEGER_TEXT = /^-?(?:0|[1-9][0-9]*)$/;
const CYCLE_MODES = new Set<SequenceCycleMode>(['no-cycle', 'cycle', 'unknown']);
const SOURCE_PATH = /^[A-Za-z0-9_./-]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validText(value: unknown, max = MAX_IDENTIFIER_LENGTH): value is string {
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

function identity(value: unknown): SequenceIdentity {
  if (!isRecord(value)) throw new Error('invalid identity');
  const { schema, name } = value;
  if (!validText(schema) || !validText(name)) throw new Error('invalid identity');
  return { schema, name };
}

function key(value: SequenceIdentity): string {
  return JSON.stringify([value.schema, value.name]);
}

function parseInteger(value: unknown, errorMessage: string): bigint {
  if (typeof value !== 'string' || value.length > MAX_INTEGER_LENGTH || !INTEGER_TEXT.test(value))
    throw new Error(errorMessage);
  return BigInt(value);
}

function parseStep(value: unknown): bigint {
  const step = parseInteger(value, 'invalid sequence increment');
  if (step === 0n) throw new Error('invalid sequence increment');
  return step;
}

function positiveMod(value: bigint, modulus: bigint): bigint {
  const remainder = value % modulus;
  return remainder < 0n ? remainder + modulus : remainder;
}

function extendedGcd(a: bigint, b: bigint): { gcd: bigint; x: bigint } {
  let oldR = a;
  let r = b;
  let oldS = 1n;
  let s = 0n;
  while (r !== 0n) {
    const quotient = oldR / r;
    [oldR, r] = [r, oldR - quotient * r];
    [oldS, s] = [s, oldS - quotient * s];
  }
  return { gcd: oldR, x: oldS };
}

interface NormalizedSequence {
  readonly id: SequenceIdentity;
  readonly idKey: string;
  readonly keySpace?: string;
  readonly increment:
    { readonly kind: 'integer'; readonly value: bigint } | { readonly kind: 'unknown' };
  readonly start?: bigint;
  readonly minValue?: bigint;
  readonly maxValue?: bigint;
  readonly cycle: SequenceCycleMode;
}

interface SupportedSequence {
  readonly id: SequenceIdentity;
  readonly start: bigint;
  readonly increment: bigint;
  readonly minValue: bigint;
  readonly maxValue: bigint;
}

function classifySupport(entry: NormalizedSequence):
  | { readonly ok: true; readonly sequence: SupportedSequence }
  | {
      readonly ok: false;
      readonly reason: Exclude<
        ResidueOverlapInconclusiveReason,
        'incomplete-inventory' | 'pair-limit-exceeded'
      >;
    } {
  if (entry.cycle === 'cycle') return { ok: false, reason: 'unsupported-cycle-mode' };
  if (entry.cycle === 'unknown') return { ok: false, reason: 'unknown-cycle-mode' };
  if (entry.increment.kind !== 'integer') return { ok: false, reason: 'unknown-increment' };
  if (entry.increment.value <= 0n) return { ok: false, reason: 'unsupported-direction' };
  if (entry.start === undefined || entry.minValue === undefined || entry.maxValue === undefined) {
    return { ok: false, reason: 'incomplete-bounds' };
  }
  if (entry.start < entry.minValue || entry.start > entry.maxValue) {
    return { ok: false, reason: 'unsupported-start-outside-bounds' };
  }
  return {
    ok: true,
    sequence: {
      id: entry.id,
      start: entry.start,
      increment: entry.increment.value,
      minValue: entry.minValue,
      maxValue: entry.maxValue,
    },
  };
}

function classifyPair(
  a: NormalizedSequence,
  b: NormalizedSequence,
):
  | { readonly ok: true; readonly pair: readonly [SupportedSequence, SupportedSequence] }
  | {
      readonly ok: false;
      readonly reason: Exclude<
        ResidueOverlapInconclusiveReason,
        'incomplete-inventory' | 'pair-limit-exceeded'
      >;
    } {
  const first = classifySupport(a);
  if (!first.ok) return first;
  const second = classifySupport(b);
  if (!second.ok) return second;
  return { ok: true, pair: [first.sequence, second.sequence] };
}

function snapshot(entry: SupportedSequence): SequenceResidueSnapshot {
  return {
    start: entry.start.toString(),
    increment: entry.increment.toString(),
    minValue: entry.minValue.toString(),
    maxValue: entry.maxValue.toString(),
  };
}

function rangesOverlap(a: SupportedSequence, b: SupportedSequence): boolean {
  const low = a.start > b.start ? a.start : b.start;
  const high = a.maxValue < b.maxValue ? a.maxValue : b.maxValue;
  return low <= high;
}

/**
 * Computes the smallest shared reachable integer x = s1 + k1*d1 = s2 + k2*d2
 * with k1, k2 >= 0 and x <= min(max1, max2) without enumerating values.
 */
function firstSharedValue(a: SupportedSequence, b: SupportedSequence): bigint | undefined {
  const high = a.maxValue < b.maxValue ? a.maxValue : b.maxValue;
  const low = a.start > b.start ? a.start : b.start;
  if (low > high) return undefined;

  const { gcd, x: invCandidate } = extendedGcd(a.increment, b.increment);
  const delta = b.start - a.start;
  if (delta % gcd !== 0n) return undefined;

  const d2Reduced = b.increment / gcd;
  const deltaReduced = delta / gcd;
  const k1Base = positiveMod(invCandidate * deltaReduced, d2Reduced);
  const lcm = (a.increment / gcd) * b.increment;

  let candidate = a.start + k1Base * a.increment;
  if (candidate < low) {
    const steps = (low - candidate + lcm - 1n) / lcm;
    candidate += steps * lcm;
  }
  return candidate <= high ? candidate : undefined;
}

function parseInventory(
  value: MigrationSequenceResidueOverlapInput['before'],
): Map<string, NormalizedSequence> {
  if (
    !isRecord(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sequences) ||
    value.sequences.length > LIMIT
  ) {
    throw new Error('invalid inventory');
  }
  const result = new Map<string, NormalizedSequence>();
  for (let i = 0; i < value.sequences.length; i++) {
    if (!Object.hasOwn(value.sequences, i)) throw new Error('invalid inventory');
    const entry = value.sequences[i];
    const id = identity(entry);
    if (!isRecord(entry)) throw new Error('invalid sequence metadata');

    let keySpace: string | undefined;
    if (entry.keySpace !== undefined) {
      if (!validText(entry.keySpace)) throw new Error('invalid key space');
      keySpace = entry.keySpace;
    }

    const start =
      entry.start !== undefined
        ? parseInteger(entry.start, 'invalid sequence metadata')
        : undefined;
    const minValue =
      entry.minValue !== undefined
        ? parseInteger(entry.minValue, 'invalid sequence metadata')
        : undefined;
    const maxValue =
      entry.maxValue !== undefined
        ? parseInteger(entry.maxValue, 'invalid sequence metadata')
        : undefined;
    if (minValue !== undefined && maxValue !== undefined && minValue > maxValue) {
      throw new Error('invalid sequence metadata');
    }

    const cycle: SequenceCycleMode =
      entry.cycle === undefined ? 'unknown' : (entry.cycle as SequenceCycleMode);
    if (!CYCLE_MODES.has(cycle)) throw new Error('invalid sequence metadata');

    let increment: NormalizedSequence['increment'];
    if (!isRecord(entry.increment)) throw new Error('invalid sequence increment');
    if (entry.increment.kind === 'unknown') {
      increment = { kind: 'unknown' };
    } else if (entry.increment.kind === 'integer') {
      increment = { kind: 'integer', value: parseStep(entry.increment.value) };
    } else {
      throw new Error('invalid sequence increment');
    }

    const idKey = key(id);
    if (result.has(idKey)) throw new Error('invalid inventory');
    result.set(idKey, {
      id,
      idKey,
      ...(keySpace !== undefined ? { keySpace } : {}),
      increment,
      ...(start !== undefined ? { start } : {}),
      ...(minValue !== undefined ? { minValue } : {}),
      ...(maxValue !== undefined ? { maxValue } : {}),
      cycle,
    });
  }
  return result;
}

function sourceList(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SOURCES) {
    throw new Error('invalid sources');
  }
  const sources = Array.from(value, (source) => {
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
    return { path: source.path, line: source.line as number };
  }).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line) {
      throw new Error('invalid source');
    }
  }
  return sources;
}

function parseRenames(
  value: MigrationSequenceResidueOverlapInput['renames'],
  before: Map<string, NormalizedSequence>,
  after: Map<string, NormalizedSequence>,
): Map<string, string> {
  if (!Array.isArray(value) || value.length > LIMIT) throw new Error('invalid input');
  const forward = new Map<string, string>();
  const reverse = new Map<string, string>();
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) throw new Error('invalid rename');
    const rename = value[i];
    if (!isRecord(rename)) throw new Error('invalid rename');
    const fromKey = key(identity(rename.from));
    const toKey = key(identity(rename.to));
    if (
      fromKey === toKey ||
      !before.has(fromKey) ||
      !after.has(toKey) ||
      forward.has(fromKey) ||
      reverse.has(toKey)
    ) {
      throw new Error('conflicting rename');
    }
    forward.set(fromKey, toKey);
    reverse.set(toKey, fromKey);
  }
  for (const idKey of before.keys()) {
    if (!forward.has(idKey) && after.has(idKey) && reverse.has(idKey)) {
      throw new Error('conflicting rename');
    }
  }
  return reverse;
}

/**
 * Compares pairs of ascending noncycling integer sequences explicitly assigned to
 * the same key space and reports newly introduced possible residue overlap only.
 * Performs no SQL parsing, database access, or claims about live state or collisions.
 */
export function compareMigrationSequenceResidueOverlaps(
  input: MigrationSequenceResidueOverlapInput,
): MigrationSequenceResidueOverlapResult {
  if (!isRecord(input)) throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = parseInventory(input.before);
  const after = parseInventory(input.after);
  const afterToBefore = parseRenames(input.renames, before, after);

  const diagnostics: MigrationSequenceResidueOverlapDiagnostic[] = [];
  const inconclusive: MigrationSequenceResidueOverlapInconclusive[] = [];

  if (!input.before.complete || !input.after.complete) {
    inconclusive.push({ code: 'inconclusive', reason: 'incomplete-inventory' });
    return {
      provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
      diagnostics,
      inconclusive,
    };
  }

  const byKeySpace = new Map<string, NormalizedSequence[]>();
  for (const entry of after.values()) {
    if (entry.keySpace === undefined) continue;
    let group = byKeySpace.get(entry.keySpace);
    if (!group) {
      group = [];
      byKeySpace.set(entry.keySpace, group);
    }
    group.push(entry);
  }

  const sortedKeySpaces = [...byKeySpace.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  let pairsChecked = 0;

  outer: for (const keySpace of sortedKeySpaces) {
    const members = byKeySpace.get(keySpace)!;
    members.sort((a, b) => (a.idKey < b.idKey ? -1 : a.idKey > b.idKey ? 1 : 0));

    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        if (pairsChecked >= MAX_PAIRS) {
          inconclusive.push({ code: 'inconclusive', reason: 'pair-limit-exceeded', keySpace });
          break outer;
        }
        pairsChecked++;

        const afterA = members[i]!;
        const afterB = members[j]!;
        const afterCheck = classifyPair(afterA, afterB);
        if (!afterCheck.ok) {
          inconclusive.push({
            code: 'inconclusive',
            reason: afterCheck.reason,
            keySpace,
            sequences: [afterA.id, afterB.id],
          });
          continue;
        }

        const [supportedAfterA, supportedAfterB] = afterCheck.pair;
        const afterShared = firstSharedValue(supportedAfterA, supportedAfterB);
        if (afterShared === undefined) continue;

        const beforeA = before.get(afterToBefore.get(afterA.idKey) ?? afterA.idKey);
        const beforeB = before.get(afterToBefore.get(afterB.idKey) ?? afterB.idKey);

        if (beforeA && beforeB && beforeA.keySpace === keySpace && beforeB.keySpace === keySpace) {
          const beforeCheck = classifyPair(beforeA, beforeB);
          if (!beforeCheck.ok) {
            inconclusive.push({
              code: 'inconclusive',
              reason: beforeCheck.reason,
              keySpace,
              sequences: [afterA.id, afterB.id],
            });
            continue;
          }
          const [supportedBeforeA, supportedBeforeB] = beforeCheck.pair;
          const beforeShared = firstSharedValue(supportedBeforeA, supportedBeforeB);
          if (beforeShared !== undefined) continue;

          diagnostics.push({
            code: 'sequence-residue-overlap-introduced',
            assessment: 'possible-overlap-only',
            keySpace,
            sequences: [afterA.id, afterB.id],
            firstSharedValue: afterShared.toString(),
            rangeAlreadyOverlapped: rangesOverlap(supportedBeforeA, supportedBeforeB),
            before: [snapshot(supportedBeforeA), snapshot(supportedBeforeB)],
            after: [snapshot(supportedAfterA), snapshot(supportedAfterB)],
            sources,
          });
        } else {
          diagnostics.push({
            code: 'sequence-residue-overlap-introduced',
            assessment: 'possible-overlap-only',
            keySpace,
            sequences: [afterA.id, afterB.id],
            firstSharedValue: afterShared.toString(),
            rangeAlreadyOverlapped: false,
            after: [snapshot(supportedAfterA), snapshot(supportedAfterB)],
            sources,
          });
        }
      }
    }
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
    inconclusive,
  };
}
