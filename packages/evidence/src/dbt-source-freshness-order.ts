/** Reviews newly collapsed or reversed dbt source warning windows from caller-decoded metadata. */
export const DBT_SOURCE_FRESHNESS_ORDER_VERSION = '1.0.0';
const SOURCE_LIMIT = 5000;

type Period = 'minute' | 'hour' | 'day';
const UNIT_MINUTES: Readonly<Record<Period, number>> = { minute: 1, hour: 60, day: 1440 };
const SOURCE_ID_RE =
  /^source\.[A-Za-z0-9_][A-Za-z0-9_-]*\.[A-Za-z0-9_][A-Za-z0-9_-]*\.[A-Za-z0-9_][A-Za-z0-9_-]*$/;

export interface DbtSourceFreshnessOrderRecord {
  readonly unique_id: string;
  readonly resource_type?: 'source';
  readonly package_name?: string;
  readonly freshness?: {
    readonly warn_after?: { readonly count: number; readonly period: Period } | null;
    readonly error_after?: { readonly count: number; readonly period: Period } | null;
  } | null;
  readonly freshness_resolved?: boolean;
}

export interface DbtSourceFreshnessOrderManifest {
  readonly sources: readonly DbtSourceFreshnessOrderRecord[];
}

export interface DbtSourceFreshnessOrderFinding {
  readonly code: 'warning-window-collapsed' | 'warning-window-reversed';
  readonly source_id: string;
  readonly base_warn_minutes: number;
  readonly base_error_minutes: number;
  readonly head_warn_minutes: number;
  readonly head_error_minutes: number;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSourceFreshnessOrderDiagnostic {
  readonly code: 'unavailable-effective-freshness';
  readonly source_id: string;
  readonly side: 'base' | 'head';
  readonly field?: 'warn_after' | 'error_after';
  readonly reason:
    | 'missing-effective-metadata'
    | 'unresolved-freshness'
    | 'missing-effective-threshold'
    | 'disabled-freshness';
  readonly evidenceLevel: 'model_inferred';
}

interface Effective {
  readonly available: boolean;
  readonly reason?: 'missing-effective-metadata' | 'unresolved-freshness';
  readonly warn?: number | null | undefined;
  readonly error?: number | null | undefined;
}

const invalid = (detail: string) =>
  new Error(`invalid dbt source freshness order input: ${detail}`);
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function normalize(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return value;
  if (!isObject(value)) throw invalid('malformed threshold');
  const { count, period } = value;
  if (typeof period !== 'string' || !Object.hasOwn(UNIT_MINUTES, period)) {
    throw invalid('unsupported period');
  }
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0) {
    throw invalid('invalid threshold count');
  }
  const factor = UNIT_MINUTES[period as Period];
  if (count > Math.floor(Number.MAX_SAFE_INTEGER / factor))
    throw new Error('threshold duration overflow');
  return count * factor;
}

