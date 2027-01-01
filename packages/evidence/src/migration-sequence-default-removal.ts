/** Offline comparison of caller-normalized sequence defaults and complete inventories. */
import type { ColumnIdentity, MigrationSource } from './migration-column-delta.js';

export interface SequenceIdentity {
  readonly schema: string;
  readonly sequence: string;
}

export type SequenceDefaultObservation = {
  readonly column: ColumnIdentity;
  readonly dependency:
    | { readonly state: 'sequence'; readonly sequence: SequenceIdentity }
    | { readonly state: 'none' | 'unknown' };
};

export interface DeclaredSequence extends SequenceIdentity {
  readonly sources: readonly MigrationSource[];
}

export interface MigrationSequenceDefaultRemovalInput {
  readonly before: { readonly complete: boolean; readonly sequences: readonly DeclaredSequence[] };
  readonly after: { readonly complete: boolean; readonly sequences: readonly DeclaredSequence[] };
  readonly beforeDefaults: readonly SequenceDefaultObservation[];
  readonly afterDefaults: readonly SequenceDefaultObservation[];
  readonly sequenceRenames: readonly {
    readonly from: SequenceIdentity;
    readonly to: SequenceIdentity;
  }[];
  readonly sources: readonly MigrationSource[];
}

export interface MigrationSequenceDefaultRemovalDiagnostic {
  readonly code: 'sequence-default-dangling';
  readonly column: ColumnIdentity;
  readonly formerSequence: DeclaredSequence;
  readonly sources: readonly MigrationSource[];
}

const LIMIT = 10000;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_SOURCES = 100;
const MAX_SOURCE_PATH_LENGTH = 512;
const VERSION = '1.0.0';

function validIdentifierPart(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= MAX_IDENTIFIER_LENGTH &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function sequenceIdentity(value: SequenceIdentity): SequenceIdentity {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !validIdentifierPart(value.schema) ||
    !validIdentifierPart(value.sequence)
  )
    throw new Error('invalid identity');
  return { schema: value.schema, sequence: value.sequence };
}

function columnIdentity(value: ColumnIdentity): ColumnIdentity {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !validIdentifierPart(value.schema) ||
    !validIdentifierPart(value.table) ||
    !validIdentifierPart(value.column)
  )
    throw new Error('invalid identity');
  return { schema: value.schema, table: value.table, column: value.column };
}

function sequenceKey(value: SequenceIdentity): string {
  return JSON.stringify([value.schema, value.sequence]);
}

function columnKey(value: ColumnIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}

function sourceList(value: readonly MigrationSource[]): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SOURCES)
    throw new Error('invalid sources');
  const result = Array.from(value, (source) => {
    if (
      !source ||
      typeof source !== 'object' ||
      Array.isArray(source) ||
      typeof source.path !== 'string' ||
      source.path.length > MAX_SOURCE_PATH_LENGTH ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((part: string) => !part || part === '.' || part === '..') ||
      !Number.isSafeInteger(source.line) ||
      source.line < 1
    )
      throw new Error('invalid source');
    return { path: source.path, line: source.line };
  }).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let i = 1; i < result.length; i++) {
    if (result[i]!.path === result[i - 1]!.path && result[i]!.line === result[i - 1]!.line)
      throw new Error('invalid source');
  }
  return result;
}

function inventory(
  value: MigrationSequenceDefaultRemovalInput['before'],
): Map<string, DeclaredSequence> {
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
  const result = new Map<string, DeclaredSequence>();
  for (const entry of value.sequences) {
    const id = sequenceIdentity(entry);
    const key = sequenceKey(id);
    const sources = sourceList(entry.sources);
    if (result.has(key)) throw new Error('invalid inventory');
    result.set(key, { ...id, sources });
  }
  return result;
}

function observations(
  values: readonly SequenceDefaultObservation[],
): Map<string, SequenceDefaultObservation> {
  if (!Array.isArray(values) || values.length > LIMIT) throw new Error('invalid observations');
  const result = new Map<string, SequenceDefaultObservation>();
  for (const value of values) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('invalid observation');
    const column = columnIdentity(value.column);
    if (
      !value.dependency ||
      typeof value.dependency !== 'object' ||
      Array.isArray(value.dependency)
    )
      throw new Error('invalid observation');
    let dependency: SequenceDefaultObservation['dependency'];
    if (value.dependency.state === 'sequence') {
      dependency = { state: 'sequence', sequence: sequenceIdentity(value.dependency.sequence) };
    } else if (value.dependency.state === 'none' || value.dependency.state === 'unknown') {
      if ('sequence' in value.dependency && value.dependency.sequence !== undefined)
        throw new Error('invalid observation');
      dependency = { state: value.dependency.state };
    } else {
      throw new Error('invalid observation');
    }
    const key = columnKey(column);
    if (result.has(key)) throw new Error('conflicting observation');
    result.set(key, { column, dependency });
  }
  return result;
}

/** Reports newly dangling normalized dependencies; performs no SQL parsing, evaluation or I/O. */
export function analyzeMigrationSequenceDefaultRemoval(
  input: MigrationSequenceDefaultRemovalInput,
): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationSequenceDefaultRemovalDiagnostic[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.sequenceRenames) ||
    input.sequenceRenames.length > LIMIT
  )
    throw new Error('invalid input');
  const sources = sourceList(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  const beforeDefaults = observations(input.beforeDefaults);
  const afterDefaults = observations(input.afterDefaults);
  const renames = new Map<string, SequenceIdentity>();
  const targets = new Set<string>();
  for (const rename of input.sequenceRenames) {
    if (!rename || typeof rename !== 'object' || Array.isArray(rename))
      throw new Error('invalid rename');
    const from = sequenceIdentity(rename.from);
    const to = sequenceIdentity(rename.to);
    const fromKey = sequenceKey(from);
    const toKey = sequenceKey(to);
    if (
      fromKey === toKey ||
      !before.has(fromKey) ||
      !after.has(toKey) ||
      renames.has(fromKey) ||
      targets.has(toKey)
    )
      throw new Error('conflicting rename');
    renames.set(fromKey, to);
    targets.add(toKey);
  }
  for (const id of before.keys()) {
    if (!renames.has(id) && after.has(id) && targets.has(id)) throw new Error('conflicting rename');
  }

  const diagnostics: MigrationSequenceDefaultRemovalDiagnostic[] = [];
  for (const [key, previous] of [...beforeDefaults].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    if (previous.dependency.state !== 'sequence') continue;
    const baseKey = sequenceKey(previous.dependency.sequence);
    const formerSequence = before.get(baseKey);
    if (!formerSequence) continue;
    const head = afterDefaults.get(key);
    if (!head || head.dependency.state !== 'sequence') continue;
    const headKey = sequenceKey(head.dependency.sequence);
    if (after.has(headKey)) continue;
    const renamed = renames.get(baseKey);
    if (renamed && headKey === baseKey) continue;
    diagnostics.push({
      code: 'sequence-default-dangling',
      column: { ...previous.column },
      formerSequence: {
        schema: formerSequence.schema,
        sequence: formerSequence.sequence,
        sources: formerSequence.sources.map((source) => ({ ...source })),
      },
      sources: sources.map((source) => ({ ...source })),
    });
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
