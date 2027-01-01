/** Offline comparison of caller-normalized explicit sequence cache sizes. */
import type { MigrationSource } from './migration-column-delta.js';

export interface SequenceIdentity {
  readonly schema: string;
  readonly name: string;
}

/** An omitted cache size is unknown; no server default is inferred. */
export interface SequenceCacheDefinition extends SequenceIdentity {
  readonly cacheSize?: string;
}

export interface MigrationSequenceCacheDriftInput {
  readonly before: {
    readonly complete: boolean;
    readonly sequences: readonly SequenceCacheDefinition[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly sequences: readonly SequenceCacheDefinition[];
  };
  readonly renames: readonly { readonly from: SequenceIdentity; readonly to: SequenceIdentity }[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationSequenceCacheDriftDiagnostic {
  readonly code: 'sequence-cache-size-increase' | 'sequence-cache-size-decrease';
  readonly sequence: SequenceIdentity;
  readonly renamedTo?: SequenceIdentity;
  readonly beforeCacheSize: string;
  readonly afterCacheSize: string;
  readonly cacheSizeChange: string;
  readonly beforeValuesPotentiallyHeldPerAllocatingSession: string;
  readonly afterValuesPotentiallyHeldPerAllocatingSession: string;
  readonly valuesPotentiallyHeldPerAllocatingSessionChange: string;
  readonly sources: readonly MigrationSource[];
}

export interface MigrationSequenceCacheDriftInconclusive {
  readonly code: 'inconclusive';
  readonly reason: 'incomplete-inventory' | 'unknown-cache-size';
  readonly sequence?: SequenceIdentity;
}

const LIMIT = 10000;
const VERSION = '1.0.0';
const POSITIVE_INTEGER = /^[1-9][0-9]*$/;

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
  if (!validText(value.schema) || !validText(value.name)) throw new Error('invalid identity');
  return { schema: value.schema, name: value.name };
}

function key(value: SequenceIdentity): string {
  return JSON.stringify([value.schema, value.name]);
}

interface NormalizedSequence {
  readonly id: SequenceIdentity;
  readonly cacheSize?: bigint;
}

function inventory(
  value: MigrationSequenceCacheDriftInput['before'],
): Map<string, NormalizedSequence> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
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
    let cacheSize: bigint | undefined;
    if (entry.cacheSize !== undefined) {
      if (
        typeof entry.cacheSize !== 'string' ||
        entry.cacheSize.length > 256 ||
        !POSITIVE_INTEGER.test(entry.cacheSize)
      ) {
        throw new Error('invalid sequence cache size');
      }
      cacheSize = BigInt(entry.cacheSize);
    }
    const idKey = key(id);
    if (result.has(idKey)) throw new Error('invalid inventory');
    result.set(idKey, { id, ...(cacheSize === undefined ? {} : { cacheSize }) });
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
    ) {
      throw new Error('invalid source');
    }
    return { path: source.path, line: source.line };
  }).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.path === sources[i - 1]!.path && sources[i]!.line === sources[i - 1]!.line)
      throw new Error('invalid source');
  }
  return sources;
}

/** Reports explicit cache-size drift with static migration attribution and exact decimal arithmetic. */
export function compareMigrationSequenceCacheDrift(input: MigrationSequenceCacheDriftInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationSequenceCacheDriftDiagnostic[];
  readonly inconclusive: readonly MigrationSequenceCacheDriftInconclusive[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.renames) ||
    input.renames.length > LIMIT
  ) {
    throw new Error('invalid input');
  }
  const sources = sourceList(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  const renames = new Map<string, SequenceIdentity>();
  const targets = new Set<string>();
  for (let i = 0; i < input.renames.length; i++) {
    if (!Object.hasOwn(input.renames, i)) throw new Error('invalid rename');
    const rename = input.renames[i];
    if (!rename || typeof rename !== 'object' || Array.isArray(rename))
      throw new Error('invalid rename');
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

  const diagnostics: MigrationSequenceCacheDriftDiagnostic[] = [];
  const inconclusive: MigrationSequenceCacheDriftInconclusive[] = [];
  if (!input.before.complete || !input.after.complete) {
    inconclusive.push({ code: 'inconclusive', reason: 'incomplete-inventory' });
  } else {
    for (const [id, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const renamedTo = renames.get(id);
      const next = after.get(renamedTo ? key(renamedTo) : id);
      if (!next) continue;
      if (previous.cacheSize === undefined || next.cacheSize === undefined) {
        inconclusive.push({
          code: 'inconclusive',
          reason: 'unknown-cache-size',
          sequence: previous.id,
        });
        continue;
      }
      const change = next.cacheSize - previous.cacheSize;
      if (change === 0n) continue;
      const beforeCacheSize = previous.cacheSize.toString();
      const afterCacheSize = next.cacheSize.toString();
      const changeText = change.toString();
      diagnostics.push({
        code: change > 0n ? 'sequence-cache-size-increase' : 'sequence-cache-size-decrease',
        sequence: previous.id,
        ...(renamedTo ? { renamedTo } : {}),
        beforeCacheSize,
        afterCacheSize,
        cacheSizeChange: changeText,
        beforeValuesPotentiallyHeldPerAllocatingSession: beforeCacheSize,
        afterValuesPotentiallyHeldPerAllocatingSession: afterCacheSize,
        valuesPotentiallyHeldPerAllocatingSessionChange: changeText,
        sources,
      });
    }
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
    inconclusive,
  };
}
