/** Offline comparison of caller-normalized CHECK validation inventories. */
export interface CheckValidationDefinition {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  /** Stable opaque caller-computed identity for the normalized predicate. */
  readonly definitionIdentity: string;
  /** Enforcement of new writes is carried as context and does not affect validation comparison. */
  readonly enforcement?: 'enabled' | 'disabled';
  /** Whether existing rows have been validated; enforcement of new writes is separate. */
  readonly validation: 'validated' | 'unvalidated' | 'unknown';
}

export interface MigrationCheckValidationInventory {
  readonly complete: boolean;
  readonly constraints: readonly CheckValidationDefinition[];
}

export interface MigrationCheckValidationInput {
  readonly before: MigrationCheckValidationInventory;
  readonly after: MigrationCheckValidationInventory;
  readonly sources: readonly { readonly path: string; readonly line: number }[];
}

export type MigrationCheckValidationDiagnostic =
  | {
      readonly code: 'check-validation-lost';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly definitionIdentity: string;
      readonly sources: readonly { readonly path: string; readonly line: number }[];
    }
  | {
      readonly code: 'check-definition-replaced';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly beforeDefinitionIdentity: string;
      readonly afterDefinitionIdentity: string;
      readonly sources: readonly { readonly path: string; readonly line: number }[];
    }
  | {
      readonly code: 'check-validation-unknown';
      readonly schema: string;
      readonly table: string;
      readonly name: string;
      readonly definitionIdentity: string;
      readonly validation: 'before' | 'after' | 'both';
      readonly sources: readonly { readonly path: string; readonly line: number }[];
    }
  | {
      readonly code: 'check-validation-inventory-incomplete';
      readonly side: 'before' | 'after' | 'both';
      readonly sources: readonly { readonly path: string; readonly line: number }[];
    };

const LIMIT = 10000;
const VERSION = '1.0.0';
type Source = { readonly path: string; readonly line: number };

function text(value: unknown, max = 256): value is string {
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

function normalizeSources(value: readonly Source[]): readonly Source[] {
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
  for (let index = 1; index < result.length; index++) {
    if (
      result[index]!.path === result[index - 1]!.path &&
      result[index]!.line === result[index - 1]!.line
    )
      throw new Error('invalid source');
  }
  return result;
}

function key(value: Pick<CheckValidationDefinition, 'schema' | 'table' | 'name'>): string {
  return JSON.stringify([value.schema, value.table, value.name]);
}

function inventory(
  value: MigrationCheckValidationInventory,
): Map<string, CheckValidationDefinition> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.constraints) ||
    value.constraints.length > LIMIT
  )
    throw new Error('invalid inventory');
  const result = new Map<string, CheckValidationDefinition>();
  for (const entry of value.constraints) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      !text(entry.schema) ||
      !text(entry.table) ||
      !text(entry.name) ||
      !text(entry.definitionIdentity, 1024) ||
      (entry.enforcement !== undefined &&
        entry.enforcement !== 'enabled' &&
        entry.enforcement !== 'disabled') ||
      !['validated', 'unvalidated', 'unknown'].includes(entry.validation)
    )
      throw new Error('invalid constraint');
    const identity = key(entry);
    if (result.has(identity)) throw new Error('duplicate constraint identity');
    result.set(identity, entry);
  }
  return result;
}

/** Compares validation only for retained CHECK constraints with the same caller definition identity. */
export function compareMigrationCheckValidation(input: MigrationCheckValidationInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationCheckValidationDiagnostic[];
} {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const sources = normalizeSources(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  const diagnostics: MigrationCheckValidationDiagnostic[] = [];
  if (!input.before.complete || !input.after.complete) {
    diagnostics.push({
      code: 'check-validation-inventory-incomplete',
      side:
        !input.before.complete && !input.after.complete
          ? 'both'
          : !input.before.complete
            ? 'before'
            : 'after',
      sources,
    });
  } else {
    for (const [identity, previous] of [...before].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      const current = after.get(identity);
      if (!current) continue;
      if (previous.definitionIdentity !== current.definitionIdentity) {
        diagnostics.push({
          code: 'check-definition-replaced',
          schema: previous.schema,
          table: previous.table,
          name: previous.name,
          beforeDefinitionIdentity: previous.definitionIdentity,
          afterDefinitionIdentity: current.definitionIdentity,
          sources,
        });
        continue;
      }
      if (previous.validation === 'unknown' || current.validation === 'unknown') {
        diagnostics.push({
          code: 'check-validation-unknown',
          schema: previous.schema,
          table: previous.table,
          name: previous.name,
          definitionIdentity: previous.definitionIdentity,
          validation:
            previous.validation === 'unknown' && current.validation === 'unknown'
              ? 'both'
              : previous.validation === 'unknown'
                ? 'before'
                : 'after',
          sources,
        });
      } else if (previous.validation === 'validated' && current.validation === 'unvalidated') {
        diagnostics.push({
          code: 'check-validation-lost',
          schema: previous.schema,
          table: previous.table,
          name: previous.name,
          definitionIdentity: previous.definitionIdentity,
          sources,
        });
      }
    }
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
