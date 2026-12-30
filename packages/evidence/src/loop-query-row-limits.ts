/** Compares caller-normalized row limits at read sites; it does not parse or execute SQL. */
export const LOOP_QUERY_ROW_LIMITS_VERSION = '1.0.0';

export type ReadSiteMultiplicity = 'unknown' | 'single' | 'repeated';

export type NormalizedRowLimit =
  | { readonly kind: 'finite'; readonly maxRows: number }
  | { readonly kind: 'unbounded' }
  | { readonly kind: 'unknown' };

export interface LoopQueryRowLimitSite {
  /** Stable identity supplied by the caller across revisions. */
  readonly functionIdentity: string;
  /** Stable identity of this read site within its function. */
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: ReadSiteMultiplicity;
  /** Caller-normalized effective row limit; dynamic or unresolved limits must stay unknown. */
  readonly effectiveLimit: NormalizedRowLimit;
}

export interface LoopQueryRowLimitSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryRowLimitSite[];
}

export interface LoopQueryRowLimitsInput {
  readonly before: LoopQueryRowLimitSnapshot;
  readonly after: LoopQueryRowLimitSnapshot;
}

interface RowLimitSiteLocation {
  readonly file: string;
  readonly line: number;
  readonly multiplicity: ReadSiteMultiplicity;
  readonly effectiveLimit: NormalizedRowLimit;
}

export type LoopQueryRowLimitDiagnostic =
  | {
      readonly code: 'row-limit-removed' | 'row-limit-increased';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: RowLimitSiteLocation;
      readonly after: RowLimitSiteLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const SITE_LIMIT = 10_000;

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

function normalizeLimit(value: unknown): NormalizedRowLimit {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid loop query row limit');
  const candidate = value as { readonly kind?: unknown; readonly maxRows?: unknown };
  if (candidate.kind === 'finite') {
    if (
      typeof candidate.maxRows !== 'number' ||
      !Number.isSafeInteger(candidate.maxRows) ||
      candidate.maxRows < 1
    )
      throw new Error('invalid finite loop query row limit');
    return { kind: 'finite', maxRows: candidate.maxRows };
  }
  if (candidate.kind === 'unbounded' || candidate.kind === 'unknown') {
    if (candidate.maxRows !== undefined)
      throw new Error('unexpected maxRows for non-finite loop query row limit');
    return { kind: candidate.kind };
  }
  throw new Error('invalid loop query row limit');
}

function cloneLimit(limit: NormalizedRowLimit): NormalizedRowLimit {
  return limit.kind === 'finite'
    ? { kind: 'finite', maxRows: limit.maxRows }
    : { kind: limit.kind };
}

function normalizeSnapshot(value: LoopQueryRowLimitSnapshot): Map<string, LoopQueryRowLimitSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query row limit inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query row limit inventory');

  const sites = new Map<string, LoopQueryRowLimitSite>();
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
      !['unknown', 'single', 'repeated'].includes(site.multiplicity)
    )
      throw new Error('invalid loop query row limit site');

    const effectiveLimit = normalizeLimit(site.effectiveLimit);
    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query row limit site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query row limit function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, {
      functionIdentity: site.functionIdentity,
      siteIdentity: site.siteIdentity,
      functionName: site.functionName,
      file: site.file,
      line: site.line,
      multiplicity: site.multiplicity,
      effectiveLimit,
    });
  }
  return sites;
}

/** Caller supplies stable identities and normalized limits; conclusions remain model inferred. */
export function compareLoopQueryRowLimits(input: LoopQueryRowLimitsInput): {
  readonly validatorVersion: typeof LOOP_QUERY_ROW_LIMITS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryRowLimitDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query row limits input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (!input.before.complete || !input.after.complete) {
    return {
      validatorVersion: LOOP_QUERY_ROW_LIMITS_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const diagnostics: LoopQueryRowLimitDiagnostic[] = [];
  for (const key of keys) {
    const previous = before.get(key);
    const current = after.get(key);
    if (!previous || !current) continue;
    if (current.multiplicity !== 'repeated') continue;
    if (previous.effectiveLimit.kind !== 'finite') continue;
    if (current.effectiveLimit.kind === 'unknown') continue;

    let code: 'row-limit-removed' | 'row-limit-increased' | undefined;
    if (current.effectiveLimit.kind === 'unbounded') code = 'row-limit-removed';
    else if (current.effectiveLimit.maxRows > previous.effectiveLimit.maxRows)
      code = 'row-limit-increased';

    if (code)
      diagnostics.push({
        code,
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
        functionName: current.functionName,
        before: {
          file: previous.file,
          line: previous.line,
          multiplicity: previous.multiplicity,
          effectiveLimit: cloneLimit(previous.effectiveLimit),
        },
        after: {
          file: current.file,
          line: current.line,
          multiplicity: current.multiplicity,
          effectiveLimit: cloneLimit(current.effectiveLimit),
        },
        evidenceLevel: 'model_inferred',
      });
  }

  return {
    validatorVersion: LOOP_QUERY_ROW_LIMITS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
