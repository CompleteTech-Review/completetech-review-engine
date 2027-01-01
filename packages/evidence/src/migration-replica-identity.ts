/** Offline comparison of caller-normalized PostgreSQL replica identity observations. */
export type ReplicaIdentityMode = 'default' | 'index' | 'full' | 'nothing';

export interface MigrationReplicaIdentityObservation {
  readonly schema: string;
  readonly table: string;
  readonly mode: ReplicaIdentityMode;
  /** Resolved primary-key columns for DEFAULT or resolved index columns for INDEX. */
  readonly identityColumns?: readonly string[];
}

export interface MigrationSource {
  readonly path: string;
  readonly line: number;
}

export interface MigrationReplicaIdentityInput {
  readonly before: {
    readonly complete: boolean;
    readonly tables: readonly MigrationReplicaIdentityObservation[];
  };
  readonly after: {
    readonly complete: boolean;
    readonly tables: readonly MigrationReplicaIdentityObservation[];
  };
  readonly sources: readonly MigrationSource[];
}

export type MigrationReplicaIdentityDiagnostic =
  | {
      readonly code: 'moved-to-nothing' | 'lost-usable-key';
      readonly table: { readonly schema: string; readonly table: string };
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'changed-identity-columns';
      readonly table: { readonly schema: string; readonly table: string };
      readonly before: readonly string[];
      readonly after: readonly string[];
      readonly sources: readonly MigrationSource[];
    }
  | {
      readonly code: 'changed-identity-mode';
      readonly table: { readonly schema: string; readonly table: string };
      readonly before: 'default' | 'full' | 'nothing';
      readonly after: 'default' | 'full' | 'nothing';
      readonly sources: readonly MigrationSource[];
    };

const LIMIT = 10000;
const MAX_DIAGNOSTICS = 10000;
const MAX_COLUMNS = 64;
const VERSION = '1.0.0';
const MODES = new Set<ReplicaIdentityMode>(['default', 'index', 'full', 'nothing']);

function validatePart(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 256 ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  )
    throw new Error('invalid identity');
  return value;
}

function key(schema: string, table: string): string {
  return JSON.stringify([schema, table]);
}

function normalizeObservation(
  value: MigrationReplicaIdentityObservation,
): MigrationReplicaIdentityObservation {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  const schema = validatePart(value.schema);
  const table = validatePart(value.table);
  if (typeof value.mode !== 'string' || !MODES.has(value.mode as ReplicaIdentityMode))
    throw new Error('invalid identity');
  const mode = value.mode as ReplicaIdentityMode;
  const columns = value.identityColumns;
  if (mode === 'index' && !Array.isArray(columns)) throw new Error('invalid identity');
  if (columns !== undefined) {
    if (!Array.isArray(columns) || columns.length === 0 || columns.length > MAX_COLUMNS)
      throw new Error('invalid identity');
    const seen = new Set<string>();
    for (const raw of columns) {
      const column = validatePart(raw);
      if (seen.has(column)) throw new Error('invalid identity');
      seen.add(column);
    }
  }
  if ((mode === 'full' || mode === 'nothing') && columns !== undefined)
    throw new Error('invalid identity');
  return {
    schema,
    table,
    mode,
    ...(columns === undefined ? {} : { identityColumns: [...columns] }),
  };
}

function inventory(
  value: MigrationReplicaIdentityInput['before'],
): Map<string, MigrationReplicaIdentityObservation> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.tables) ||
    value.tables.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const result = new Map<string, MigrationReplicaIdentityObservation>();
  for (const raw of value.tables) {
    const observation = normalizeObservation(raw);
    const id = key(observation.schema, observation.table);
    if (result.has(id)) throw new Error('conflicting identity');
    result.set(id, observation);
  }
  return result;
}

/** Source references and catalog completeness must be established by the caller. */
export function compareMigrationReplicaIdentity(input: MigrationReplicaIdentityInput): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationReplicaIdentityDiagnostic[];
} {
  if (
    !input ||
    !Array.isArray(input.sources) ||
    input.sources.length === 0 ||
    input.sources.length > 100
  )
    throw new Error('invalid input');
  const sources = Array.from(input.sources, (source: MigrationSource) => {
    if (
      !source ||
      typeof source.path !== 'string' ||
      source.path.length > 512 ||
      !/^[A-Za-z0-9_./-]+$/.test(source.path) ||
      source.path.split('/').some((part) => !part || part === '.' || part === '..') ||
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

  const before = inventory(input.before);
  const after = inventory(input.after);
  const diagnostics: MigrationReplicaIdentityDiagnostic[] = [];
  const ids = [...before.keys()].filter((id) => after.has(id)).sort();
  for (const id of ids) {
    const previous = before.get(id)!;
    const next = after.get(id)!;
    const table = { schema: previous.schema, table: previous.table };
    if (next.mode === 'nothing' && previous.mode !== 'nothing') {
      diagnostics.push({ code: 'moved-to-nothing', table, sources });
    } else if (previous.identityColumns && !next.identityColumns) {
      diagnostics.push({ code: 'lost-usable-key', table, sources });
    } else if (
      previous.identityColumns &&
      next.identityColumns &&
      JSON.stringify(previous.identityColumns) !== JSON.stringify(next.identityColumns)
    ) {
      diagnostics.push({
        code: 'changed-identity-columns',
        table,
        before: previous.identityColumns,
        after: next.identityColumns,
        sources,
      });
    } else if (!previous.identityColumns && !next.identityColumns && previous.mode !== next.mode) {
      diagnostics.push({
        code: 'changed-identity-mode',
        table,
        before: previous.mode as 'default' | 'full' | 'nothing',
        after: next.mode as 'default' | 'full' | 'nothing',
        sources,
      });
    }
    if (diagnostics.length > MAX_DIAGNOSTICS) throw new Error('output limit exceeded');
  }
  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
