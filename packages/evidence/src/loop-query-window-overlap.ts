/** Offline comparison of caller-supplied pagination windows at loop query sites. */
export const LOOP_QUERY_WINDOW_OVERLAP_VERSION = '1.0.0';

export interface LoopQueryWindowGroup {
  readonly partitionIdentity: string;
  /** Equal identities certify identical membership and order. Null means unconfirmed. */
  readonly orderedResultIdentity: string | null;
  /** Exact size when known. Null leaves logical request windows unclipped. */
  readonly cardinality: number | null;
  readonly windows: readonly { readonly offset: number; readonly limit: number }[];
}

export interface LoopQueryWindowOverlapSite {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly groups: readonly LoopQueryWindowGroup[];
}

export interface LoopQueryWindowOverlapSnapshot {
  /** Covers the entire site inventory and every request at each site. */
  readonly complete: boolean;
  readonly sites: readonly LoopQueryWindowOverlapSite[];
}

export interface LoopQueryWindowOverlapInput {
  readonly before: LoopQueryWindowOverlapSnapshot;
  readonly after: LoopQueryWindowOverlapSnapshot;
}

type SiteIdentity = Pick<
  LoopQueryWindowOverlapSite,
  'functionIdentity' | 'siteIdentity' | 'functionName'
>;

interface WindowTotals {
  readonly file: string;
  readonly line: number;
  readonly requests: number;
  readonly requestedPositions: number;
  readonly distinctPositions: number;
  readonly repeatedPositions: number;
}

export type LoopQueryWindowOverlapDiagnostic =
  | (SiteIdentity & {
      readonly code: 'window-overlap-increased';
      readonly before: WindowTotals;
      readonly after: WindowTotals;
      readonly evidenceLevel: 'model_inferred';
    })
  | (SiteIdentity & { readonly code: 'inconclusive' })
  | { readonly code: 'inconclusive' };

const SITE_LIMIT = 10_000;
const GROUP_LIMIT = 10_000;
const WINDOW_LIMIT = 100_000;

function validText(value: unknown, limit = 512): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}

function validFile(value: unknown): value is string {
  return (
    validText(value, 1024) &&
    /^[A-Za-z0-9_@./-]+$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function add(left: number, right: number): number {
  const sum = left + right;
  if (!Number.isSafeInteger(sum)) throw new Error('unsafe loop query window arithmetic');
  return sum;
}

function measureGroup({ windows, cardinality }: LoopQueryWindowGroup) {
  const intervals: { start: number; end: number }[] = [];
  let requested = 0;
  for (const window of windows) {
    if (
      !window ||
      typeof window !== 'object' ||
      Array.isArray(window) ||
      !validCount(window.offset) ||
      !validCount(window.limit)
    )
      throw new Error('invalid loop query window');
    const start = window.offset;
    const end = Math.min(add(start, window.limit), cardinality ?? Number.MAX_SAFE_INTEGER);
    if (end <= start) continue;
    requested = add(requested, end - start);
    intervals.push({ start, end });
  }

  intervals.sort((a, b) => a.start - b.start);
  let distinct = 0;
  let coveredUntil = 0;
  for (const { start, end } of intervals) {
    // Only the suffix beyond the previous union can add new positions.
    if (end <= coveredUntil) continue;
    distinct += end - Math.max(start, coveredUntil);
    coveredUntil = end;
  }
  return { requested, distinct };
}

interface MeasuredSite {
  identity: SiteIdentity;
  cardinalities: Map<string, number | null>;
  confirmed: boolean;
  totals: WindowTotals;
}

function measureSnapshot(snapshot: LoopQueryWindowOverlapSnapshot) {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.sites)
  )
    throw new Error('invalid loop query window inventory');
  if (snapshot.sites.length > SITE_LIMIT) throw new Error('oversized loop query window inventory');

  const sites = new Map<string, MeasuredSite>();
  const names = new Map<string, string>();
  let groupCount = 0;
  let windowCount = 0;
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
      !Array.isArray(site.groups)
    )
      throw new Error('invalid loop query window site');
    const { functionIdentity, siteIdentity, functionName, file, line } = site;
    const key = JSON.stringify([functionIdentity, siteIdentity]);
    if (sites.has(key)) throw new Error('duplicate loop query window site');
    if (names.has(functionIdentity) && names.get(functionIdentity) !== functionName)
      throw new Error('contradictory loop query window function name');
    names.set(functionIdentity, functionName);

    groupCount += site.groups.length;
    if (groupCount > GROUP_LIMIT) throw new Error('oversized loop query window group inventory');
    const cardinalities = new Map<string, number | null>();
    let confirmed = true;
    let requests = 0;
    let requestedPositions = 0;
    let distinctPositions = 0;
    for (const group of site.groups) {
      if (
        !group ||
        typeof group !== 'object' ||
        Array.isArray(group) ||
        !validText(group.partitionIdentity) ||
        (group.orderedResultIdentity !== null && !validText(group.orderedResultIdentity)) ||
        (group.cardinality !== null && !validCount(group.cardinality)) ||
        !Array.isArray(group.windows)
      )
        throw new Error('invalid loop query window group');
      windowCount += group.windows.length;
      if (windowCount > WINDOW_LIMIT) throw new Error('oversized loop query window list');
      const groupKey = JSON.stringify([group.partitionIdentity, group.orderedResultIdentity]);
      if (cardinalities.has(groupKey)) throw new Error('duplicate loop query window group');
      cardinalities.set(groupKey, group.cardinality);
      if (group.orderedResultIdentity === null) confirmed = false;

      const { requested, distinct } = measureGroup(group);
      requests += group.windows.length;
      requestedPositions = add(requestedPositions, requested);
      distinctPositions += distinct;
    }
    sites.set(key, {
      identity: { functionIdentity, siteIdentity, functionName },
      cardinalities,
      confirmed,
      totals: {
        file,
        line,
        requests,
        requestedPositions,
        distinctPositions,
        repeatedPositions: requestedPositions - distinctPositions,
      },
    });
  }
  return sites;
}

function comparable(before: MeasuredSite, after: MeasuredSite): boolean {
  if (
    !before.confirmed ||
    !after.confirmed ||
    before.cardinalities.size !== after.cardinalities.size
  )
    return false;
  for (const [key, cardinality] of before.cardinalities) {
    if (after.cardinalities.get(key) !== cardinality) return false;
  }
  return true;
}

export function compareLoopQueryWindowOverlap(input: LoopQueryWindowOverlapInput): {
  readonly validatorVersion: typeof LOOP_QUERY_WINDOW_OVERLAP_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryWindowOverlapDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query window overlap input');
  const before = measureSnapshot(input.before);
  const after = measureSnapshot(input.after);
  const metadata = {
    validatorVersion: LOOP_QUERY_WINDOW_OVERLAP_VERSION,
    evidenceLevel: 'model_inferred',
  } as const;
  if (!input.before.complete || !input.after.complete)
    return { ...metadata, status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] };

  const diagnostics: LoopQueryWindowOverlapDiagnostic[] = [];
  let status: 'complete' | 'inconclusive' = 'complete';
  for (const key of [...after.keys()].sort()) {
    const previous = before.get(key);
    if (!previous) continue;
    const current = after.get(key)!;
    if (!comparable(previous, current)) {
      status = 'inconclusive';
      diagnostics.push({ code: 'inconclusive', ...current.identity });
    } else if (current.totals.repeatedPositions > previous.totals.repeatedPositions) {
      diagnostics.push({
        code: 'window-overlap-increased',
        ...current.identity,
        before: previous.totals,
        after: current.totals,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return { ...metadata, status, diagnostics };
}
