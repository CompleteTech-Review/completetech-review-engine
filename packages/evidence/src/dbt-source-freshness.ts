/** Reviews weakened freshness checks on retained dbt sources using caller-decoded manifest metadata. */
export const DBT_SOURCE_FRESHNESS_VERSION = '1.0.0';
const SOURCE_LIMIT = 5000;

export type DbtFreshnessPeriod = 'minute' | 'hour' | 'day';
export type DbtFreshnessField = 'warn_after' | 'error_after';

const UNIT_MINUTES: Readonly<Record<DbtFreshnessPeriod, number>> = {
  minute: 1,
  hour: 60,
  day: 1440,
};

const SOURCE_ID_RE =
  /^source\.[A-Za-z0-9_][A-Za-z0-9_-]*\.[A-Za-z0-9_][A-Za-z0-9_-]*\.[A-Za-z0-9_][A-Za-z0-9_-]*$/;

export interface DbtFreshnessThreshold {
  readonly count: number;
  readonly period: DbtFreshnessPeriod;
}

export interface DbtSourceFreshnessConfig {
  /** Explicitly resolved threshold. null means explicitly absent; undefined means unavailable. */
  readonly warn_after?: DbtFreshnessThreshold | null;
  /** Explicitly resolved threshold. null means explicitly absent; undefined means unavailable. */
  readonly error_after?: DbtFreshnessThreshold | null;
}

export interface DbtSourceFreshnessRecord {
  readonly unique_id: string;
  readonly resource_type?: 'source';
  readonly package_name?: string;
  /** Caller-resolved effective freshness config. undefined means unavailable; null means disabled. */
  readonly freshness?: DbtSourceFreshnessConfig | null;
  /** Set to false when inherited freshness settings could not be resolved by the caller. */
  readonly freshness_resolved?: boolean;
}

export interface DbtSourceFreshnessManifest {
  readonly sources: readonly DbtSourceFreshnessRecord[];
}

