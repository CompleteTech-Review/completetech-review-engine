/** Compares caller-normalized sort and ordered access path observations; it does not parse or execute SQL. */
export const LOOP_QUERY_SORT_WORK_VERSION = '1.0.0';

export type ReadSiteMultiplicity = 'unknown' | 'single' | 'repeated';

export type SortDirection = 'asc' | 'desc';

export interface SortKey {
  readonly field: string;
  readonly direction: SortDirection;
}

export type RequestedOrdering =
  | { readonly kind: 'none' }
  | { readonly kind: 'ordered'; readonly keys: readonly SortKey[] }
  | { readonly kind: 'unknown' };

export type OrderedAccessPathSupport = 'supported' | 'unsupported' | 'unavailable';

export interface LoopQuerySortWorkSite {
  /** Stable identity supplied by the caller across revisions. */
  readonly functionIdentity: string;
  /** Stable identity of this read site within its function. */
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: ReadSiteMultiplicity;
  /** Caller-normalized requested ordering; dynamic or unresolved ordering must stay unknown. */
  readonly ordering: RequestedOrdering;
  /** Caller-supplied planner or index observation for whether an ordered access path satisfies the ordering. */
  readonly orderedAccessPath: OrderedAccessPathSupport;
}

export interface LoopQuerySortWorkSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQuerySortWorkSite[];
}

export interface LoopQuerySortWorkInput {
  readonly before: LoopQuerySortWorkSnapshot;
  readonly after: LoopQuerySortWorkSnapshot;
}

export interface SortWorkSiteLocation {
  readonly file: string;
  readonly line: number;
  readonly multiplicity: ReadSiteMultiplicity;
  readonly ordering: RequestedOrdering;
  readonly orderedAccessPath: OrderedAccessPathSupport;
}

export type LoopQuerySortWorkDiagnostic =
  | {
      readonly code: 'unsupported-sort-introduced' | 'ordering-evidence-unavailable';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: SortWorkSiteLocation;
      readonly after: SortWorkSiteLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

export interface LoopQuerySortWorkResult {
  readonly validatorVersion: typeof LOOP_QUERY_SORT_WORK_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly truncated: boolean;
  readonly diagnostics: readonly LoopQuerySortWorkDiagnostic[];
}

const SITE_LIMIT = 10_000;
const ORDER_KEY_LIMIT = 16;
const DIAGNOSTIC_LIMIT = 1_000;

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

function normalizeOrdering(value: unknown): RequestedOrdering {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid loop query ordering');
  const candidate = value as { readonly kind?: unknown; readonly keys?: unknown };
  if (candidate.kind === 'none' || candidate.kind === 'unknown') {
    if (candidate.keys !== undefined)
      throw new Error('unexpected keys for non-ordered loop query ordering');
    return { kind: candidate.kind };
  }
  if (candidate.kind === 'ordered') {
    if (
      !Array.isArray(candidate.keys) ||
      candidate.keys.length === 0 ||
      candidate.keys.length > ORDER_KEY_LIMIT
    )
      throw new Error('invalid ordered loop query keys');
    const seenFields = new Set<string>();
    const keys: SortKey[] = [];
    for (const rawKey of candidate.keys) {
      if (!rawKey || typeof rawKey !== 'object' || Array.isArray(rawKey))
        throw new Error('invalid loop query sort key');
      const key = rawKey as { readonly field?: unknown; readonly direction?: unknown };
      if (!validText(key.field, 128) || (key.direction !== 'asc' && key.direction !== 'desc'))
        throw new Error('invalid loop query sort key');
      if (seenFields.has(key.field)) throw new Error('duplicate field in loop query sort key');
      seenFields.add(key.field);
      keys.push({ field: key.field, direction: key.direction });
    }
    return { kind: 'ordered', keys };
  }
  throw new Error('invalid loop query ordering');
}

function cloneOrdering(ordering: RequestedOrdering): RequestedOrdering {
  if (ordering.kind === 'ordered') {
    return {
      kind: 'ordered',
      keys: ordering.keys.map((key) => ({ field: key.field, direction: key.direction })),
    };
  }
  return { kind: ordering.kind };
}

function toLocation(site: LoopQuerySortWorkSite): SortWorkSiteLocation {
  return {
    file: site.file,
    line: site.line,
    multiplicity: site.multiplicity,
    ordering: cloneOrdering(site.ordering),
    orderedAccessPath: site.orderedAccessPath,
  };
}

function normalizeSnapshot(value: LoopQuerySortWorkSnapshot): Map<string, LoopQuerySortWorkSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query sort work inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query sort work inventory');

  const sites = new Map<string, LoopQuerySortWorkSite>();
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
      !['supported', 'unsupported', 'unavailable'].includes(site.orderedAccessPath)
    )
      throw new Error('invalid loop query sort work site');

    const ordering = normalizeOrdering(site.ordering);
    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query sort work site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query sort work function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, {
      functionIdentity: site.functionIdentity,
      siteIdentity: site.siteIdentity,
      functionName: site.functionName,
      file: site.file,
      line: site.line,
      multiplicity: site.multiplicity,
      ordering,
      orderedAccessPath: site.orderedAccessPath,
    });
  }
  return sites;
}

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isUnsupportedRepeatedSort(site: LoopQuerySortWorkSite): boolean {
  return (
    site.multiplicity === 'repeated' &&
    site.ordering.kind === 'ordered' &&
    site.orderedAccessPath === 'unsupported'
  );
}

/**
 * Caller supplies stable identities and explicit ordering/support observations.
 * Conclusions remain model_inferred without estimating elapsed time or running queries.
 */
export function compareLoopQuerySortWork(input: LoopQuerySortWorkInput): LoopQuerySortWorkResult {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query sort work input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (!input.before.complete || !input.after.complete) {
    return {
      validatorVersion: LOOP_QUERY_SORT_WORK_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      truncated: false,
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort(compareKeys);
  const diagnostics: LoopQuerySortWorkDiagnostic[] = [];
  let truncated = false;

  for (const key of keys) {
    const previous = before.get(key);
    const current = after.get(key);
    if (!previous || !current) continue;
    if (current.multiplicity !== 'repeated') continue;
    if (current.ordering.kind !== 'ordered') continue;
    if (current.orderedAccessPath === 'supported') continue;

    let code: 'unsupported-sort-introduced' | 'ordering-evidence-unavailable' | undefined;
    if (current.orderedAccessPath === 'unavailable') {
      code = 'ordering-evidence-unavailable';
    } else if (isUnsupportedRepeatedSort(previous)) {
      continue;
    } else if (
      previous.orderedAccessPath === 'unavailable' ||
      previous.ordering.kind === 'unknown' ||
      (previous.multiplicity === 'unknown' &&
        previous.ordering.kind === 'ordered' &&
        previous.orderedAccessPath === 'unsupported')
    ) {
      code = 'ordering-evidence-unavailable';
    } else {
      code = 'unsupported-sort-introduced';
    }

    if (diagnostics.length >= DIAGNOSTIC_LIMIT) {
      truncated = true;
      break;
    }

    diagnostics.push({
      code,
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      before: toLocation(previous),
      after: toLocation(current),
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    validatorVersion: LOOP_QUERY_SORT_WORK_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    truncated,
    diagnostics,
  };
}
