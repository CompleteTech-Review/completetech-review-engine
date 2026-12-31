/** Compares caller-normalized effective filters for retained dbt sources. */
export const DBT_SOURCE_FRESHNESS_FILTER_VERSION = '1.0.0';
const SOURCE_LIMIT = 5000;
const SOURCE_ID_RE =
  /^source\.[A-Za-z0-9_][A-Za-z0-9_-]*\.[A-Za-z0-9_][A-Za-z0-9_-]*\.[A-Za-z0-9_][A-Za-z0-9_-]*$/;

export type DbtSourceFilter =
  | { readonly state: 'resolved'; readonly identity: string }
  | { readonly state: 'absent' }
  | { readonly state: 'unknown' };

export interface DbtFilterFreshnessRecord {
  readonly unique_id: string;
  readonly resource_type?: 'source';
  readonly package_name?: string;
  /** Effective inherited thresholds; null means absent and undefined means unknown. */
  readonly freshness?: {
    readonly warn_after?: {
      readonly count: number;
      readonly period: 'minute' | 'hour' | 'day';
    } | null;
    readonly error_after?: {
      readonly count: number;
      readonly period: 'minute' | 'hour' | 'day';
    } | null;
  } | null;
  readonly freshness_resolved?: boolean;
  /** Caller-normalized opaque identity. Never provide SQL text here. */
  readonly filter?: DbtSourceFilter;
}

export interface DbtFilterFreshnessManifest {
  readonly sources: readonly DbtFilterFreshnessRecord[];
}

