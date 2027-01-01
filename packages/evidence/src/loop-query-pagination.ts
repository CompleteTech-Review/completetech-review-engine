/** Compares caller-normalized paginated loop read observations; it does not inspect or execute code. */
export const LOOP_QUERY_PAGINATION_VERSION = '1.0.0';

export type PaginationMultiplicity = 'unknown' | 'single' | 'repeated';

export type PaginationContinuation = 'unknown' | 'none' | 'produced';

export type PaginationProgression =
  'unknown' | 'invariant' | 'cursor-forwarded' | 'offset-advanced' | 'unrelated-nested-loop';

export interface LoopQueryPaginationSite {
  /** Stable identity of the enclosing function supplied by the caller across revisions. */
  readonly functionIdentity: string;
  /** Stable identity of the enclosing loop supplied by the caller across revisions. */
  readonly loopIdentity: string;
  /** Stable identity of this paginated request site within its loop and function. */
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: PaginationMultiplicity;
  /** Whether the read produces a continuation cursor or next-page token. */
  readonly continuation: PaginationContinuation;
  /** Caller-normalized progression of the page argument across iterations. */
  readonly progression: PaginationProgression;
  /** Optional display name for the page argument binding; never used for identity matching. */
  readonly bindingName: string | null;
}

export interface LoopQueryPaginationSnapshot {
  /** False when control flow, continuation flow, or site inventory is incomplete. */
  readonly complete: boolean;
  readonly sites: readonly LoopQueryPaginationSite[];
}

export interface LoopQueryPaginationInput {
  readonly before: LoopQueryPaginationSnapshot;
  readonly after: LoopQueryPaginationSnapshot;
}

export interface PaginationLocation {
  readonly file: string;
  readonly line: number;
  readonly multiplicity: PaginationMultiplicity;
  readonly continuation: PaginationContinuation;
  readonly progression: PaginationProgression;
  readonly bindingName: string | null;
}

export type LoopQueryPaginationDiagnostic =
  | {
      readonly code: 'repeated-page-request';
      readonly functionIdentity: string;
      readonly loopIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: PaginationLocation;
      readonly after: PaginationLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const SITE_LIMIT = 10_000;
const MULTIPLICITIES = new Set<PaginationMultiplicity>(['unknown', 'single', 'repeated']);
const CONTINUATIONS = new Set<PaginationContinuation>(['unknown', 'none', 'produced']);
const PROGRESSIONS = new Set<PaginationProgression>([
  'unknown',
  'invariant',
  'cursor-forwarded',
  'offset-advanced',
  'unrelated-nested-loop',
]);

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

function siteKey(functionIdentity: string, loopIdentity: string, siteIdentity: string): string {
  return `${functionIdentity.length}:${functionIdentity}${loopIdentity.length}:${loopIdentity}${siteIdentity}`;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizeSnapshot(
  value: LoopQueryPaginationSnapshot,
): Map<string, LoopQueryPaginationSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query pagination inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query pagination inventory');

  const sites = new Map<string, LoopQueryPaginationSite>();
  const functionNames = new Map<string, string>();
  for (const site of value.sites) {
    if (
      !site ||
      typeof site !== 'object' ||
      Array.isArray(site) ||
      !validText(site.functionIdentity, 512) ||
      !validText(site.loopIdentity, 512) ||
      !validText(site.siteIdentity, 512) ||
      !validText(site.functionName, 512) ||
      !validFile(site.file) ||
      !Number.isSafeInteger(site.line) ||
      site.line < 1 ||
      !MULTIPLICITIES.has(site.multiplicity) ||
      !CONTINUATIONS.has(site.continuation) ||
      !PROGRESSIONS.has(site.progression) ||
      (site.bindingName !== null && !validText(site.bindingName, 512))
    )
      throw new Error('invalid loop query pagination site');

    const key = siteKey(site.functionIdentity, site.loopIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query pagination site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query pagination function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, {
      functionIdentity: site.functionIdentity,
      loopIdentity: site.loopIdentity,
      siteIdentity: site.siteIdentity,
      functionName: site.functionName,
      file: site.file,
      line: site.line,
      multiplicity: site.multiplicity,
      continuation: site.continuation,
      progression: site.progression,
      bindingName: site.bindingName,
    });
  }
  return sites;
}

function toLocation(site: LoopQueryPaginationSite): PaginationLocation {
  return {
    file: site.file,
    line: site.line,
    multiplicity: site.multiplicity,
    continuation: site.continuation,
    progression: site.progression,
    bindingName: site.bindingName,
  };
}

function hasUnknownFlow(site: LoopQueryPaginationSite): boolean {
  return (
    site.multiplicity === 'unknown' ||
    site.continuation === 'unknown' ||
    site.progression === 'unknown'
  );
}

function isInvariantRepeatedPage(site: LoopQueryPaginationSite): boolean {
  return (
    site.multiplicity === 'repeated' &&
    site.continuation === 'produced' &&
    site.progression === 'invariant'
  );
}

/** Caller establishes identity stability, complete flow observations and progression semantics. */
export function compareLoopQueryPagination(input: LoopQueryPaginationInput): {
  readonly validatorVersion: typeof LOOP_QUERY_PAGINATION_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryPaginationDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query pagination input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const inconclusive = () => ({
    validatorVersion: LOOP_QUERY_PAGINATION_VERSION as typeof LOOP_QUERY_PAGINATION_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  });
  if (!input.before.complete || !input.after.complete) return inconclusive();

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort(compareStrings);
  const diagnostics: LoopQueryPaginationDiagnostic[] = [];
  for (const key of keys) {
    const previous = before.get(key);
    const current = after.get(key);
    if (!previous || !current) continue;
    if (hasUnknownFlow(previous) || hasUnknownFlow(current)) return inconclusive();
    if (!isInvariantRepeatedPage(current) || isInvariantRepeatedPage(previous)) continue;
    diagnostics.push({
      code: 'repeated-page-request',
      functionIdentity: current.functionIdentity,
      loopIdentity: current.loopIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      before: toLocation(previous),
      after: toLocation(current),
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    validatorVersion: LOOP_QUERY_PAGINATION_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
