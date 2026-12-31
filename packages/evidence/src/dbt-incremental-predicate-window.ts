/** Compares caller-decoded dbt incremental lookback configuration. */
export const DBT_INCREMENTAL_PREDICATE_WINDOW_VERSION = '1.0.0';

const MODEL_LIMIT = 5000;
const UNIT_MINUTES = { minute: 1, hour: 60, day: 1440, week: 10080 } as const;
type FixedUnit = keyof typeof UNIT_MINUTES;

export interface DbtIncrementalWindowDuration {
  readonly count: number;
  readonly unit: string;
}

export interface DbtIncrementalPredicateWindowModel {
  readonly unique_id: string;
  readonly materialization: string;
  readonly event_time_column?: string;
  readonly time_basis?: string;
  /** Effective explicit lookback supplied by the caller; absent means unresolved. */
  readonly lookback?: DbtIncrementalWindowDuration | null;
  /** Caller supplied minimum coverage for late arriving data. */
  readonly late_arrival_requirement?: DbtIncrementalWindowDuration | null;
}

export interface DbtIncrementalPredicateWindowManifest {
  readonly models: readonly DbtIncrementalPredicateWindowModel[];
  readonly complete: boolean;
}

export interface DbtIncrementalPredicateWindowFinding {
  readonly code: 'late-arrival-window-shortfall';
  readonly model_id: string;
  readonly event_time_column: string;
  readonly required_minutes: number;
  readonly configured_minutes: number;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtIncrementalPredicateWindowDiagnostic {
  readonly code:
    | 'incomplete-inventory'
    | 'non-incremental-model'
    | 'event-time-column-changed'
    | 'incomparable-time-basis'
    | 'unresolved-window';
  readonly model_id?: string;
  readonly side?: 'base' | 'head';
  readonly reason?: 'missing-window' | 'missing-requirement' | 'incomparable-duration';
  readonly evidenceLevel: 'model_inferred';
}

interface NormalizedModel {
  readonly materialization: string;
  readonly eventTimeColumn?: string;
  readonly timeBasis?: string;
  readonly lookback?: number | null | undefined;
  readonly requirement?: number | null | undefined;
}

const invalid = (detail?: string) =>
  new Error(
    detail
      ? `invalid dbt incremental predicate window input: ${detail}`
      : 'invalid dbt incremental predicate window input',
  );

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}

function normalizeDuration(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!isPlainObject(value)) throw invalid('malformed duration');
  const { count, unit } = value;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0) {
    throw invalid('invalid duration count');
  }
  if (typeof unit !== 'string') throw invalid('invalid duration unit');
  if (!Object.hasOwn(UNIT_MINUTES, unit)) return null;
  const factor = UNIT_MINUTES[unit as FixedUnit];
  if (count > Math.floor(Number.MAX_SAFE_INTEGER / factor)) throw invalid('duration overflow');
  return count * factor;
}

function indexManifest(value: unknown): {
  readonly complete: boolean;
  readonly models: Map<string, NormalizedModel>;
} {
  if (
    !isPlainObject(value) ||
    !Array.isArray(value['models']) ||
    typeof value['complete'] !== 'boolean'
  ) {
    throw invalid('expected models and complete');
  }
  const records = value['models'];
  if (records.length > MODEL_LIMIT) throw invalid('model limit exceeded');
  const models = new Map<string, NormalizedModel>();
  for (const record of records) {
    if (!isPlainObject(record) || !validId(record['unique_id']))
      throw invalid('invalid model unique_id');
    if (models.has(record['unique_id']))
      throw invalid(`duplicate model unique_id: ${record['unique_id']}`);
    if (typeof record['materialization'] !== 'string' || record['materialization'].length > 64) {
      throw invalid('invalid materialization');
    }
    const eventTimeColumn = record['event_time_column'];
    const timeBasis = record['time_basis'];
    if (
      eventTimeColumn !== undefined &&
      (typeof eventTimeColumn !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(eventTimeColumn))
    ) {
      throw invalid('invalid event-time column');
    }
    if (timeBasis !== undefined && (typeof timeBasis !== 'string' || timeBasis.length > 128)) {
      throw invalid('invalid time basis');
    }
    models.set(record['unique_id'], {
      materialization: record['materialization'],
      ...(eventTimeColumn === undefined ? {} : { eventTimeColumn }),
      ...(timeBasis === undefined ? {} : { timeBasis }),
      lookback: normalizeDuration(record['lookback']),
      requirement: normalizeDuration(record['late_arrival_requirement']),
    });
  }
  return { complete: value['complete'], models };
}