export interface DbtSourceFilterFinding {
  readonly code: 'filter-introduced' | 'filter-removed' | 'filter-changed';
  readonly source_id: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSourceFilterDiagnostic {
  readonly code: 'unavailable-effective-filter' | 'inactive-freshness-check';
  readonly source_id: string;
  readonly side: 'base' | 'head';
  readonly reason:
    | 'missing-effective-freshness'
    | 'unresolved-freshness'
    | 'missing-effective-threshold'
    | 'disabled-check'
    | 'no-active-thresholds'
    | 'unknown-filter';
  readonly evidenceLevel: 'model_inferred';
}

type Check =
  | { readonly state: 'active' }
  | { readonly state: 'inactive'; readonly reason: 'disabled-check' | 'no-active-thresholds' }
  | { readonly state: 'unknown'; readonly reason: DbtSourceFilterDiagnostic['reason'] };

const invalid = () => new Error('invalid dbt source freshness filter input');
const plain = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const compareId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function activeCheck(record: Record<string, unknown>): Check {
  if (record['freshness_resolved'] === false)
    return { state: 'unknown', reason: 'unresolved-freshness' };
  const freshness = record['freshness'];
  if (freshness === undefined) return { state: 'unknown', reason: 'missing-effective-freshness' };
  if (freshness === null) return { state: 'inactive', reason: 'disabled-check' };
  if (!plain(freshness)) throw invalid();
  let active = false;
  for (const field of ['warn_after', 'error_after'] as const) {
    const threshold = freshness[field];
    if (threshold === undefined) return { state: 'unknown', reason: 'missing-effective-threshold' };
    if (threshold === null) continue;
    if (!plain(threshold)) throw invalid();
    const count = threshold['count'];
    const period = threshold['period'];
    const factor = period === 'minute' ? 1 : period === 'hour' ? 60 : period === 'day' ? 1440 : 0;
    if (
      !Number.isSafeInteger(count) ||
      (count as number) <= 0 ||
      factor === 0 ||
      (count as number) > Math.floor(Number.MAX_SAFE_INTEGER / factor)
    )
      throw invalid();
    active = true;
  }
  return active ? { state: 'active' } : { state: 'inactive', reason: 'no-active-thresholds' };
}

function index(manifest: unknown): Map<string, { record: Record<string, unknown>; check: Check }> {
  if (
    !plain(manifest) ||
    !Array.isArray(manifest['sources']) ||
    manifest['sources'].length > SOURCE_LIMIT
  ) {
    throw invalid();
  }
  const result = new Map<string, { record: Record<string, unknown>; check: Check }>();
  for (const item of manifest['sources']) {
    if (!plain(item)) throw invalid();
    const id = item['unique_id'];
    if (
      typeof id !== 'string' ||
      id.length > 512 ||
      !SOURCE_ID_RE.test(id) ||
      (item['resource_type'] !== undefined && item['resource_type'] !== 'source') ||
      (item['package_name'] !== undefined && item['package_name'] !== id.split('.')[1]) ||
      (item['freshness_resolved'] !== undefined && typeof item['freshness_resolved'] !== 'boolean')
    )
      throw invalid();
    if (result.has(id)) throw new Error(`duplicate dbt source unique_id: ${id}`);
    const filter = item['filter'];
    if (
      filter !== undefined &&
      (!plain(filter) ||
        (filter['state'] === 'resolved' &&
          (typeof filter['identity'] !== 'string' || filter['identity'].length === 0)) ||
        !['resolved', 'absent', 'unknown'].includes(String(filter['state'])))
    )
      throw invalid();
    result.set(id, { record: item, check: activeCheck(item) });
  }
  return result;
}

/** Compares resolved filter states for retained sources with active, comparable checks on both sides. */
export function compareDbtSourceFreshnessFilters(input: {
  readonly base: DbtFilterFreshnessManifest;
  readonly head: DbtFilterFreshnessManifest;
}): {
  readonly validatorVersion: typeof DBT_SOURCE_FRESHNESS_FILTER_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtSourceFilterFinding[];
  readonly diagnostics: readonly DbtSourceFilterDiagnostic[];
} {
  if (!plain(input)) throw invalid();
  const base = index(input.base);
  const head = index(input.head);
  const findings: DbtSourceFilterFinding[] = [];
  const diagnostics: DbtSourceFilterDiagnostic[] = [];
  for (const [id, before] of base) {
    const after = head.get(id);
    if (!after) continue;
    let skip = false;
    for (const [side, entry] of [
      ['base', before],
      ['head', after],
    ] as const) {
      if (entry.check.state === 'unknown') {
        diagnostics.push({
          code: 'unavailable-effective-filter',
          source_id: id,
          side,
          reason: entry.check.reason,
          evidenceLevel: 'model_inferred',
        });
        skip = true;
      } else if (entry.check.state === 'inactive') {
        diagnostics.push({
          code: 'inactive-freshness-check',
          source_id: id,
          side,
          reason: entry.check.reason,
          evidenceLevel: 'model_inferred',
        });
        skip = true;
      }
    }
    if (skip) continue;
    const a = before.record['filter'] as DbtSourceFilter | undefined;
    const b = after.record['filter'] as DbtSourceFilter | undefined;
    if (!a || !b || a.state === 'unknown' || b.state === 'unknown') {
      if (!a || a.state === 'unknown')
        diagnostics.push({
          code: 'unavailable-effective-filter',
          source_id: id,
          side: 'base',
          reason: 'unknown-filter',
          evidenceLevel: 'model_inferred',
        });
      if (!b || b.state === 'unknown')
        diagnostics.push({
          code: 'unavailable-effective-filter',
          source_id: id,
          side: 'head',
          reason: 'unknown-filter',
          evidenceLevel: 'model_inferred',
        });
      continue;
    }
    const equal =
      a.state === b.state &&
      (a.state !== 'resolved' || (b.state === 'resolved' && a.identity === b.identity));
    if (equal) continue;
    const code =
      a.state === 'absent'
        ? 'filter-introduced'
        : b.state === 'absent'
          ? 'filter-removed'
          : 'filter-changed';
    findings.push({ code, source_id: id, evidenceLevel: 'model_inferred' });
  }
  findings.sort((a, b) => compareId(a.source_id, b.source_id) || compareId(a.code, b.code));
  diagnostics.sort(
    (a, b) =>
      compareId(a.source_id, b.source_id) ||
      compareId(a.side, b.side) ||
      compareId(a.reason, b.reason),
  );
  return {
    validatorVersion: DBT_SOURCE_FRESHNESS_FILTER_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}
