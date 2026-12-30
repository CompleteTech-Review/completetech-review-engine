/** Offline comparison of caller-normalized foreign key validation inventories. */
export interface ForeignKeyValidationDefinition {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly sourceColumns: readonly string[];
  readonly target: { readonly schema: string; readonly table: string };
  readonly targetColumns: readonly string[];
  readonly validation: 'validated' | 'unvalidated' | 'unknown';
}

export interface MigrationForeignKeyValidationInventory {
  readonly complete: boolean;
  readonly constraints: readonly ForeignKeyValidationDefinition[];
}

export interface MigrationForeignKeyValidationInput {
  readonly before: MigrationForeignKeyValidationInventory;
  readonly after: MigrationForeignKeyValidationInventory;
  readonly sources: readonly { readonly path: string; readonly line: number }[];
}

export type MigrationForeignKeyValidationDiagnostic =
  | {
      readonly code: 'foreign-key-validation-lost';
      readonly foreignKey: ForeignKeyValidationDefinition;
      readonly sources: readonly { readonly path: string; readonly line: number }[];
    }
  | {
      readonly code: 'foreign-key-validation-unknown';
      readonly foreignKey: ForeignKeyValidationDefinition;
      readonly sources: readonly { readonly path: string; readonly line: number }[];
    };

const LIMIT = 10000;
const VERSION = '1.0.0';

function text(value: unknown, max = 256): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= max &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}

function sources(value: MigrationForeignKeyValidationInput['sources']) {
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

function normalize(value: unknown): ForeignKeyValidationDefinition {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid foreign key');
  const item = value as Record<string, unknown>;
  if (!text(item.schema) || !text(item.table) || !text(item.name))
    throw new Error('invalid foreign key');
  const target = table(item.target);
  if (
    !Array.isArray(item.sourceColumns) ||
    !Array.isArray(item.targetColumns) ||
    item.sourceColumns.length === 0 ||
    item.sourceColumns.length > LIMIT ||
    item.sourceColumns.length !== item.targetColumns.length ||
    !['validated', 'unvalidated', 'unknown'].includes(item.validation as string)
  )
    throw new Error('invalid foreign key');
  const sourceColumns = Array.from(item.sourceColumns, (column) => {
    if (!text(column)) throw new Error('invalid foreign key');
    return column;
  });
  const targetColumns = Array.from(item.targetColumns, (column) => {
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
    validation: item.validation as ForeignKeyValidationDefinition['validation'],
  };
}

function identity(item: ForeignKeyValidationDefinition) {
  return JSON.stringify([item.schema, item.table, item.name]);
}

function bindings(item: ForeignKeyValidationDefinition) {
  return JSON.stringify([
    item.sourceColumns,
    item.target.schema,
    item.target.table,
    item.targetColumns,
  ]);
}

function inventory(value: MigrationForeignKeyValidationInventory) {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.constraints) ||
    value.constraints.length > LIMIT
  )
    throw new Error('invalid inventory');
  const result = new Map<string, ForeignKeyValidationDefinition>();
  for (const raw of value.constraints) {
    const item = normalize(raw);
    const key = identity(item);
    if (result.has(key)) throw new Error('duplicate foreign key identity');
    result.set(key, item);
  }
  return result;
}

/** Reports validation loss only for matching identities and unchanged ordered bindings. */
export function compareMigrationForeignKeyValidation(input: MigrationForeignKeyValidationInput): {
  readonly conclusive: boolean;
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationForeignKeyValidationDiagnostic[];
} {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const refs = sources(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  const conclusive = input.before.complete && input.after.complete;
  const diagnostics: MigrationForeignKeyValidationDiagnostic[] = [];
  if (conclusive) {
    for (const [key, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const current = after.get(key);
      if (!current || bindings(previous) !== bindings(current)) continue;
      if (previous.validation === 'validated' && current.validation === 'unvalidated') {
        diagnostics.push({
          code: 'foreign-key-validation-lost',
          foreignKey: current,
          sources: refs,
        });
      } else if (previous.validation === 'unknown' || current.validation === 'unknown') {
        diagnostics.push({
          code: 'foreign-key-validation-unknown',
          foreignKey: current,
          sources: refs,
        });
      }
    }
  }
  return {
    conclusive,
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
