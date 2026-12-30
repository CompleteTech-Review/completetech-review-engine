/** Compares caller-normalized data access observations; it does not inspect or execute code. */
export const LOOP_DATA_ACCESS_DELTA_VERSION = '1.0.0';

export type DataAccessMultiplicity = 'unknown' | 'single' | 'repeated';

export interface LoopDataAccessSite {
  /** Stable identity supplied by the caller across revisions. */
  readonly functionIdentity: string;
  /** Stable identity of this access site within its function. */
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: DataAccessMultiplicity;
}

export interface LoopDataAccessSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopDataAccessSite[];
}

export interface LoopDataAccessDeltaInput {
  readonly before: LoopDataAccessSnapshot;
  readonly after: LoopDataAccessSnapshot;
}

interface SiteLocation {
  readonly file: string;
  readonly line: number;
  readonly multiplicity: DataAccessMultiplicity;
}

export type LoopDataAccessDiagnostic =
  | {
      readonly code: 'new-repeated-access' | 'access-became-repeated' | 'repetition-removed';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: SiteLocation | null;
      readonly after: SiteLocation;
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

function normalizeSnapshot(value: LoopDataAccessSnapshot): Map<string, LoopDataAccessSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop data access inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop data access inventory');

  const sites = new Map<string, LoopDataAccessSite>();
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
      throw new Error('invalid loop data access site');

    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop data access site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop data access function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, {
      functionIdentity: site.functionIdentity,
      siteIdentity: site.siteIdentity,
      functionName: site.functionName,
      file: site.file,
      line: site.line,
      multiplicity: site.multiplicity,
    });
  }
  return sites;
}

/** Caller establishes identity stability and inventory completeness; conclusions remain model inferred. */
export function compareLoopDataAccess(input: LoopDataAccessDeltaInput): {
  readonly validatorVersion: typeof LOOP_DATA_ACCESS_DELTA_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopDataAccessDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop data access input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (!input.before.complete || !input.after.complete) {
    return {
      validatorVersion: LOOP_DATA_ACCESS_DELTA_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const diagnostics: LoopDataAccessDiagnostic[] = [];
  for (const key of keys) {
    const previous = before.get(key);
    const current = after.get(key);
    if (!current || current.multiplicity === 'unknown') continue;
    const beforeLocation: SiteLocation | null = previous
      ? {
          file: previous.file,
          line: previous.line,
          multiplicity: previous.multiplicity,
        }
      : null;
    const afterLocation: SiteLocation = {
      file: current.file,
      line: current.line,
      multiplicity: current.multiplicity,
    };
    let code: 'new-repeated-access' | 'access-became-repeated' | 'repetition-removed' | undefined;
    if (!previous && current.multiplicity === 'repeated') code = 'new-repeated-access';
    else if (previous?.multiplicity === 'single' && current.multiplicity === 'repeated')
      code = 'access-became-repeated';
    else if (previous?.multiplicity === 'repeated' && current.multiplicity === 'single')
      code = 'repetition-removed';
    if (code)
      diagnostics.push({
        code,
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
        functionName: current.functionName,
        before: beforeLocation,
        after: afterLocation,
        evidenceLevel: 'model_inferred',
      });
  }

  return {
    validatorVersion: LOOP_DATA_ACCESS_DELTA_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
