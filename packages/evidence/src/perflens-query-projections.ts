/** Compares caller-normalized query projections; it does not inspect or execute queries. */
export const PERFLENS_QUERY_PROJECTIONS_VERSION = '1.0.0';

export type QueryProjection =
  | { readonly mode: 'unknown' }
  | { readonly mode: 'all' }
  | { readonly mode: 'fields'; readonly fields: readonly string[] };

export interface PerfLensQueryProjectionSite {
  /** Stable identity supplied by the caller across revisions. */
  readonly functionIdentity: string;
  /** Stable identity of this access site within its function. */
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: 'unknown' | 'single' | 'repeated';
  /** Stable identity of the queried data source across revisions. */
  readonly dataSourceIdentity: string;
  readonly projection: QueryProjection;
}

export interface PerfLensQueryProjectionSnapshot {
  readonly complete: boolean;
  readonly sites: readonly PerfLensQueryProjectionSite[];
}

export interface PerfLensQueryProjectionInput {
  readonly before: PerfLensQueryProjectionSnapshot;
  readonly after: PerfLensQueryProjectionSnapshot;
}

interface Location {
  readonly file: string;
  readonly line: number;
}

export type PerfLensQueryProjectionDiagnostic =
  | {
      readonly code: 'projection-widened' | 'projection-became-unbounded';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: Location;
      readonly after: Location;
      readonly beforeFields: readonly string[];
      readonly afterFields: readonly string[] | null;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const SITE_LIMIT = 10_000;
const FIELD_LIMIT = 10_000;

function validText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function validFile(value: unknown): value is string {
  return (
    validText(value, 1024) &&
    /^[A-Za-z0-9_@./-]+$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function siteKey(functionIdentity: string, siteIdentity: string): string {
  return `${functionIdentity.length}:${functionIdentity}${siteIdentity}`;
}

function normalizeProjection(value: QueryProjection): QueryProjection {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid PerfLens query projection');
  if (value.mode === 'unknown' && Object.keys(value).length === 1) return { mode: 'unknown' };
  if (value.mode === 'all' && Object.keys(value).length === 1) return { mode: 'all' };
  if (
    value.mode !== 'fields' ||
    Object.keys(value).some((key) => key !== 'mode' && key !== 'fields') ||
    !Array.isArray(value.fields) ||
    value.fields.length > FIELD_LIMIT ||
    !value.fields.every((field) => validText(field, 512))
  )
    throw new Error('invalid PerfLens query projection');
  return { mode: 'fields', fields: [...new Set(value.fields)].sort() };
}

function normalizeSnapshot(
  value: PerfLensQueryProjectionSnapshot,
): Map<string, PerfLensQueryProjectionSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid PerfLens query projection inventory');
  if (value.sites.length > SITE_LIMIT) throw new Error('invalid or oversized PerfLens inventory');
  const sites = new Map<string, PerfLensQueryProjectionSite>();
  const functionNames = new Map<string, string>();
  for (const site of value.sites) {
    if (
      !site ||
      typeof site !== 'object' ||
      Array.isArray(site) ||
      !validText(site.functionIdentity, 512) ||
      !validText(site.siteIdentity, 512) ||
      !validText(site.functionName, 512) ||
      !validFile(site.file) ||
      !Number.isSafeInteger(site.line) ||
      site.line < 1 ||
      !['unknown', 'single', 'repeated'].includes(site.multiplicity) ||
      !validText(site.dataSourceIdentity, 512)
    )
      throw new Error('invalid PerfLens query projection site');
    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate PerfLens query projection site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory PerfLens function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, { ...site, projection: normalizeProjection(site.projection) });
  }
  return sites;
}

/** Only repeated observations with stable source identity and known projections can produce findings. */
export function comparePerfLensQueryProjections(input: PerfLensQueryProjectionInput): {
  readonly validatorVersion: typeof PERFLENS_QUERY_PROJECTIONS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly PerfLensQueryProjectionDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid PerfLens query projection input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (!input.before.complete || !input.after.complete) {
    return {
      validatorVersion: PERFLENS_QUERY_PROJECTIONS_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: PerfLensQueryProjectionDiagnostic[] = [];
  let inconclusive = false;
  for (const key of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const previous = before.get(key);
    const current = after.get(key);
    if (!previous || !current) continue;
    if (previous.dataSourceIdentity !== current.dataSourceIdentity) {
      inconclusive = true;
      continue;
    }
    if (previous.multiplicity === 'unknown' || current.multiplicity === 'unknown') {
      inconclusive = true;
      continue;
    }
    if (previous.multiplicity !== 'repeated' || current.multiplicity !== 'repeated') continue;
    if (previous.projection.mode === 'unknown' || current.projection.mode === 'unknown') {
      inconclusive = true;
      continue;
    }
    if (previous.projection.mode !== 'fields') continue;

    let code: 'projection-widened' | 'projection-became-unbounded' | undefined;
    let afterFields: readonly string[] | null;
    if (current.projection.mode === 'all') {
      code = 'projection-became-unbounded';
      afterFields = null;
    } else {
      afterFields = current.projection.fields;
      const priorFields = new Set(previous.projection.fields);
      if (afterFields.some((field) => !priorFields.has(field))) code = 'projection-widened';
    }
    if (code)
      diagnostics.push({
        code,
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
        functionName: current.functionName,
        before: { file: previous.file, line: previous.line },
        after: { file: current.file, line: current.line },
        beforeFields: previous.projection.fields,
        afterFields,
        evidenceLevel: 'model_inferred',
      });
  }
  if (inconclusive) diagnostics.push({ code: 'inconclusive' });
  return {
    validatorVersion: PERFLENS_QUERY_PROJECTIONS_VERSION,
    status: inconclusive ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
