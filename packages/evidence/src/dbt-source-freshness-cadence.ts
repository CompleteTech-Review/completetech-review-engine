/**
 * Evaluates effective dbt source freshness thresholds against an explicitly supplied
 * bounded schedule of freshness check observations without running dbt or contacting schedulers.
 */
import type { DbtFreshnessPeriod, DbtSourceFreshnessManifest } from './dbt-source-freshness.js';

export const DBT_SOURCE_FRESHNESS_CADENCE_VERSION = '1.0.0';
const SOURCE_LIMIT = 5000;
const OFFSET_LIMIT = 5000;
const ID_LIMIT = 512;

const UNIT_MINUTES: Readonly<Record<DbtFreshnessPeriod, number>> = {
  minute: 1,
  hour: 60,
  day: 1440,
};

const SOURCE_ID_RE =
  /^source\.[A-Za-z0-9_][A-Za-z0-9_-]*\.[A-Za-z0-9_][A-Za-z0-9_-]*\.[A-Za-z0-9_][A-Za-z0-9_-]*$/;

export interface DbtFreshnessSchedule {
  /** Explicit load origin instant in minutes. Missing/null emits a diagnostic. */
  readonly last_loaded_at_minutes?: number | null;
  /** Explicit non-negative evaluation offsets in minutes relative to last_loaded_at_minutes. */
  readonly evaluation_offsets_minutes: readonly number[];
  /** Optional explicit offsets skipped within the bounded timeline. */
  readonly skipped_offsets_minutes?: readonly number[];
}

export interface DbtFreshnessCadenceManifest extends DbtSourceFreshnessManifest {
  /** Explicitly supplied schedules keyed by exact source unique_id (never project name). */
  readonly schedules: Readonly<Record<string, DbtFreshnessSchedule | null | undefined>>;
}

export type DbtCadenceFindingCause =
  'schedule-changed' | 'thresholds-changed' | 'schedule-and-thresholds-changed';

export interface DbtCadenceTransition {
  readonly from_offset_minutes: number;
  readonly to_offset_minutes: number;
  readonly from_instant_minutes: number;
  readonly to_instant_minutes: number;
}

export interface DbtSourceFreshnessCadenceFinding {
  readonly code: 'warning-interval-skipped';
  readonly source_id: string;
  readonly cause: DbtCadenceFindingCause;
  readonly base_warn_minutes: number;
  readonly base_error_minutes: number;
  readonly head_warn_minutes: number;
  readonly head_error_minutes: number;
  readonly base_warning_offsets_minutes: readonly number[];
  readonly head_transition: DbtCadenceTransition;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSourceFreshnessCadenceDiagnostic {
  readonly code:
    'unavailable-effective-freshness' | 'inactive-freshness-check' | 'unavailable-schedule';
  readonly source_id: string;
  readonly side: 'base' | 'head';
  readonly field?: 'warn_after' | 'error_after';
  readonly reason:
    | 'missing-effective-freshness'
    | 'unresolved-freshness'
    | 'missing-effective-threshold'
    | 'disabled-check'
    | 'missing-warn-threshold'
    | 'missing-error-threshold'
    | 'missing-schedule'
    | 'disabled-schedule'
    | 'missing-load-origin';
  readonly evidenceLevel: 'model_inferred';
}

type DiagnosticReason = DbtSourceFreshnessCadenceDiagnostic['reason'];

type ThresholdState =
  | { readonly state: 'active'; readonly warn: number; readonly error: number }
  | {
      readonly state: 'unavailable';
      readonly reason: 'missing-effective-freshness' | 'unresolved-freshness';
    }
  | { readonly state: 'disabled' }
  | {
      readonly state: 'incomplete';
      readonly missingFields: readonly ('warn_after' | 'error_after')[];
      readonly nullFields: readonly ('warn_after' | 'error_after')[];
    };

type ScheduleState =
  | {
      readonly state: 'active';
      readonly lastLoadedAt: number;
      readonly activeOffsets: readonly number[];
    }
  | {
      readonly state: 'unavailable';
      readonly reason: 'missing-schedule' | 'disabled-schedule' | 'missing-load-origin';
    };

interface NormalizedEntry {
  readonly thresholds: ThresholdState;
  readonly schedule: ScheduleState;
}

const invalid = (detail?: string) =>
  new Error(
    detail
      ? `invalid dbt source freshness cadence input: ${detail}`
      : 'invalid dbt source freshness cadence input',
  );

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidSourceId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= ID_LIMIT && SOURCE_ID_RE.test(value);
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeThresholdMinutes(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!isPlainObject(value)) throw invalid('malformed threshold');
  const { count, period } = value;
  if (typeof period !== 'string' || !Object.hasOwn(UNIT_MINUTES, period)) {
    throw invalid('unsupported period');
  }
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0) {
    throw invalid('invalid threshold count');
  }
  const factor = UNIT_MINUTES[period as DbtFreshnessPeriod];
  if (count > Math.floor(Number.MAX_SAFE_INTEGER / factor)) {
    throw new Error('threshold duration overflow');
  }
  const minutes = count * factor;
  if (!Number.isSafeInteger(minutes)) {
    throw new Error('threshold duration overflow');
  }
  return minutes;
}

