/** Offline comparison of caller-normalized generation expression identities on retained generated columns. */
import type {
  ColumnDefinition,
  ColumnIdentity,
  MigrationSource,
} from './migration-column-delta.js';
import type { GeneratedColumnMode } from './migration-generated-columns.js';

export interface MigrationGeneratedExpressionObservation {
  readonly column: ColumnIdentity;
  readonly generation: GeneratedColumnMode;
  /** Opaque caller-normalized expression identity; raw SQL is never accepted or emitted. */
  readonly expressionDigest?: string;
  /** Caller-declared normalization scheme version used to compute expressionDigest. */
  readonly normalizationVersion?: string;
}

export interface MigrationGeneratedExpressionDriftInput {
  readonly before: { readonly complete: boolean; readonly columns: readonly ColumnDefinition[] };
  readonly after: { readonly complete: boolean; readonly columns: readonly ColumnDefinition[] };
  readonly beforeObservations: readonly MigrationGeneratedExpressionObservation[];
  readonly afterObservations: readonly MigrationGeneratedExpressionObservation[];
  readonly renames: readonly { readonly from: ColumnIdentity; readonly to: ColumnIdentity }[];
  readonly sources: readonly MigrationSource[];
}

export type MigrationGeneratedExpressionDriftReason =
  | 'unknown-mode'
  | 'missing-observation'
  | 'missing-expression-digest'
  | 'missing-normalization-version'
  | 'incompatible-normalization-version';

export interface MigrationGeneratedExpressionDriftDiagnostic {
  readonly code: 'generated-expression-changed' | 'generated-expression-unknown';
  readonly column: ColumnIdentity;
  readonly renamedTo?: ColumnIdentity;
  readonly beforeGeneration: GeneratedColumnMode;
  readonly afterGeneration: GeneratedColumnMode;
  readonly reason?: MigrationGeneratedExpressionDriftReason;
  readonly sources: readonly MigrationSource[];
}

interface NormalizedObservation {
  readonly generation: GeneratedColumnMode;
  readonly expressionDigest?: string;
  readonly normalizationVersion?: string;
}

const LIMIT = 10000;
const VERSION = '1.0.0';
const GENERATION_MODES = new Set<GeneratedColumnMode>(['none', 'stored', 'virtual', 'unknown']);

function isValidText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    Boolean(value.trim()) &&
    value.length <= max &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function identity(value: ColumnIdentity): ColumnIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid identity');
  const { schema, table, column } = value;
  for (const part of [schema, table, column]) {
    if (!isValidText(part, 256)) throw new Error('invalid identity');
  }
  return { schema, table, column };
}

function key(value: ColumnIdentity): string {
  return JSON.stringify([value.schema, value.table, value.column]);
}

function inventory(
  value: MigrationGeneratedExpressionDriftInput['before'],
): Map<string, ColumnDefinition> {
  if (
    !value ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.columns) ||
    value.columns.length > LIMIT
  )
    throw new Error('invalid inventory');
  if (!value.complete) throw new Error('incomplete inventory');
  const result = new Map<string, ColumnDefinition>();
  for (const entry of value.columns) {
    const id = identity(entry);
    if (typeof entry.nullable !== 'boolean') throw new Error('invalid inventory');
    const k = key(id);
    if (result.has(k)) throw new Error('duplicate inventory column');
    result.set(k, { ...id, nullable: entry.nullable });
  }
  return result;
}

