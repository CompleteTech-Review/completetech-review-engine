/** Offline comparison of caller-normalized foreign key MATCH mode inventories. */
export type ForeignKeyMatchMode = 'FULL' | 'SIMPLE' | 'unknown';

export interface ForeignKeyMatchDefinition {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly sourceColumns: readonly string[];
  readonly target: { readonly schema: string; readonly table: string };
  readonly targetColumns: readonly string[];
  readonly match: ForeignKeyMatchMode;
}

export interface ForeignKeyMatchInventory {
  readonly complete: boolean;
  readonly constraints: readonly ForeignKeyMatchDefinition[];
}

export interface ForeignKeyMatchChangeInput {
  readonly before: ForeignKeyMatchInventory;
  readonly after: ForeignKeyMatchInventory;
  readonly sources: readonly { readonly path: string; readonly line: number }[];
}

export type ForeignKeyMatchChangeDiagnostic =
  | {
      readonly code: 'foreign-key-match-full-to-simple' | 'foreign-key-match-simple-to-full';
      readonly foreignKey: ForeignKeyMatchDefinition;
      readonly before: 'FULL' | 'SIMPLE';
      readonly after: 'FULL' | 'SIMPLE';
      readonly sources: readonly { readonly path: string; readonly line: number }[];
    }
  | {
      readonly code: 'foreign-key-match-unknown';
      readonly foreignKey: ForeignKeyMatchDefinition;
      readonly before: ForeignKeyMatchMode;
      readonly after: ForeignKeyMatchMode;
      readonly sources: readonly { readonly path: string; readonly line: number }[];
    };

const LIMIT = 10000;
const MAX_COLUMNS = 64;
const VERSION = '1.0.0';

function text(value: unknown, max = 256): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= max &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}

function normalizeSourceList(value: ForeignKeyMatchChangeInput['sources']) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error('invalid sources');
  const result = Array.from(value, (source) => {
    if (
      !source ||
      !text(source.path, 512) ||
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

function table(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid foreign key');
  const candidate = value as Record<string, unknown>;
  if (!text(candidate.schema) || !text(candidate.table)) throw new Error('invalid foreign key');
  return { schema: candidate.schema, table: candidate.table };
}

function normalize(value: unknown): ForeignKeyMatchDefinition {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid foreign key');
  const item = value as Record<string, unknown>;
  if (!text(item.schema) || !text(item.table) || !text(item.name))
    throw new Error('invalid foreign key');
  const target = table(item.target);
  if (
    !Array.isArray(item.sourceColumns) ||
    !Array.isArray(item.targetColumns) ||
    item.sourceColumns.length < 1 ||
    item.sourceColumns.length > MAX_COLUMNS ||
    item.sourceColumns.length !== item.targetColumns.length ||
    !['FULL', 'SIMPLE', 'unknown'].includes(item.match as string)
  )
    throw new Error('invalid foreign key');
  const sourceColumns = item.sourceColumns.map((column: unknown) => {
    if (!text(column)) throw new Error('invalid foreign key');
    return column;
  });
  const targetColumns = item.targetColumns.map((column: unknown) => {
    if (!text(column)) throw new Error('invalid foreign key');
    return column;
  });
  if (
    new Set(sourceColumns).size !== sourceColumns.length ||
    new Set(targetColumns).size !== targetColumns.length
  )
    throw new Error('duplicate foreign key column');
  return {
    schema: item.schema,
    table: item.table,
    name: item.name,
    sourceColumns,
    target,
    targetColumns,
    match: item.match as ForeignKeyMatchMode,
  };
}

function identity(item: ForeignKeyMatchDefinition) {
  return JSON.stringify([item.schema, item.table, item.name]);
}

function bindings(item: ForeignKeyMatchDefinition) {
  return JSON.stringify([
    item.sourceColumns,
    item.target.schema,
    item.target.table,
    item.targetColumns,
  ]);
}

function inventory(value: ForeignKeyMatchInventory) {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.constraints) ||
    value.constraints.length > LIMIT
  )
    throw new Error('invalid inventory');
  const result = new Map<string, ForeignKeyMatchDefinition>();
  for (const raw of value.constraints) {
    const item = normalize(raw);
    const key = identity(item);
    if (result.has(key)) throw new Error('duplicate foreign key identity');
    result.set(key, item);
  }
  return result;
}

/** Compares explicit MATCH modes on retained composite keys with unchanged ordered bindings. */
export function compareForeignKeyMatchChanges(input: ForeignKeyMatchChangeInput): {
  readonly conclusive: boolean;
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly ForeignKeyMatchChangeDiagnostic[];
} {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const refs = normalizeSourceList(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  const conclusive = input.before.complete && input.after.complete;
  const diagnostics: ForeignKeyMatchChangeDiagnostic[] = [];
  if (conclusive) {
    for (const [key, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const current = after.get(key);
      if (!current || bindings(previous) !== bindings(current) || previous.sourceColumns.length < 2)
        continue;
      if (previous.match === current.match) continue;
      if (previous.match === 'unknown' || current.match === 'unknown') {
        diagnostics.push({
          code: 'foreign-key-match-unknown',
          foreignKey: current,
          before: previous.match,
          after: current.match,
          sources: refs,
        });
      } else {
        diagnostics.push({
          code:
            previous.match === 'FULL'
              ? 'foreign-key-match-full-to-simple'
              : 'foreign-key-match-simple-to-full',
          foreignKey: current,
          before: previous.match,
          after: current.match,
          sources: refs,
        });
      }
      if (diagnostics.length > LIMIT) throw new Error('output limit exceeded');
    }
  }
  return {
    conclusive,
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