function normalizeOffsets(value: unknown, label: string): number[] {
  if (!Array.isArray(value)) throw invalid(`invalid ${label}`);
  if (value.length > OFFSET_LIMIT) throw invalid(`${label} limit exceeded`);
  const seen = new Set<number>();
  for (const offset of value) {
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
      throw invalid(`invalid offset in ${label}`);
    }
    seen.add(offset);
  }
  return [...seen].sort((a, b) => a - b);
}

function normalizeSchedule(value: unknown): ScheduleState {
  if (value === undefined) return { state: 'unavailable', reason: 'missing-schedule' };
  if (value === null) return { state: 'unavailable', reason: 'disabled-schedule' };
  if (!isPlainObject(value)) throw invalid('malformed schedule');

  const lastLoadedAt = value['last_loaded_at_minutes'];
  const evaluationOffsets = normalizeOffsets(
    value['evaluation_offsets_minutes'],
    'evaluation_offsets_minutes',
  );
  const skippedOffsets =
    value['skipped_offsets_minutes'] === undefined
      ? []
      : normalizeOffsets(value['skipped_offsets_minutes'], 'skipped_offsets_minutes');

  if (lastLoadedAt === undefined || lastLoadedAt === null) {
    return { state: 'unavailable', reason: 'missing-load-origin' };
  }
  if (typeof lastLoadedAt !== 'number' || !Number.isSafeInteger(lastLoadedAt)) {
    throw invalid('invalid last_loaded_at_minutes');
  }

  const skipped = new Set(skippedOffsets);
  const activeOffsets: number[] = [];
  for (const offset of evaluationOffsets) {
    const instant = lastLoadedAt + offset;
    if (
      (offset > 0 && lastLoadedAt > Number.MAX_SAFE_INTEGER - offset) ||
      !Number.isSafeInteger(instant)
    ) {
      throw new Error('observation instant overflow');
    }
    if (!skipped.has(offset)) {
      activeOffsets.push(offset);
    }
  }

  return { state: 'active', lastLoadedAt, activeOffsets };
}

function normalizeThresholds(record: Record<string, unknown>): ThresholdState {
  const { freshness, freshness_resolved } = record;
  if (freshness_resolved !== undefined && typeof freshness_resolved !== 'boolean') {
    throw invalid('invalid freshness_resolved flag');
  }
  if (freshness_resolved === false) {
    return { state: 'unavailable', reason: 'unresolved-freshness' };
  }
  if (freshness === undefined) {
    return { state: 'unavailable', reason: 'missing-effective-freshness' };
  }
  if (freshness === null) {
    return { state: 'disabled' };
  }
  if (!isPlainObject(freshness)) throw invalid('malformed freshness object');

  const warn = normalizeThresholdMinutes(freshness['warn_after']);
  const error = normalizeThresholdMinutes(freshness['error_after']);
  const missingFields: ('warn_after' | 'error_after')[] = [];
  const nullFields: ('warn_after' | 'error_after')[] = [];

  if (warn === undefined) missingFields.push('warn_after');
  else if (warn === null) nullFields.push('warn_after');

  if (error === undefined) missingFields.push('error_after');
  else if (error === null) nullFields.push('error_after');

  if (missingFields.length > 0 || nullFields.length > 0) {
    return { state: 'incomplete', missingFields, nullFields };
  }

  return { state: 'active', warn: warn!, error: error! };
}

