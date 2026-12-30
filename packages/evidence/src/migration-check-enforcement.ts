/** Offline comparison of complete caller-normalized CHECK enforcement inventories. */
export interface CheckEnforcementDefinition {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  /** Stable, opaque caller-computed identity for the normalized expression. */
  readonly expressionIdentity: string;
  /** Enforcement of new writes, independent of validation of existing rows. */
  readonly enforcement?: 'enabled' | 'disabled';
  /** Whether existing rows have been validated; this does not affect the comparison. */
  readonly validated?: boolean;
}

export interface CheckEnforcementInventory {
  readonly complete: boolean;
  readonly constraints: readonly CheckEnforcementDefinition[];
}

export interface MigrationCheckEnforcementSource {
  readonly path: string;
  readonly line: number;
}

export interface MigrationCheckEnforcementInput {
  readonly before: CheckEnforcementInventory;
  readonly after: CheckEnforcementInventory;
  readonly sources: readonly MigrationCheckEnforcementSource[];
}

export interface CheckEnforcementObservation {
  readonly version: '1.0.0';
  readonly kind: 'check-enforcement-disabled';
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly expressionIdentity: string;
  readonly before: 'enabled';
  readonly after: 'disabled';
  readonly sources: readonly MigrationCheckEnforcementSource[];
}

const LIMIT = 10000;
const VERSION = '1.0.0';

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

function identityKey(value: Pick<CheckEnforcementDefinition, 'schema' | 'table' | 'name'>): string {
  return JSON.stringify([value.schema, value.table, value.name]);
}

function normalizeSources(value: readonly MigrationCheckEnforcementSource[]) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100)
    throw new Error('invalid sources');
  const sources = Array.from(value, (source: MigrationCheckEnforcementSource) => {
    if (
      !source ||
      !text(source.path, 512) ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((part) => !part || part === '.' || part === '..') ||
      !Number.isSafeInteger(source.line) ||
      source.line < 1
    )
      throw new Error('invalid source');
    return { path: source.path, line: source.line };
  }).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (let index = 1; index < sources.length; index++) {
    if (
      sources[index]!.path === sources[index - 1]!.path &&
      sources[index]!.line === sources[index - 1]!.line
    )
      throw new Error('invalid source');
  }
  return sources;
}

function inventory(value: CheckEnforcementInventory): Map<string, CheckEnforcementDefinition> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.constraints) ||
    value.constraints.length > LIMIT
  )
    throw new Error('invalid inventory');
  const result = new Map<string, CheckEnforcementDefinition>();
  for (const entry of value.constraints) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      !text(entry.schema) ||
      !text(entry.table) ||
      !text(entry.name) ||
      !text(entry.expressionIdentity, 1024) ||
      (entry.enforcement !== undefined &&
        entry.enforcement !== 'enabled' &&
        entry.enforcement !== 'disabled') ||
      (entry.validated !== undefined && typeof entry.validated !== 'boolean')
    )
      throw new Error('invalid constraint');
    const key = identityKey(entry);
    if (result.has(key)) throw new Error('duplicate constraint identity');
    result.set(key, entry);
  }
  return result;
}

/** Reports only retained constraints explicitly changed from enforcing new writes to not enforcing them. */
export function compareMigrationCheckEnforcement(input: MigrationCheckEnforcementInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly observations: readonly CheckEnforcementObservation[];
} {
  if (!input || !Array.isArray(input.sources)) throw new Error('invalid input');
  const sources = normalizeSources(input.sources);
  const before = inventory(input.before);
  const after = inventory(input.after);
  const observations: CheckEnforcementObservation[] = [];
  if (input.before.complete && input.after.complete) {
    for (const [key, prior] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const next = after.get(key);
      if (
        next &&
        prior.expressionIdentity === next.expressionIdentity &&
        prior.enforcement === 'enabled' &&
        next.enforcement === 'disabled'
      ) {
        observations.push({
          version: VERSION,
          kind: 'check-enforcement-disabled',
          schema: prior.schema,
          table: prior.table,
          name: prior.name,
          expressionIdentity: prior.expressionIdentity,
          before: 'enabled',
          after: 'disabled',
          sources,
        });
      }
    }
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    observations,
  };
}
