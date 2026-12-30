/** Offline comparison of caller-decoded PostgreSQL sequence settings. */
import type { MigrationSource } from './migration-column-delta.js';

export interface SequenceIdentity {
  readonly schema: string;
  readonly name: string;
}

export interface PostgreSqlSequenceSettings {
  readonly increment: string;
  readonly minimum: string;
  readonly maximum: string;
  readonly start: string;
  readonly cache: string;
  readonly cycle: boolean;
}

export interface MigrationSequenceBoundsInput {
  readonly before: { readonly complete: boolean; readonly sequences: readonly SequenceIdentity[] };
  readonly after: { readonly complete: boolean; readonly sequences: readonly SequenceIdentity[] };
  readonly beforeSettings: readonly {
    readonly sequence: SequenceIdentity;
    readonly settings: PostgreSqlSequenceSettings;
  }[];
  readonly afterSettings: readonly {
    readonly sequence: SequenceIdentity;
    readonly settings: PostgreSqlSequenceSettings;
  }[];
  readonly renames: readonly { readonly from: SequenceIdentity; readonly to: SequenceIdentity }[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationSequenceBoundsDiagnostic {
  readonly code:
    | 'sequence-upper-bound-reduced'
    | 'sequence-lower-bound-raised'
    | 'sequence-cycle-changed'
    | 'sequence-settings-inconclusive';
  readonly sequence: SequenceIdentity;
  readonly renamedTo?: SequenceIdentity;
  readonly beforeValue?: string;
  readonly afterValue?: string;
  readonly sources: readonly MigrationSource[];
}

const LIMIT = 10000;
const VERSION = '1.0.0';
const INTEGER = /^(?:0|-?[1-9][0-9]*)$/;
const MIN_INT64 = -9223372036854775808n;
const MAX_INT64 = 9223372036854775807n;

function identity(value: SequenceIdentity): SequenceIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  const { schema, name } = value;
  for (const part of [schema, name]) {
    if (
      typeof part !== 'string' ||
      !part.trim() ||
      part.length > 256 ||
      [...part].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
    )
      throw new Error('invalid identity');
  }
  return { schema, name };
}

function key(value: SequenceIdentity): string {
  return JSON.stringify([value.schema, value.name]);
}

function inventory(value: MigrationSequenceBoundsInput['before']): Map<string, SequenceIdentity> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sequences) ||
    value.sequences.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const result = new Map<string, SequenceIdentity>();
  for (const entry of value.sequences) {
    const id = identity(entry);
    if (result.has(key(id))) throw new Error('invalid inventory');
    result.set(key(id), id);
  }
  return result;
}