function indexManifest(manifest: unknown): Map<string, NormalizedEntry> {
  if (!isPlainObject(manifest) || !Array.isArray(manifest['sources'])) {
    throw invalid('expected manifest sources array');
  }
  const schedulesRaw = manifest['schedules'];
  if (!isPlainObject(schedulesRaw)) {
    throw invalid('expected manifest schedules map');
  }
  const scheduleKeys = Object.keys(schedulesRaw);
  if (scheduleKeys.length > SOURCE_LIMIT) {
    throw invalid('schedule limit exceeded');
  }
  const schedules = new Map<string, ScheduleState>();
  for (const key of scheduleKeys) {
    if (!isValidSourceId(key)) {
      throw invalid('schedule key must be a full source unique_id');
    }
    schedules.set(key, normalizeSchedule(schedulesRaw[key]));
  }

  const sources = manifest['sources'];
  if (sources.length > SOURCE_LIMIT) {
    throw invalid('source limit exceeded');
  }
  const index = new Map<string, NormalizedEntry>();
  for (const record of sources) {
    if (!isPlainObject(record)) throw invalid('malformed source record');
    const { unique_id, resource_type, package_name } = record;
    if (!isValidSourceId(unique_id)) throw invalid('invalid source unique_id');
    if (resource_type !== undefined && resource_type !== 'source') {
      throw invalid('invalid resource_type');
    }
    const packageSegment = unique_id.split('.')[1];
    if (package_name !== undefined && package_name !== packageSegment) {
      throw invalid('package_name does not match unique_id');
    }
    if (index.has(unique_id)) {
      throw new Error(`duplicate dbt source unique_id: ${unique_id}`);
    }
    index.set(unique_id, {
      thresholds: normalizeThresholds(record),
      schedule: schedules.get(unique_id) ?? { state: 'unavailable', reason: 'missing-schedule' },
    });
  }
  return index;
}

function classifyAge(
  age: number,
  warnMinutes: number,
  errorMinutes: number,
): 'healthy' | 'warn' | 'error' {
  if (age > errorMinutes) return 'error';
  if (age > warnMinutes) return 'warn';
  return 'healthy';
}

function arraysEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function emitDiagnostics(
  diagnostics: DbtSourceFreshnessCadenceDiagnostic[],
  source_id: string,
  side: 'base' | 'head',
  entry: NormalizedEntry,
): void {
  const { thresholds, schedule } = entry;
  if (thresholds.state === 'unavailable') {
    diagnostics.push({
      code: 'unavailable-effective-freshness',
      source_id,
      side,
      reason: thresholds.reason,
      evidenceLevel: 'model_inferred',
    });
  } else if (thresholds.state === 'disabled') {
    diagnostics.push({
      code: 'inactive-freshness-check',
      source_id,
      side,
      reason: 'disabled-check',
      evidenceLevel: 'model_inferred',
    });
  } else if (thresholds.state === 'incomplete') {
    for (const field of thresholds.missingFields) {
      diagnostics.push({
        code: 'unavailable-effective-freshness',
        source_id,
        side,
        field,
        reason: 'missing-effective-threshold',
        evidenceLevel: 'model_inferred',
      });
    }
    for (const field of thresholds.nullFields) {
      const reason: DiagnosticReason =
        field === 'warn_after' ? 'missing-warn-threshold' : 'missing-error-threshold';
      diagnostics.push({
        code: 'inactive-freshness-check',
        source_id,
        side,
        field,
        reason,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  if (schedule.state === 'unavailable') {
    diagnostics.push({
      code: 'unavailable-schedule',
      source_id,
      side,
      reason: schedule.reason,
      evidenceLevel: 'model_inferred',
    });
  }
}

/**
 * Compares retained dbt sources against explicitly supplied check schedules on a bounded timeline.
 * Identifies sources whose warning interval used to contain a scheduled observation but now
 * jumps directly from healthy at one observation to error at the next.
 * Results are model_inferred for the supplied timeline only.
 */
export function compareDbtSourceFreshnessCadence(input: {
  readonly base: DbtFreshnessCadenceManifest;
  readonly head: DbtFreshnessCadenceManifest;
}): {
  readonly validatorVersion: typeof DBT_SOURCE_FRESHNESS_CADENCE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtSourceFreshnessCadenceFinding[];
  readonly diagnostics: readonly DbtSourceFreshnessCadenceDiagnostic[];
} {
  if (!isPlainObject(input)) throw invalid();
  const base = indexManifest(input.base);
  const head = indexManifest(input.head);

  const findings: DbtSourceFreshnessCadenceFinding[] = [];
  const diagnostics: DbtSourceFreshnessCadenceDiagnostic[] = [];

  for (const [source_id, baseEntry] of base) {
    const headEntry = head.get(source_id);
    if (!headEntry) continue;

    const baseReady =
      baseEntry.thresholds.state === 'active' && baseEntry.schedule.state === 'active';
    const headReady =
      headEntry.thresholds.state === 'active' && headEntry.schedule.state === 'active';

    if (!baseReady || !headReady) {
      emitDiagnostics(diagnostics, source_id, 'base', baseEntry);
      emitDiagnostics(diagnostics, source_id, 'head', headEntry);
      continue;
    }

    const baseThresholds = baseEntry.thresholds;
    const headThresholds = headEntry.thresholds;
    const baseSchedule = baseEntry.schedule;
    const headSchedule = headEntry.schedule;

    const baseWarningOffsets = baseSchedule.activeOffsets.filter(
      (offset) => classifyAge(offset, baseThresholds.warn, baseThresholds.error) === 'warn',
    );
    if (baseWarningOffsets.length === 0) continue;

    const headHasWarning = headSchedule.activeOffsets.some(
      (offset) => classifyAge(offset, headThresholds.warn, headThresholds.error) === 'warn',
    );
    if (headHasWarning) continue;

    let headTransition: DbtCadenceTransition | undefined;
    for (let i = 0; i < headSchedule.activeOffsets.length - 1; i += 1) {
      const fromOffset = headSchedule.activeOffsets[i]!;
      const toOffset = headSchedule.activeOffsets[i + 1]!;
      if (
        classifyAge(fromOffset, headThresholds.warn, headThresholds.error) === 'healthy' &&
        classifyAge(toOffset, headThresholds.warn, headThresholds.error) === 'error'
      ) {
        headTransition = {
          from_offset_minutes: fromOffset,
          to_offset_minutes: toOffset,
          from_instant_minutes: headSchedule.lastLoadedAt + fromOffset,
          to_instant_minutes: headSchedule.lastLoadedAt + toOffset,
        };
        break;
      }
    }
    if (!headTransition) continue;

    const scheduleChanged = !arraysEqual(baseSchedule.activeOffsets, headSchedule.activeOffsets);
    const thresholdsChanged =
      baseThresholds.warn !== headThresholds.warn || baseThresholds.error !== headThresholds.error;
    const cause: DbtCadenceFindingCause =
      scheduleChanged && thresholdsChanged
        ? 'schedule-and-thresholds-changed'
        : scheduleChanged
          ? 'schedule-changed'
          : 'thresholds-changed';

    findings.push({
      code: 'warning-interval-skipped',
      source_id,
      cause,
      base_warn_minutes: baseThresholds.warn,
      base_error_minutes: baseThresholds.error,
      head_warn_minutes: headThresholds.warn,
      head_error_minutes: headThresholds.error,
      base_warning_offsets_minutes: baseWarningOffsets,
      head_transition: headTransition,
      evidenceLevel: 'model_inferred',
    });
  }

  findings.sort((a, b) => compareId(a.source_id, b.source_id));
  diagnostics.sort(
    (a, b) =>
      compareId(a.source_id, b.source_id) ||
      compareId(a.side, b.side) ||
      compareId(a.code, b.code) ||
      compareId(a.field ?? '', b.field ?? '') ||
      compareId(a.reason, b.reason),
  );

  return {
    validatorVersion: DBT_SOURCE_FRESHNESS_CADENCE_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}
