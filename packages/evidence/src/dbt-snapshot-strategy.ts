/** Compares caller-resolved change detection settings on retained dbt snapshots. */
export const DBT_SNAPSHOT_STRATEGY_VERSION = '1.0.0';
const SNAPSHOT_LIMIT = 5000;
const COLUMN_LIMIT = 20000;
const ID_RE = /^snapshot\.[A-Za-z0-9_][A-Za-z0-9_-]*\.[A-Za-z0-9_][A-Za-z0-9_-]*$/;

export type DbtSnapshotStrategyType = 'timestamp' | 'check' | 'all' | 'dynamic';

export interface DbtSnapshotStrategy {
  readonly type: DbtSnapshotStrategyType;
  /** Caller-resolved identity of the effective updated_at column. */
  readonly updatedAtIdentity?: string;
  /** Caller-resolved identities of explicitly monitored check columns. */
  readonly checkColumnIdentities?: readonly string[];
}

export interface DbtSnapshotRecord {
  readonly unique_id: string;
  readonly strategy?: DbtSnapshotStrategy;
  /** Caller-provided model column inventory, used only to expand all-column selection. */
  readonly columns?: { readonly names: readonly string[]; readonly complete: boolean };
}

export interface DbtSnapshotStrategyFinding {
  readonly code: 'strategy-changed' | 'timestamp-column-changed' | 'check-column-removed';
  readonly snapshot_id: string;
  readonly base_strategy?: Exclude<DbtSnapshotStrategyType, 'dynamic'>;
  readonly head_strategy?: Exclude<DbtSnapshotStrategyType, 'dynamic'>;
  readonly base_updated_at?: string;
  readonly head_updated_at?: string;
  readonly column_identity?: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSnapshotStrategyDiagnostic {
  readonly code: 'uncomparable-snapshot-strategy';
  readonly snapshot_id: string;
  readonly side: 'base' | 'head';
  readonly reason:
    'missing-effective-strategy' | 'dynamic-strategy' | 'incomplete-column-inventory';
  readonly evidenceLevel: 'model_inferred';
}

interface NormalizedSnapshot {
  readonly type: DbtSnapshotStrategyType;
  readonly updatedAtIdentity?: string;
  readonly checkColumnIdentities?: ReadonlySet<string>;
  readonly columns?: { readonly names: ReadonlySet<string>; readonly complete: boolean };
}

const invalid = (detail?: string) =>
  new Error(
    detail
      ? `invalid dbt snapshot strategy input: ${detail}`
      : 'invalid dbt snapshot strategy input',
  );

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validIdentity(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512;
}

function normalizeRecord(value: unknown): { id: string; strategy?: NormalizedSnapshot } {
  if (!isObject(value)) throw invalid('malformed snapshot record');
  const { unique_id, strategy, columns } = value;
  if (typeof unique_id !== 'string' || unique_id.length > 512 || !ID_RE.test(unique_id)) {
    throw invalid('invalid snapshot unique_id');
  }
  let normalizedColumns: NormalizedSnapshot['columns'];
  if (columns !== undefined) {
    if (
      !isObject(columns) ||
      typeof columns['complete'] !== 'boolean' ||
      !Array.isArray(columns['names'])
    ) {
      throw invalid('malformed column inventory');
    }
    const names = new Set<string>();
    for (const name of columns['names']) {
      if (!validIdentity(name)) throw invalid('invalid column identity');
      if (names.has(name)) throw invalid('duplicate column identity');
      names.add(name);
      if (names.size > COLUMN_LIMIT) throw invalid('column limit exceeded');
    }
    normalizedColumns = { names, complete: columns['complete'] };
  }
  if (strategy === undefined) return { id: unique_id };
  if (
    !isObject(strategy) ||
    !['timestamp', 'check', 'all', 'dynamic'].includes(String(strategy['type']))
  ) {
    throw invalid('invalid strategy type');
  }
  const type = strategy['type'] as DbtSnapshotStrategyType;
  const result: NormalizedSnapshot = {
    type,
    ...(normalizedColumns ? { columns: normalizedColumns } : {}),
  };
  if (type === 'timestamp') {
    if (!validIdentity(strategy['updatedAtIdentity']))
      throw invalid('missing resolved updated_at identity');
    return {
      id: unique_id,
      strategy: { ...result, updatedAtIdentity: strategy['updatedAtIdentity'] },
    };
  }
  if (type === 'check') {
    const values = strategy['checkColumnIdentities'];
    if (!Array.isArray(values)) throw invalid('missing resolved check columns');
    const identities = new Set<string>();
    for (const identity of values) {
      if (!validIdentity(identity)) throw invalid('invalid check column identity');
      identities.add(identity);
      if (identities.size > COLUMN_LIMIT) throw invalid('check column limit exceeded');
    }
    return { id: unique_id, strategy: { ...result, checkColumnIdentities: identities } };
  }
  if (
    strategy['updatedAtIdentity'] !== undefined ||
    strategy['checkColumnIdentities'] !== undefined
  ) {
    throw invalid('strategy contains conflicting resolved identities');
  }
  return { id: unique_id, strategy: result };
}

function indexManifest(value: unknown): Map<string, NormalizedSnapshot | undefined> {
  if (!isObject(value) || !Array.isArray(value['snapshots']))
    throw invalid('expected snapshots array');
  if (value['snapshots'].length > SNAPSHOT_LIMIT) throw invalid('snapshot limit exceeded');
  const index = new Map<string, NormalizedSnapshot | undefined>();
  for (const record of value['snapshots']) {
    const normalized = normalizeRecord(record);
    if (index.has(normalized.id))
      throw new Error(`duplicate dbt snapshot unique_id: ${normalized.id}`);
    index.set(normalized.id, normalized.strategy);
  }
  return index;
}

/** Compare retained snapshots without parsing Jinja/SQL or connecting to a warehouse. */
export function compareDbtSnapshotStrategy(input: {
  readonly base: { readonly snapshots: readonly DbtSnapshotRecord[] };
  readonly head: { readonly snapshots: readonly DbtSnapshotRecord[] };
}): {
  readonly validatorVersion: typeof DBT_SNAPSHOT_STRATEGY_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtSnapshotStrategyFinding[];
  readonly diagnostics: readonly DbtSnapshotStrategyDiagnostic[];
} {
  if (!isObject(input)) throw invalid();
  const base = indexManifest(input.base);
  const head = indexManifest(input.head);
  const findings: DbtSnapshotStrategyFinding[] = [];
  const diagnostics: DbtSnapshotStrategyDiagnostic[] = [];
  const diagnostic = (
    id: string,
    side: 'base' | 'head',
    reason: DbtSnapshotStrategyDiagnostic['reason'],
  ) =>
    diagnostics.push({
      code: 'uncomparable-snapshot-strategy',
      snapshot_id: id,
      side,
      reason,
      evidenceLevel: 'model_inferred',
    });

  for (const [id, before] of base) {
    if (!head.has(id)) continue;
    const after = head.get(id);
    if (!before || !after || before.type === 'dynamic' || after.type === 'dynamic') {
      if (!before) diagnostic(id, 'base', 'missing-effective-strategy');
      else if (before.type === 'dynamic') diagnostic(id, 'base', 'dynamic-strategy');
      if (!after) diagnostic(id, 'head', 'missing-effective-strategy');
      else if (after.type === 'dynamic') diagnostic(id, 'head', 'dynamic-strategy');
      continue;
    }
    if (before.type !== after.type) {
      findings.push({
        code: 'strategy-changed',
        snapshot_id: id,
        base_strategy: before.type,
        head_strategy: after.type,
        evidenceLevel: 'model_inferred',
      });
    }
    if (before.type === 'timestamp' && after.type === 'timestamp') {
      if (before.updatedAtIdentity !== after.updatedAtIdentity)
        findings.push({
          code: 'timestamp-column-changed',
          snapshot_id: id,
          base_updated_at: before.updatedAtIdentity!,
          head_updated_at: after.updatedAtIdentity!,
          evidenceLevel: 'model_inferred',
        });
    }
    if (after.type === 'check') {
      let monitoredBefore: ReadonlySet<string> | undefined;
      if (before.type === 'check') monitoredBefore = before.checkColumnIdentities;
      else if (before.type === 'all') {
        if (!before.columns?.complete) {
          diagnostic(id, 'base', 'incomplete-column-inventory');
          continue;
        }
        monitoredBefore = before.columns.names;
      }
      if (monitoredBefore) {
        for (const column of [...monitoredBefore].sort()) {
          if (!after.checkColumnIdentities?.has(column))
            findings.push({
              code: 'check-column-removed',
              snapshot_id: id,
              column_identity: column,
              evidenceLevel: 'model_inferred',
            });
        }
      }
    }
  }
  findings.sort(
    (a, b) =>
      a.snapshot_id.localeCompare(b.snapshot_id) ||
      a.code.localeCompare(b.code) ||
      (a.column_identity ?? '').localeCompare(b.column_identity ?? ''),
  );
  diagnostics.sort(
    (a, b) => a.snapshot_id.localeCompare(b.snapshot_id) || a.side.localeCompare(b.side),
  );
  return {
    validatorVersion: DBT_SNAPSHOT_STRATEGY_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}