function locations(values: readonly MigrationSource[]): MigrationSource[] {
  if (!Array.isArray(values) || values.length === 0 || values.length > 100)
    throw new Error('invalid sources');
  const result = values
    .map((source) => {
      if (
        !source ||
        typeof source.path !== 'string' ||
        source.path.length > 512 ||
        !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
        source.path.split('/').some((part: string) => !part || part === '.' || part === '..') ||
        !Number.isSafeInteger(source.line) ||
        source.line < 1
      )
        throw new Error('invalid source');
      return { path: source.path, line: source.line };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < result.length; i++) {
    if (result[i]!.path === result[i - 1]!.path && result[i]!.line === result[i - 1]!.line)
      throw new Error('invalid source');
  }
  return result;
}

function settingsMap(
  values: MigrationSequenceBoundsInput['beforeSettings'],
): Map<string, PostgreSqlSequenceSettings> {
  if (!Array.isArray(values) || values.length > LIMIT) throw new Error('invalid settings');
  const result = new Map<string, PostgreSqlSequenceSettings>();
  for (const value of values) {
    if (!value || typeof value !== 'object') throw new Error('invalid settings');
    const id = identity(value.sequence);
    if (result.has(key(id))) throw new Error('duplicate settings');
    result.set(key(id), value.settings);
  }
  return result;
}

function integer(value: unknown): bigint | undefined {
  if (typeof value !== 'string' || value.length > 20 || !INTEGER.test(value)) return undefined;
  try {
    const parsed = BigInt(value);
    return parsed >= MIN_INT64 && parsed <= MAX_INT64 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function validSettings(
  value: PostgreSqlSequenceSettings | undefined,
): value is PostgreSqlSequenceSettings {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof value.cycle === 'boolean' &&
    integer(value.increment) !== undefined &&
    integer(value.minimum) !== undefined &&
    integer(value.maximum) !== undefined &&
    integer(value.start) !== undefined &&
    integer(value.cache) !== undefined &&
    integer(value.increment)! !== 0n &&
    integer(value.cache)! > 0n &&
    integer(value.minimum)! <= integer(value.maximum)!
  );
}

/** Compares complete caller-supplied metadata only; performs no SQL or I/O. */
export function analyzeMigrationSequenceBounds(input: MigrationSequenceBoundsInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationSequenceBoundsDiagnostic[];
} {
  if (!input || !Array.isArray(input.renames) || input.renames.length > LIMIT)
    throw new Error('invalid input');
  const sources = locations(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  const beforeSettings = settingsMap(input.beforeSettings);
  const afterSettings = settingsMap(input.afterSettings);
  const renames = new Map<string, SequenceIdentity>();
  const targets = new Set<string>();
  for (const rename of input.renames) {
    if (!rename) throw new Error('invalid rename');
    const from = identity(rename.from),
      to = identity(rename.to),
      a = key(from),
      b = key(to);
    if (
      from.schema !== to.schema ||
      a === b ||
      !before.has(a) ||
      !after.has(b) ||
      renames.has(a) ||
      targets.has(b)
    )
      throw new Error('conflicting rename');
    renames.set(a, to);
    targets.add(b);
  }
  for (const [k] of before)
    if (!renames.has(k) && after.has(k) && targets.has(k)) throw new Error('conflicting rename');

  const diagnostics: MigrationSequenceBoundsDiagnostic[] = [];
  for (const [k, sequence] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const renamedTo = renames.get(k);
    const nextKey = renamedTo ? key(renamedTo) : k;
    if (!after.has(nextKey)) continue;
    const previous = beforeSettings.get(k),
      next = afterSettings.get(nextKey);
    const inconclusive = () =>
      diagnostics.push({
        code: 'sequence-settings-inconclusive',
        sequence,
        ...(renamedTo ? { renamedTo } : {}),
        sources,
      });
    if (!validSettings(previous) || !validSettings(next)) {
      inconclusive();
      continue;
    }
    const increment = BigInt(previous.increment);
    const oppositeBound = increment > 0n ? 'minimum' : 'maximum';
    if (
      previous.increment !== next.increment ||
      previous.start !== next.start ||
      previous.cache !== next.cache ||
      previous[oppositeBound] !== next[oppositeBound]
    )
      inconclusive();
    if (previous.cycle !== next.cycle)
      diagnostics.push({
        code: 'sequence-cycle-changed',
        sequence,
        ...(renamedTo ? { renamedTo } : {}),
        beforeValue: String(previous.cycle),
        afterValue: String(next.cycle),
        sources,
      });
    if (increment > 0n && BigInt(next.maximum) < BigInt(previous.maximum))
      diagnostics.push({
        code: 'sequence-upper-bound-reduced',
        sequence,
        ...(renamedTo ? { renamedTo } : {}),
        beforeValue: previous.maximum,
        afterValue: next.maximum,
        sources,
      });
    if (increment < 0n && BigInt(next.minimum) > BigInt(previous.minimum))
      diagnostics.push({
        code: 'sequence-lower-bound-raised',
        sequence,
        ...(renamedTo ? { renamedTo } : {}),
        beforeValue: previous.minimum,
        afterValue: next.minimum,
        sources,
      });
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