/** Compares bounded caller-normalized metadata; it never reads or executes model SQL. */
export function compareDbtIncrementalPredicateWindows(input: {
  readonly base: DbtIncrementalPredicateWindowManifest;
  readonly head: DbtIncrementalPredicateWindowManifest;
}): {
  readonly validatorVersion: typeof DBT_INCREMENTAL_PREDICATE_WINDOW_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly status: 'complete' | 'inconclusive';
  readonly findings: readonly DbtIncrementalPredicateWindowFinding[];
  readonly diagnostics: readonly DbtIncrementalPredicateWindowDiagnostic[];
} {
  if (!isPlainObject(input)) throw invalid();
  const base = indexManifest(input.base);
  const head = indexManifest(input.head);
  const findings: DbtIncrementalPredicateWindowFinding[] = [];
  const diagnostics: DbtIncrementalPredicateWindowDiagnostic[] = [];

  if (!base.complete)
    diagnostics.push({
      code: 'incomplete-inventory',
      side: 'base',
      evidenceLevel: 'model_inferred',
    });
  if (!head.complete)
    diagnostics.push({
      code: 'incomplete-inventory',
      side: 'head',
      evidenceLevel: 'model_inferred',
    });

  for (const [modelId, before] of base.models) {
    const after = head.models.get(modelId);
    if (!after) continue;
    if (before.materialization !== 'incremental' || after.materialization !== 'incremental') {
      diagnostics.push({
        code: 'non-incremental-model',
        model_id: modelId,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (!before.eventTimeColumn || !after.eventTimeColumn) {
      diagnostics.push({
        code: 'unresolved-window',
        model_id: modelId,
        side: !before.eventTimeColumn ? 'base' : 'head',
        reason: 'missing-window',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (before.eventTimeColumn !== after.eventTimeColumn) {
      diagnostics.push({
        code: 'event-time-column-changed',
        model_id: modelId,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (!before.timeBasis || !after.timeBasis || before.timeBasis !== after.timeBasis) {
      diagnostics.push({
        code: 'incomparable-time-basis',
        model_id: modelId,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (
      before.lookback === null ||
      after.lookback === null ||
      before.requirement === null ||
      after.requirement === null
    ) {
      diagnostics.push({
        code: 'unresolved-window',
        model_id: modelId,
        reason: 'incomparable-duration',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (
      before.lookback === undefined ||
      after.lookback === undefined ||
      before.requirement === undefined ||
      after.requirement === undefined
    ) {
      const reason =
        before.requirement === undefined || after.requirement === undefined
          ? 'missing-requirement'
          : 'missing-window';
      diagnostics.push({
        code: 'unresolved-window',
        model_id: modelId,
        reason,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (before.requirement !== after.requirement) {
      diagnostics.push({
        code: 'incomparable-time-basis',
        model_id: modelId,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (before.lookback >= before.requirement && after.lookback < after.requirement) {
      findings.push({
        code: 'late-arrival-window-shortfall',
        model_id: modelId,
        event_time_column: after.eventTimeColumn,
        required_minutes: after.requirement,
        configured_minutes: after.lookback,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  findings.sort((a, b) => (a.model_id < b.model_id ? -1 : a.model_id > b.model_id ? 1 : 0));
  diagnostics.sort((a, b) => {
    const id = (a.model_id ?? '').localeCompare(b.model_id ?? '');
    return id || a.code.localeCompare(b.code) || (a.side ?? '').localeCompare(b.side ?? '');
  });
  return {
    validatorVersion: DBT_INCREMENTAL_PREDICATE_WINDOW_VERSION,
    evidenceLevel: 'model_inferred',
    status: diagnostics.length ? 'inconclusive' : 'complete',
    findings,
    diagnostics,
  };
}
