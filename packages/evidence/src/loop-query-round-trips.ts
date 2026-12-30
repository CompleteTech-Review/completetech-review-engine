/** Compares caller-normalized loop bounds; it does not inspect or execute code. */
export const LOOP_QUERY_ROUND_TRIPS_VERSION = '1.0.0';

export type LoopQueryRoundTripsMultiplicity = 'unknown' | 'single' | 'repeated';

export interface LoopQueryRoundTripsSite {
  /** Stable identity supplied by the caller across revisions. */
  readonly functionIdentity: string;
  /** Stable identity of this access site within its function. */
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: LoopQueryRoundTripsMultiplicity;
  /** One explicit upper bound per enclosing loop, outermost to innermost. */
  readonly loopBounds: readonly (number | null)[];
  /** Explicit maximum number of calls at the site during each innermost iteration. */
  readonly callsPerIteration: number | null;
}

export interface LoopQueryRoundTripsSnapshot {
  /** False when control flow or the site inventory is incomplete. */
  readonly complete: boolean;
  readonly sites: readonly LoopQueryRoundTripsSite[];
}

export interface LoopQueryRoundTripsInput {
  readonly before: LoopQueryRoundTripsSnapshot;
  readonly after: LoopQueryRoundTripsSnapshot;
}

interface RoundTripsLocation {
  readonly file: string;
  readonly line: number;
  readonly upperBound: number;
}

export type LoopQueryRoundTripsDiagnostic =
  | {
      readonly code: 'upper-bound-increased';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: RoundTripsLocation;
      readonly after: RoundTripsLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const SITE_LIMIT = 10_000;
const LOOP_DEPTH_LIMIT = 256;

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

function normalizeSnapshot(
  value: LoopQueryRoundTripsSnapshot,
): Map<string, LoopQueryRoundTripsSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query round trips inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query round trips inventory');

  const sites = new Map<string, LoopQueryRoundTripsSite>();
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
      !Array.isArray(site.loopBounds) ||
      site.loopBounds.length > LOOP_DEPTH_LIMIT ||
      site.loopBounds.some(
        (bound: unknown) =>
          bound !== null && (!Number.isSafeInteger(bound) || (bound as number) < 0),
      ) ||
      (site.callsPerIteration !== null &&
        (!Number.isSafeInteger(site.callsPerIteration) || site.callsPerIteration < 0))
    )
      throw new Error('invalid loop query round trips site');

    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query round trips site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query round trips function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, {
      functionIdentity: site.functionIdentity,
      siteIdentity: site.siteIdentity,
      functionName: site.functionName,
      file: site.file,
      line: site.line,
      multiplicity: site.multiplicity,
      loopBounds: [...site.loopBounds],
      callsPerIteration: site.callsPerIteration,
    });
  }
  return sites;
}

function upperBound(site: LoopQueryRoundTripsSite): number | null {
  if (site.callsPerIteration === 0 || site.loopBounds.some((bound) => bound === 0)) return 0;
  if (site.callsPerIteration === null || site.loopBounds.some((bound) => bound === null))
    return null;

  let product = site.callsPerIteration;
  for (const bound of site.loopBounds) {
    if (bound === null) return null;
    if (bound !== 0 && product > Number.MAX_SAFE_INTEGER / bound) return null;
    product *= bound;
  }
  return product;
}

/** Caller establishes identity stability, complete control flow and explicit upper bounds. */
export function compareLoopQueryRoundTrips(input: LoopQueryRoundTripsInput): {
  readonly validatorVersion: typeof LOOP_QUERY_ROUND_TRIPS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryRoundTripsDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query round trips input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const inconclusive = () => ({
    validatorVersion: LOOP_QUERY_ROUND_TRIPS_VERSION as typeof LOOP_QUERY_ROUND_TRIPS_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  });
  if (!input.before.complete || !input.after.complete) return inconclusive();

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const diagnostics: LoopQueryRoundTripsDiagnostic[] = [];
  for (const key of keys) {
    const previous = before.get(key);
    const current = after.get(key);
    if (
      !previous ||
      !current ||
      previous.multiplicity !== 'repeated' ||
      current.multiplicity !== 'repeated'
    )
      continue;

    const beforeBound = upperBound(previous);
    const afterBound = upperBound(current);
    if (beforeBound === null || afterBound === null) return inconclusive();
    if (afterBound <= beforeBound) continue;
    diagnostics.push({
      code: 'upper-bound-increased',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      before: { file: previous.file, line: previous.line, upperBound: beforeBound },
      after: { file: current.file, line: current.line, upperBound: afterBound },
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    validatorVersion: LOOP_QUERY_ROUND_TRIPS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
