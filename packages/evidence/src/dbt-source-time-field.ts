/** Reviews resolved dbt source timestamp fields used by active freshness checks. */
export const DBT_SOURCE_TIME_FIELD_VERSION = '1.0.0';
const SOURCE_LIMIT = 5000;
const SOURCE_ID_RE =
  /^source\.[A-Za-z0-9_][A-Za-z0-9_-]*\.[A-Za-z0-9_][A-Za-z0-9_-]*\.[A-Za-z0-9_][A-Za-z0-9_-]*$/;
const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_$]*(?:\.[A-Za-z_][A-Za-z0-9_$]*)*$/;
const MAX_FIELD_LENGTH = 512;

type Side = 'base' | 'head';
export interface DbtSourceTimeFieldRecord {
  readonly unique_id: string;
  readonly resource_type?: 'source';
  readonly package_name?: string;
  readonly freshness_resolved?: boolean;
  /** Resolved effective thresholds; null means explicitly disabled. */
  readonly freshness?: {
    readonly warn_after?: { readonly count: number; readonly period: string } | null;
    readonly error_after?: { readonly count: number; readonly period: string } | null;
    readonly loaded_at_field?: string | null;
  } | null;
  /** Source-level loaded_at_field, when decoded separately from freshness. */
  readonly loaded_at_field?: string | null;
}
export interface DbtSourceTimeFieldManifest {
  readonly sources: readonly DbtSourceTimeFieldRecord[];
}
export interface DbtSourceTimeFieldFinding {
  readonly code: 'timestamp-field-removed' | 'timestamp-field-replaced';
  readonly source_id: string;
  readonly base_field: string;
  readonly head_field: string | null;
  readonly revision: 'head';
  readonly evidenceLevel: 'model_inferred';
}
export interface DbtSourceTimeFieldDiagnostic {
  readonly code: 'unavailable-time-field';
  readonly source_id: string;
  readonly side: Side;
  readonly reason:
    | 'unresolved-freshness'
    | 'missing-effective-freshness'
    | 'missing-effective-thresholds'
    | 'unresolved-time-field';
  readonly evidenceLevel: 'model_inferred';
}
type State = {
  readonly enabled: boolean;
  readonly field: string | null | undefined;
  readonly reason?: DbtSourceTimeFieldDiagnostic['reason'];
};
const invalid = (detail: string) => new Error(`invalid dbt source time field input: ${detail}`);
const plain = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function normalizeField(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > MAX_FIELD_LENGTH || !FIELD_RE.test(value.trim()))
    return undefined;
  return value.trim().toLowerCase();
}
function enabledThreshold(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (value === null) return false;
  if (!plain(value)) throw invalid('malformed freshness threshold');
  const { count, period } = value;
  if (
    !Number.isSafeInteger(count) ||
    (count as number) <= 0 ||
    !['minute', 'hour', 'day', 'week', 'month'].includes(String(period))
  )
    throw invalid('malformed freshness threshold');
  return true;
}
function readRecord(raw: unknown): { id: string; state: State } {
  if (!plain(raw)) throw invalid('malformed source record');
  const {
    unique_id: id,
    resource_type,
    package_name,
    freshness_resolved: resolved,
    freshness,
    loaded_at_field,
  } = raw;
  if (typeof id !== 'string' || id.length > 512 || !SOURCE_ID_RE.test(id))
    throw invalid('invalid source unique_id');
  if (resource_type !== undefined && resource_type !== 'source')
    throw invalid('invalid resource_type');
  if (package_name !== undefined && package_name !== id.split('.')[1])
    throw invalid('package_name does not match unique_id');
  if (resolved !== undefined && typeof resolved !== 'boolean')
    throw invalid('invalid freshness_resolved flag');
  if (resolved === false)
    return { id, state: { enabled: false, field: undefined, reason: 'unresolved-freshness' } };
  if (freshness === undefined)
    return {
      id,
      state: { enabled: false, field: undefined, reason: 'missing-effective-freshness' },
    };
  if (freshness !== null && !plain(freshness)) throw invalid('malformed freshness object');
  const config = freshness === null ? undefined : freshness;
  const warn = config ? config['warn_after'] : null;
  const error = config ? config['error_after'] : null;
  if (config && warn === undefined && error === undefined)
    return {
      id,
      state: { enabled: false, field: undefined, reason: 'missing-effective-thresholds' },
    };
  const warnEnabled = config ? enabledThreshold(warn) : false;
  const errorEnabled = config ? enabledThreshold(error) : false;
  const active = Boolean(warnEnabled || errorEnabled);
  if (!active) return { id, state: { enabled: false, field: undefined } };
  const nestedField = config?.['loaded_at_field'];
  if (nestedField !== undefined && loaded_at_field !== undefined && nestedField !== loaded_at_field)
    throw invalid('ambiguous loaded_at_field');
  const field = normalizeField(loaded_at_field !== undefined ? loaded_at_field : nestedField);
  const missingThreshold = warnEnabled === undefined || errorEnabled === undefined;
  return {
    id,
    state: {
      enabled: true,
      field,
      ...(missingThreshold
        ? { reason: 'missing-effective-thresholds' as const }
        : field === undefined
          ? { reason: 'unresolved-time-field' as const }
          : {}),
    },
  };
}
function index(manifest: unknown): Map<string, State> {
  if (!plain(manifest) || !Array.isArray(manifest['sources']))
    throw invalid('expected manifest sources array');
  const sources = manifest['sources'];
  if (sources.length > SOURCE_LIMIT) throw invalid('source limit exceeded');
  const out = new Map<string, State>();
  for (const raw of sources) {
    const entry = readRecord(raw);
    if (out.has(entry.id)) throw invalid(`duplicate source unique_id: ${entry.id}`);
    out.set(entry.id, entry.state);
  }
  return out;
}
/** Compare caller-decoded source field identities without parsing or evaluating SQL. */
export function compareDbtSourceTimeField(input: {
  readonly base: DbtSourceTimeFieldManifest;
  readonly head: DbtSourceTimeFieldManifest;
}): {
  readonly validatorVersion: typeof DBT_SOURCE_TIME_FIELD_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtSourceTimeFieldFinding[];
  readonly diagnostics: readonly DbtSourceTimeFieldDiagnostic[];
} {
  if (!plain(input)) throw invalid('malformed input');
  const base = index(input.base);
  const head = index(input.head);
  const findings: DbtSourceTimeFieldFinding[] = [];
  const diagnostics: DbtSourceTimeFieldDiagnostic[] = [];
  for (const [id, before] of base) {
    const after = head.get(id);
    if (!after) continue;
    for (const [side, state] of [
      ['base', before],
      ['head', after],
    ] as const)
      if (state.reason)
        diagnostics.push({
          code: 'unavailable-time-field',
          source_id: id,
          side,
          reason: state.reason,
          evidenceLevel: 'model_inferred',
        });
    if (
      !before.enabled ||
      !after.enabled ||
      before.field === undefined ||
      after.field === undefined
    )
      continue;
    if (before.field === null) continue;
    if (after.field === null)
      findings.push({
        code: 'timestamp-field-removed',
        source_id: id,
        base_field: before.field,
        head_field: null,
        revision: 'head',
        evidenceLevel: 'model_inferred',
      });
    else if (before.field !== after.field)
      findings.push({
        code: 'timestamp-field-replaced',
        source_id: id,
        base_field: before.field,
        head_field: after.field,
        revision: 'head',
        evidenceLevel: 'model_inferred',
      });
  }
  findings.sort((a, b) => cmp(a.source_id, b.source_id) || cmp(a.code, b.code));
  diagnostics.sort(
    (a, b) => cmp(a.source_id, b.source_id) || cmp(a.side, b.side) || cmp(a.reason, b.reason),
  );
  return {
    validatorVersion: DBT_SOURCE_TIME_FIELD_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}