export interface DbtSourceFreshnessFinding {
  readonly code: 'threshold-removed' | 'tolerance-increased';
  readonly source_id: string;
  readonly field: DbtFreshnessField;
  readonly base_minutes: number;
  readonly head_minutes: number | null;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSourceFreshnessDiagnostic {
  readonly code: 'unavailable-effective-freshness';
  readonly source_id: string;
  readonly side: 'base' | 'head';
  readonly field?: DbtFreshnessField;
  readonly reason:
    'missing-effective-metadata' | 'unresolved-freshness' | 'missing-effective-threshold';
  readonly evidenceLevel: 'model_inferred';
}

interface NormalizedFreshness {
  readonly available: boolean;
  readonly reason?: 'missing-effective-metadata' | 'unresolved-freshness';
  readonly warn_after?: number | null | undefined;
  readonly error_after?: number | null | undefined;
}

const invalid = (detail?: string) =>
  new Error(
    detail ? `invalid dbt source freshness input: ${detail}` : 'invalid dbt source freshness input',
  );

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidSourceId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 512 && SOURCE_ID_RE.test(value);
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

function normalizeSourceRecord(record: unknown): {
  readonly unique_id: string;
  readonly freshness: NormalizedFreshness;
} {
  if (!isPlainObject(record)) throw invalid('malformed source record');
  const { unique_id, resource_type, package_name, freshness, freshness_resolved } = record;
  if (!isValidSourceId(unique_id)) throw invalid('invalid source unique_id');
  if (resource_type !== undefined && resource_type !== 'source') {
    throw invalid('invalid resource_type');
  }
  const packageSegment = unique_id.split('.')[1];
  if (package_name !== undefined) {
    if (typeof package_name !== 'string' || package_name !== packageSegment) {
      throw invalid('package_name does not match unique_id');
    }
  }
  if (freshness_resolved !== undefined && typeof freshness_resolved !== 'boolean') {
    throw invalid('invalid freshness_resolved flag');
  }
  if (freshness_resolved === false) {
    return {
      unique_id,
      freshness: { available: false, reason: 'unresolved-freshness' },
    };
  }
  if (freshness === undefined) {
    return {
      unique_id,
      freshness: { available: false, reason: 'missing-effective-metadata' },
    };
  }
  if (freshness === null) {
    return {
      unique_id,
      freshness: { available: true, warn_after: null, error_after: null },
    };
  }
  if (!isPlainObject(freshness)) throw invalid('malformed freshness object');
  return {
    unique_id,
    freshness: {
      available: true,
      warn_after: normalizeThresholdMinutes(freshness['warn_after']),
      error_after: normalizeThresholdMinutes(freshness['error_after']),
    },
  };
}

function indexManifest(manifest: unknown): Map<string, NormalizedFreshness> {
  if (!isPlainObject(manifest) || !Array.isArray(manifest['sources'])) {
    throw invalid('expected manifest sources array');
  }
  const sources = manifest['sources'];
  if (sources.length > SOURCE_LIMIT) {
    throw invalid('source limit exceeded');
  }
  const index = new Map<string, NormalizedFreshness>();
  for (const record of sources) {
    const normalized = normalizeSourceRecord(record);
    if (index.has(normalized.unique_id)) {
      throw new Error(`duplicate dbt source unique_id: ${normalized.unique_id}`);
    }
    index.set(normalized.unique_id, normalized.freshness);
  }
  return index;
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Compares caller-decoded effective dbt source freshness metadata for retained sources.
 * Does not parse SQL, infer organization objectives, or imply a freshness query ran.
 */
export function compareDbtSourceFreshness(input: {
  readonly base: DbtSourceFreshnessManifest;
  readonly head: DbtSourceFreshnessManifest;
}): {
  readonly validatorVersion: typeof DBT_SOURCE_FRESHNESS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtSourceFreshnessFinding[];
  readonly diagnostics: readonly DbtSourceFreshnessDiagnostic[];
} {
  if (!isPlainObject(input)) throw invalid();
  const base = indexManifest(input.base);
  const head = indexManifest(input.head);

  const findings: DbtSourceFreshnessFinding[] = [];
  const diagnostics: DbtSourceFreshnessDiagnostic[] = [];
  const fields: readonly DbtFreshnessField[] = ['warn_after', 'error_after'];

  for (const [sourceId, baseFreshness] of base) {
    const headFreshness = head.get(sourceId);
    if (!headFreshness) continue;

    if (!baseFreshness.available || !headFreshness.available) {
      if (!baseFreshness.available) {
        diagnostics.push({
          code: 'unavailable-effective-freshness',
          source_id: sourceId,
          side: 'base',
          reason: baseFreshness.reason!,
          evidenceLevel: 'model_inferred',
        });
      }
      if (!headFreshness.available) {
        diagnostics.push({
          code: 'unavailable-effective-freshness',
          source_id: sourceId,
          side: 'head',
          reason: headFreshness.reason!,
          evidenceLevel: 'model_inferred',
        });
      }
      continue;
    }

    for (const field of fields) {
      const before = baseFreshness[field];
      const after = headFreshness[field];
      if (before === undefined || after === undefined) {
        if (before === undefined) {
          diagnostics.push({
            code: 'unavailable-effective-freshness',
            source_id: sourceId,
            side: 'base',
            field,
            reason: 'missing-effective-threshold',
            evidenceLevel: 'model_inferred',
          });
        }
        if (after === undefined) {
          diagnostics.push({
            code: 'unavailable-effective-freshness',
            source_id: sourceId,
            side: 'head',
            field,
            reason: 'missing-effective-threshold',
            evidenceLevel: 'model_inferred',
          });
        }
        continue;
      }
      if (before === null) continue;
      if (after === null) {
        findings.push({
          code: 'threshold-removed',
          source_id: sourceId,
          field,
          base_minutes: before,
          head_minutes: null,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      if (after > before) {
        findings.push({
          code: 'tolerance-increased',
          source_id: sourceId,
          field,
          base_minutes: before,
          head_minutes: after,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  findings.sort(
    (a, b) =>
      compareId(a.source_id, b.source_id) ||
      compareId(a.field, b.field) ||
      compareId(a.code, b.code),
  );
  diagnostics.sort(
    (a, b) =>
      compareId(a.source_id, b.source_id) ||
      compareId(a.side, b.side) ||
      compareId(a.field ?? '', b.field ?? '') ||
      compareId(a.reason, b.reason),
  );

  return {
    validatorVersion: DBT_SOURCE_FRESHNESS_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}
