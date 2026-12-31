/** Offline comparison of caller-normalized effective integer sequence increments. */
import type { MigrationSource } from './migration-column-delta.js';

export interface SequenceIdentity {
  readonly schema: string;
  readonly name: string;
}

/** Unknown increments are retained as explicit uncertainty instead of being guessed. */
export type SequenceIncrement =
  { readonly kind: 'integer'; readonly value: string } | { readonly kind: 'unknown' };

export interface SequenceDefinition extends SequenceIdentity {
  readonly increment: SequenceIncrement;
  readonly start?: string;
  readonly minValue?: string;
  readonly maxValue?: string;
}

export interface MigrationSequenceStepsInput {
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

export interface SequenceStepSnapshot {
  readonly increment: string;
  readonly magnitude: string;
  readonly direction: 'ascending' | 'descending';
}

export interface MigrationSequenceStepDiagnostic {
  readonly code: 'sequence-increment-sign-reversal' | 'sequence-increment-magnitude-change';
  readonly sequence: SequenceIdentity;
  readonly renamedTo?: SequenceIdentity;
  readonly before: SequenceStepSnapshot;
  readonly after: SequenceStepSnapshot;
  readonly sources: readonly MigrationSource[];
}

export interface MigrationSequenceStepInconclusive {
  readonly code: 'inconclusive';
  readonly reason: 'incomplete-inventory' | 'unknown-increment';
  readonly sequence?: SequenceIdentity;
}

const LIMIT = 10000;
const VERSION = '1.0.0';
const INTEGER_TEXT = /^-?(?:0|[1-9][0-9]*)$/;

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

function identity(value: SequenceIdentity): SequenceIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  const { schema, name } = value;
  if (![schema, name].every((part) => validText(part))) throw new Error('invalid identity');
  return { schema, name };
}

function key(value: SequenceIdentity): string {
  return JSON.stringify([value.schema, value.name]);
}

function parseInteger(value: unknown, errorMessage: string): bigint {
  if (typeof value !== 'string' || value.length > 256 || !INTEGER_TEXT.test(value))
    throw new Error(errorMessage);
  return BigInt(value);
}

function parseStep(value: unknown): bigint {
  const step = parseInteger(value, 'invalid sequence increment');
  if (step === 0n) throw new Error('invalid sequence increment');
  return step;
}

function snapshot(step: bigint): SequenceStepSnapshot {
  const magnitude = step < 0n ? -step : step;
  return {
    increment: step.toString(),
    magnitude: magnitude.toString(),
    direction: step > 0n ? 'ascending' : 'descending',
  };
}

interface NormalizedSequence {
  readonly id: SequenceIdentity;
  readonly increment:
    { readonly kind: 'integer'; readonly value: bigint } | { readonly kind: 'unknown' };
}

function inventory(value: MigrationSequenceStepsInput['before']): Map<string, NormalizedSequence> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sequences) ||
    value.sequences.length > LIMIT
  )
    throw new Error('invalid inventory');
  const result = new Map<string, NormalizedSequence>();
  for (const entry of value.sequences) {
    const id = identity(entry);
    if (entry.start !== undefined) parseInteger(entry.start, 'invalid sequence metadata');
    if (entry.minValue !== undefined) parseInteger(entry.minValue, 'invalid sequence metadata');
    if (entry.maxValue !== undefined) parseInteger(entry.maxValue, 'invalid sequence metadata');
    let increment: NormalizedSequence['increment'];
    if (!entry.increment || typeof entry.increment !== 'object' || Array.isArray(entry.increment))
      throw new Error('invalid sequence increment');
    if (entry.increment.kind === 'unknown') {
      increment = { kind: 'unknown' };
    } else if (entry.increment.kind === 'integer') {
      increment = { kind: 'integer', value: parseStep(entry.increment.value) };
    } else {
      throw new Error('invalid sequence increment');
    }
    const idKey = key(id);
    if (result.has(idKey)) throw new Error('invalid inventory');
    result.set(idKey, { id, increment });
  }
  return result;
}

function sourceList(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error('invalid sources');
  const sources = Array.from(value, (source) => {
    if (
      !source ||
      typeof source !== 'object' ||
      Array.isArray(source) ||
      !validText(source.path, 512) ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((part: string) => !part || part === '.' || part === '..') ||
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
  return sources;
}

/** Reports static sequence increment configuration drift without querying a database or predicting collisions. */
export function compareMigrationSequenceSteps(input: MigrationSequenceStepsInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationSequenceStepDiagnostic[];
  readonly inconclusive: readonly MigrationSequenceStepInconclusive[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.renames) ||
    input.renames.length > LIMIT
  )
    throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  const renames = new Map<string, SequenceIdentity>();
  const targets = new Set<string>();
  for (const rename of input.renames) {
    if (!rename) throw new Error('invalid rename');
    const from = identity(rename.from);
    const to = identity(rename.to);
    const a = key(from);
    const b = key(to);
    if (a === b || !before.has(a) || !after.has(b) || renames.has(a) || targets.has(b))
      throw new Error('conflicting rename');
    renames.set(a, to);
    targets.add(b);
  }
  for (const id of before.keys()) {
    if (!renames.has(id) && after.has(id) && targets.has(id)) throw new Error('conflicting rename');
  }

  const diagnostics: MigrationSequenceStepDiagnostic[] = [];
  const inconclusive: MigrationSequenceStepInconclusive[] = [];
  if (!input.before.complete || !input.after.complete) {
    inconclusive.push({ code: 'inconclusive', reason: 'incomplete-inventory' });
  } else {
    for (const [id, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const renamedTo = renames.get(id);
      const next = after.get(renamedTo ? key(renamedTo) : id);
      if (!next) continue;
      if (previous.increment.kind !== 'integer' || next.increment.kind !== 'integer') {
        inconclusive.push({
          code: 'inconclusive',
          reason: 'unknown-increment',
          sequence: previous.id,
        });
        continue;
      }
      const oldStep = snapshot(previous.increment.value);
      const newStep = snapshot(next.increment.value);
      if (oldStep.direction !== newStep.direction) {
        diagnostics.push({
          code: 'sequence-increment-sign-reversal',
          sequence: previous.id,
          ...(renamedTo ? { renamedTo } : {}),
          before: oldStep,
          after: newStep,
          sources,
        });
      }
      if (oldStep.magnitude !== newStep.magnitude) {
        diagnostics.push({
          code: 'sequence-increment-magnitude-change',
          sequence: previous.id,
          ...(renamedTo ? { renamedTo } : {}),
          before: oldStep,
          after: newStep,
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