function observations(
  values: readonly MigrationGeneratedExpressionObservation[],
): Map<string, NormalizedObservation> {
  if (!Array.isArray(values) || values.length > LIMIT) throw new Error('invalid observations');
  const result = new Map<string, NormalizedObservation>();
  for (const value of values) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('invalid observation');
    const column = identity(value.column);
    if (!GENERATION_MODES.has(value.generation)) throw new Error('invalid observation');
    if (value.expressionDigest !== undefined && !isValidText(value.expressionDigest, 256))
      throw new Error('invalid observation');
    if (value.normalizationVersion !== undefined && !isValidText(value.normalizationVersion, 128))
      throw new Error('invalid observation');
    const k = key(column);
    if (result.has(k)) throw new Error('duplicate observation');
    result.set(k, {
      generation: value.generation,
      ...(value.expressionDigest !== undefined ? { expressionDigest: value.expressionDigest } : {}),
      ...(value.normalizationVersion !== undefined
        ? { normalizationVersion: value.normalizationVersion }
        : {}),
    });
  }
  return result;
}

/** Compares caller-normalized generation expression digests on unchanged storage modes; performs no SQL or I/O. */
export function analyzeMigrationGeneratedExpressionDrift(
  input: MigrationGeneratedExpressionDriftInput,
): {
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel: 'static_tool';
  };
  readonly diagnostics: readonly MigrationGeneratedExpressionDriftDiagnostic[];
} {
  if (
    !input ||
    !Array.isArray(input.renames) ||
    input.renames.length > LIMIT ||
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
  const beforeObservations = observations(input.beforeObservations);
  const afterObservations = observations(input.afterObservations);
  const renames = new Map<string, ColumnIdentity>();
  const targets = new Set<string>();
  for (const rename of input.renames) {
    if (!rename) throw new Error('invalid rename');
    const from = identity(rename.from);
    const to = identity(rename.to);
    const a = key(from);
    const b = key(to);
    if (
      from.schema !== to.schema ||
      from.table !== to.table ||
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
  for (const [k] of before) {
    if (!renames.has(k) && after.has(k) && targets.has(k)) throw new Error('conflicting rename');
  }

  const diagnostics: MigrationGeneratedExpressionDriftDiagnostic[] = [];
  for (const [k, previous] of [...before].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const renamedTo = renames.get(k);
    const nextKey = renamedTo ? key(renamedTo) : k;
    if (!after.has(nextKey)) continue;

    const beforeObs = beforeObservations.get(k);
    const afterObs = afterObservations.get(nextKey);
    const beforeGeneration = beforeObs?.generation ?? 'unknown';
    const afterGeneration = afterObs?.generation ?? 'unknown';

    let code: MigrationGeneratedExpressionDriftDiagnostic['code'] | undefined;
    let reason: MigrationGeneratedExpressionDriftReason | undefined;

    if (!beforeObs || !afterObs) {
      code = 'generated-expression-unknown';
      reason = 'missing-observation';
    } else if (beforeGeneration === 'unknown' || afterGeneration === 'unknown') {
      code = 'generated-expression-unknown';
      reason = 'unknown-mode';
    } else if (beforeGeneration !== afterGeneration || beforeGeneration === 'none') {
      // Storage mode transitions and ordinary columns are handled separately.
      continue;
    } else if (
      beforeObs.expressionDigest === undefined ||
      afterObs.expressionDigest === undefined
    ) {
      code = 'generated-expression-unknown';
      reason = 'missing-expression-digest';
    } else if (
      beforeObs.normalizationVersion === undefined ||
      afterObs.normalizationVersion === undefined
    ) {
      code = 'generated-expression-unknown';
      reason = 'missing-normalization-version';
    } else if (beforeObs.normalizationVersion !== afterObs.normalizationVersion) {
      code = 'generated-expression-unknown';
      reason = 'incompatible-normalization-version';
    } else if (beforeObs.expressionDigest !== afterObs.expressionDigest) {
      code = 'generated-expression-changed';
    }

    if (!code) continue;
    diagnostics.push({
      code,
      column: identity(previous),
      ...(renamedTo ? { renamedTo } : {}),
      beforeGeneration,
      afterGeneration,
      ...(reason ? { reason } : {}),
      sources,
    });
  }

  return {
    provenance: { validatorVersion: VERSION, maxEvidenceLevel: 'static_tool' },
    diagnostics,
  };
}
