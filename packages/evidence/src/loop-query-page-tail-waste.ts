/** Offline comparison of caller-supplied fixed-page read schedules. */
export const LOOP_QUERY_PAGE_TAIL_WASTE_VERSION = '1.0.0';

interface SiteIdentity {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly functionName: string;
}

interface Location {
  readonly file: string;
  readonly line: number;
}

export interface LoopQueryPageTailWasteSite extends SiteIdentity, Location {
  readonly pagination: 'fixed' | 'unbounded';
  /** Useful items in each independent invocation. Omitted or null counts are unresolved. */
  readonly itemCount?: number | null;
  readonly pageLimit?: number | null;
  readonly invocationCount?: number | null;
}

export interface LoopQueryPageTailWasteSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryPageTailWasteSite[];
}

export interface LoopQueryPageTailWasteInput {
  readonly before: LoopQueryPageTailWasteSnapshot;
  readonly after: LoopQueryPageTailWasteSnapshot;
}

interface PageTotals extends Location {
  readonly itemCount: number;
  readonly pageLimit: number;
  readonly invocationCount: number;
  readonly requestsPerInvocation: number;
  readonly unusedSlotsPerInvocation: number;
  /** Aggregate counts are exact decimal strings. */
  readonly usefulItems: string;
  readonly requests: string;
  readonly requestedCapacity: string;
  readonly unusedSlots: string;
}

interface PageTailComparison extends SiteIdentity {
  readonly before: PageTotals;
  readonly after: PageTotals;
  readonly evidenceLevel: 'model_inferred';
}

export type LoopQueryPageTailWasteDiagnostic =
  | (PageTailComparison & {
      readonly code: 'page-tail-waste-increased';
      readonly additionalUnusedSlots: string;
    })
  | (SiteIdentity & {
      readonly code: 'inconclusive';
      readonly reason: 'missing-count' | 'workload-changed';
      readonly before: Location;
      readonly after: Location;
      readonly evidenceLevel: 'model_inferred';
    })
  | { readonly code: 'inconclusive'; readonly reason: 'incomplete-inventory' };

const SITE_LIMIT = 10_000;

function validText(value: unknown, limit = 512): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}

function validFile(value: unknown): boolean {
  return (
    validText(value, 1024) &&
    /^[A-Za-z0-9_@./-]+$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validCount(value: unknown, minimum: number): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum)
  );
}

function indexSites(
  snapshot: LoopQueryPageTailWasteSnapshot,
): Map<string, LoopQueryPageTailWasteSite> {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.sites) ||
    snapshot.sites.length > SITE_LIMIT
  )
    throw new Error('invalid or oversized loop query page tail inventory');

  const sites = new Map<string, LoopQueryPageTailWasteSite>();
  const names = new Map<string, string>();
  for (const site of snapshot.sites) {
    if (
      !site ||
      typeof site !== 'object' ||
      Array.isArray(site) ||
      !validText(site.functionIdentity) ||
      !validText(site.siteIdentity) ||
      !validText(site.functionName) ||
      !validFile(site.file) ||
      !Number.isSafeInteger(site.line) ||
      site.line < 1 ||
      (site.pagination !== 'fixed' && site.pagination !== 'unbounded') ||
      !validCount(site.itemCount, 0) ||
      !validCount(site.invocationCount, 0) ||
      !validCount(site.pageLimit, 1)
    )
      throw new Error('invalid loop query page tail site');

    const key = `${site.functionIdentity.length}:${site.functionIdentity}${site.siteIdentity}`;
    if (sites.has(key)) throw new Error('duplicate loop query page tail site');
    const name = names.get(site.functionIdentity);
    if (name !== undefined && name !== site.functionName)
      throw new Error('contradictory loop query page tail function identity');
    names.set(site.functionIdentity, site.functionName);
    sites.set(key, site);
  }
  return sites;
}

function totals(site: LoopQueryPageTailWasteSite): PageTotals | null {
  const { file, line, itemCount, pageLimit, invocationCount } = site;
  if (
    typeof itemCount !== 'number' ||
    typeof pageLimit !== 'number' ||
    typeof invocationCount !== 'number'
  )
    return null;

  // Round before multiplying. Each invocation starts on a fresh page.
  const items = BigInt(itemCount);
  const limit = BigInt(pageLimit);
  const invocations = BigInt(invocationCount);
  const pages = (items + limit - 1n) / limit;
  const tail = pages * limit - items;
  const requests = pages * invocations;
  return {
    file,
    line,
    itemCount,
    pageLimit,
    invocationCount,
    requestsPerInvocation: Number(pages),
    unusedSlotsPerInvocation: Number(tail),
    usefulItems: (items * invocations).toString(),
    requests: requests.toString(),
    requestedCapacity: (requests * limit).toString(),
    unusedSlots: (tail * invocations).toString(),
  };
}

export function compareLoopQueryPageTailWaste(input: LoopQueryPageTailWasteInput): {
  readonly validatorVersion: typeof LOOP_QUERY_PAGE_TAIL_WASTE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly comparisons: readonly PageTailComparison[];
  readonly diagnostics: readonly LoopQueryPageTailWasteDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query page tail input');
  const previous = indexSites(input.before);
  const current = indexSites(input.after);
  const metadata = {
    validatorVersion: LOOP_QUERY_PAGE_TAIL_WASTE_VERSION,
    evidenceLevel: 'model_inferred',
  } as const;
  if (!input.before.complete || !input.after.complete)
    return {
      ...metadata,
      status: 'inconclusive',
      comparisons: [],
      diagnostics: [{ code: 'inconclusive', reason: 'incomplete-inventory' }],
    };

  const comparisons: PageTailComparison[] = [];
  const diagnostics: LoopQueryPageTailWasteDiagnostic[] = [];
  let status: 'complete' | 'inconclusive' = 'complete';
  for (const key of [...current.keys()].sort()) {
    const oldSite = previous.get(key);
    const site = current.get(key);
    if (oldSite?.pagination !== 'fixed' || site?.pagination !== 'fixed') continue;

    const identity = {
      functionIdentity: site.functionIdentity,
      siteIdentity: site.siteIdentity,
      functionName: site.functionName,
      evidenceLevel: metadata.evidenceLevel,
    };
    const before = totals(oldSite);
    const after = totals(site);
    if (
      !before ||
      !after ||
      before.itemCount !== after.itemCount ||
      before.invocationCount !== after.invocationCount
    ) {
      status = 'inconclusive';
      diagnostics.push({
        ...identity,
        code: 'inconclusive',
        reason: !before || !after ? 'missing-count' : 'workload-changed',
        before: { file: oldSite.file, line: oldSite.line },
        after: { file: site.file, line: site.line },
      });
      continue;
    }

    const comparison = { ...identity, before, after };
    comparisons.push(comparison);
    const extraPerInvocation = after.unusedSlotsPerInvocation - before.unusedSlotsPerInvocation;
    if (after.itemCount > 0 && after.invocationCount > 0 && extraPerInvocation > 0)
      diagnostics.push({
        ...comparison,
        code: 'page-tail-waste-increased',
        additionalUnusedSlots: (
          BigInt(extraPerInvocation) * BigInt(after.invocationCount)
        ).toString(),
      });
  }
  return { ...metadata, status, comparisons, diagnostics };
}