function index(manifest: unknown): Map<string, Effective> {
  if (!isObject(manifest) || !Array.isArray(manifest['sources']))
    throw invalid('expected manifest sources array');
  const sources = manifest['sources'];
  if (sources.length > SOURCE_LIMIT) throw invalid('source limit exceeded');
  const result = new Map<string, Effective>();
  for (const record of sources) {
    if (!isObject(record)) throw invalid('malformed source record');
    const { unique_id, resource_type, package_name, freshness, freshness_resolved } = record;
    if (typeof unique_id !== 'string' || unique_id.length > 512 || !SOURCE_ID_RE.test(unique_id)) {
      throw invalid('invalid source unique_id');
    }
    if (resource_type !== undefined && resource_type !== 'source')
      throw invalid('invalid resource_type');
    if (package_name !== undefined && package_name !== unique_id.split('.')[1]) {
      throw invalid('package_name does not match unique_id');
    }
    if (freshness_resolved !== undefined && typeof freshness_resolved !== 'boolean') {
      throw invalid('invalid freshness_resolved flag');
    }
    let effective: Effective;
    if (freshness_resolved === false)
      effective = { available: false, reason: 'unresolved-freshness' };
    else if (freshness === undefined)
      effective = { available: false, reason: 'missing-effective-metadata' };
    else if (freshness === null) effective = { available: true, warn: null, error: null };
    else {
      if (!isObject(freshness)) throw invalid('malformed freshness object');
      effective = {
        available: true,
        warn: normalize(freshness['warn_after']),
        error: normalize(freshness['error_after']),
      };
    }
    if (result.has(unique_id)) throw new Error(`duplicate dbt source unique_id: ${unique_id}`);
    result.set(unique_id, effective);
  }
  return result;
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compares effective warning/error ordering for retained sources; it never inspects data. */
export function compareDbtSourceFreshnessOrder(input: {
  readonly base: DbtSourceFreshnessOrderManifest;
  readonly head: DbtSourceFreshnessOrderManifest;
}): {
  readonly validatorVersion: typeof DBT_SOURCE_FRESHNESS_ORDER_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtSourceFreshnessOrderFinding[];
  readonly diagnostics: readonly DbtSourceFreshnessOrderDiagnostic[];
} {
  if (!isObject(input)) throw invalid('malformed comparison input');
  const base = index(input.base);
  const head = index(input.head);
  const findings: DbtSourceFreshnessOrderFinding[] = [];
  const diagnostics: DbtSourceFreshnessOrderDiagnostic[] = [];
  for (const [sourceId, before] of base) {
    const after = head.get(sourceId);
    if (after === undefined) continue;
    for (const [side, value] of [
      ['base', before],
      ['head', after],
    ] as const) {
      if (!value.available) {
        diagnostics.push({
          code: 'unavailable-effective-freshness',
          source_id: sourceId,
          side,
          reason: value.reason!,
          evidenceLevel: 'model_inferred',
        });
      }
    }
    if (!before.available || !after.available) continue;
    const fields = ['warn', 'error'] as const;
    let incomplete = false;
    for (const field of fields) {
      for (const [side, value] of [
        ['base', before],
        ['head', after],
      ] as const) {
        if (value[field] === undefined) {
          diagnostics.push({
            code: 'unavailable-effective-freshness',
            source_id: sourceId,
            side,
            field: field === 'warn' ? 'warn_after' : 'error_after',
            reason: 'missing-effective-threshold',
            evidenceLevel: 'model_inferred',
          });
          incomplete = true;
        }
      }
    }
    if (incomplete) continue;
    const sides = [
      ['base', before],
      ['head', after],
    ] as const;
    const entirelyDisabled = sides.map(([, value]) => value.warn === null && value.error === null);
    if (entirelyDisabled[0] && entirelyDisabled[1]) continue;
    let disabled = false;
    for (const [side, value] of sides) {
      for (const field of ['warn', 'error'] as const) {
        if (value[field] === null) {
          diagnostics.push({
            code: 'unavailable-effective-freshness',
            source_id: sourceId,
            side,
            ...(value.warn === null && value.error === null
              ? {}
              : { field: field === 'warn' ? 'warn_after' : 'error_after' }),
            reason: 'disabled-freshness',
            evidenceLevel: 'model_inferred',
          });
          disabled = true;
        }
      }
    }
    if (disabled) {
      continue;
    }
    const values = [before.warn, before.error, after.warn, after.error];
    const [baseWarn, baseError, headWarn, headError] = values as [number, number, number, number];
    if (baseWarn < baseError && headWarn === headError) {
      findings.push({
        code: 'warning-window-collapsed',
        source_id: sourceId,
        base_warn_minutes: baseWarn,
        base_error_minutes: baseError,
        head_warn_minutes: headWarn,
        head_error_minutes: headError,
        evidenceLevel: 'model_inferred',
      });
    } else if (baseWarn <= baseError && headWarn > headError) {
      findings.push({
        code: 'warning-window-reversed',
        source_id: sourceId,
        base_warn_minutes: baseWarn,
        base_error_minutes: baseError,
        head_warn_minutes: headWarn,
        head_error_minutes: headError,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  findings.sort((a, b) => compareId(a.source_id, b.source_id) || compareId(a.code, b.code));
  diagnostics.sort(
    (a, b) =>
      compareId(a.source_id, b.source_id) ||
      compareId(a.side, b.side) ||
      compareId(a.field ?? '', b.field ?? '') ||
      compareId(a.reason, b.reason),
  );
  return {
    validatorVersion: DBT_SOURCE_FRESHNESS_ORDER_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}
