/** Compares caller-normalized batch-local keyed reads; it does not inspect or execute code. */
export const LOOP_QUERY_BATCH_KEY_LOCALITY_VERSION = '1.0.0';

export type LoopQueryBatchReuseScope = 'unknown' | 'none' | 'batch-local' | 'global';

export interface LoopQueryBatchKeyLocalitySite {
  /** Stable identity of the enclosing loop, including nesting context. */
  readonly loopIdentity: string;
  /** Stable identity of this read site within its loop. */
  readonly siteIdentity: string;
  readonly loopName: string;
  readonly file: string;
  readonly line: number;
  /** Caller-owned stable query identity; query text is neither accepted nor inferred. */
  readonly queryIdentity: string;
  /** Explicit deduplication scope established by the caller. */
  readonly reuseScope: LoopQueryBatchReuseScope;
  /** Ordered caller-owned key observations, or null when unresolved. */
  readonly keys: readonly string[] | null;
  /** Ascending exclusive end offsets partitioning keys into batches, or null when unresolved. */
  readonly batchBoundaries: readonly number[] | null;
}

export interface LoopQueryBatchKeyLocalitySnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryBatchKeyLocalitySite[];
}

export interface LoopQueryBatchKeyLocalityInput {
  readonly before: LoopQueryBatchKeyLocalitySnapshot;
  readonly after: LoopQueryBatchKeyLocalitySnapshot;
}

export interface BatchKeyLocalityLocation {
  readonly file: string;
  readonly line: number;
  readonly batchCount: number;
  readonly observationCount: number;
  readonly globalDistinctKeys: number;
  readonly distinctKeysPerBatch: readonly number[];
  readonly batchLocalReads: number;
  readonly additionalReads: number;
}

export type LoopQueryBatchKeyLocalityDiagnostic =
  | {
      readonly code: 'batch-key-locality-lost';
      readonly loopIdentity: string;
      readonly siteIdentity: string;
      readonly loopName: string;
      readonly queryIdentity: string;
      readonly before: BatchKeyLocalityLocation;
      readonly after: BatchKeyLocalityLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

interface PartitionSummary {
  readonly location: BatchKeyLocalityLocation;
  readonly multiset: Map<string, number>;
}

const SITE_LIMIT = 10_000;
const SITE_KEY_LIMIT = 10_000;
const TOTAL_KEY_LIMIT = 100_000;
const BATCH_LIMIT = 10_000;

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

function siteKey(loopIdentity: string, siteIdentity: string): string {
  return `${loopIdentity.length}:${loopIdentity}${siteIdentity}`;
}

function normalizeSnapshot(
  value: LoopQueryBatchKeyLocalitySnapshot,
): Map<string, LoopQueryBatchKeyLocalitySite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query batch key locality inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query batch key locality inventory');

  const sites = new Map<string, LoopQueryBatchKeyLocalitySite>();
  const loopNames = new Map<string, string>();
  let totalKeys = 0;

  for (const site of value.sites) {
    if (
      !site ||
      typeof site !== 'object' ||
      Array.isArray(site) ||
      !validText(site.loopIdentity, 512) ||
      !validText(site.siteIdentity, 512) ||
      !validText(site.loopName, 512) ||
      !validFile(site.file) ||
      !Number.isSafeInteger(site.line) ||
      site.line < 1 ||
      !validText(site.queryIdentity, 512) ||
      !['unknown', 'none', 'batch-local', 'global'].includes(site.reuseScope)
    )
      throw new Error('invalid loop query batch key locality site');

    let normalizedKeys: string[] | null = null;
    if (site.keys !== null) {
      if (!Array.isArray(site.keys) || site.keys.length > SITE_KEY_LIMIT)
        throw new Error('invalid or oversized loop query key observations');
      totalKeys += site.keys.length;
      if (totalKeys > TOTAL_KEY_LIMIT)
        throw new Error('invalid or oversized loop query key observation inventory');
      normalizedKeys = [];
      for (const key of site.keys) {
        if (!validText(key, 512)) throw new Error('invalid loop query key observation');
        normalizedKeys.push(key);
      }
    }

    let normalizedBoundaries: number[] | null = null;
    if (site.batchBoundaries !== null) {
      if (!Array.isArray(site.batchBoundaries) || site.batchBoundaries.length > BATCH_LIMIT)
        throw new Error('invalid or oversized loop query batch boundaries');
      let previous = 0;
      normalizedBoundaries = [];
      for (const boundary of site.batchBoundaries) {
        if (!Number.isSafeInteger(boundary) || boundary <= previous)
          throw new Error('invalid loop query batch boundary');
        previous = boundary;
        normalizedBoundaries.push(boundary);
      }
    }

    if (normalizedKeys !== null && normalizedBoundaries !== null) {
      if (normalizedKeys.length === 0) {
        if (normalizedBoundaries.length !== 0)
          throw new Error('invalid loop query batch boundaries for empty keys');
      } else if (
        normalizedBoundaries.length === 0 ||
        normalizedBoundaries[normalizedBoundaries.length - 1] !== normalizedKeys.length
      ) {
        throw new Error('loop query batch boundaries must cover all key observations');
      }
    }

    const key = siteKey(site.loopIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query batch key locality site');
    const priorName = loopNames.get(site.loopIdentity);
    if (priorName !== undefined && priorName !== site.loopName)
      throw new Error('contradictory loop query batch key locality loop identity');
    loopNames.set(site.loopIdentity, site.loopName);
    sites.set(key, {
      loopIdentity: site.loopIdentity,
      siteIdentity: site.siteIdentity,
      loopName: site.loopName,
      file: site.file,
      line: site.line,
      queryIdentity: site.queryIdentity,
      reuseScope: site.reuseScope,
      keys: normalizedKeys,
      batchBoundaries: normalizedBoundaries,
    });
  }

  return sites;
}

function summarizePartition(site: LoopQueryBatchKeyLocalitySite): PartitionSummary {
  const keys = site.keys as readonly string[];
  const boundaries = site.batchBoundaries as readonly number[];
  const multiset = new Map<string, number>();
  const distinctKeysPerBatch: number[] = [];
  let start = 0;
  let batchLocalReads = 0;

  for (const end of boundaries) {
    const batchDistinct = new Set<string>();
    for (let index = start; index < end; index += 1) {
      const key = keys[index]!;
      batchDistinct.add(key);
      multiset.set(key, (multiset.get(key) ?? 0) + 1);
    }
    distinctKeysPerBatch.push(batchDistinct.size);
    batchLocalReads += batchDistinct.size;
    start = end;
  }

  const globalDistinctKeys = multiset.size;
  return {
    location: {
      file: site.file,
      line: site.line,
      batchCount: boundaries.length,
      observationCount: keys.length,
      globalDistinctKeys,
      distinctKeysPerBatch,
      batchLocalReads,
      additionalReads: batchLocalReads - globalDistinctKeys,
    },
    multiset,
  };
}

function sameMultiset(left: Map<string, number>, right: Map<string, number>): boolean {
  if (left.size !== right.size) return false;
  for (const [key, count] of left) {
    if (right.get(key) !== count) return false;
  }
  return true;
}

/**
 * Caller establishes identity stability, snapshot completeness, key observations,
 * batch boundaries and batch-local reuse scope. Conclusions are model inferred.
 */
export function compareLoopQueryBatchKeyLocality(input: LoopQueryBatchKeyLocalityInput): {
  readonly validatorVersion: typeof LOOP_QUERY_BATCH_KEY_LOCALITY_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryBatchKeyLocalityDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query batch key locality input');

  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);

  const inconclusive = () => ({
    validatorVersion:
      LOOP_QUERY_BATCH_KEY_LOCALITY_VERSION as typeof LOOP_QUERY_BATCH_KEY_LOCALITY_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  });

  if (!input.before.complete || !input.after.complete) return inconclusive();

  const keys = [...before.keys()]
    .filter((key) => after.has(key))
    .sort((leftKey, rightKey) => {
      const left = after.get(leftKey)!;
      const right = after.get(rightKey)!;
      return (
        left.loopIdentity.localeCompare(right.loopIdentity) ||
        left.siteIdentity.localeCompare(right.siteIdentity)
      );
    });

  const matched: Array<{
    current: LoopQueryBatchKeyLocalitySite;
    previousSummary: PartitionSummary;
    currentSummary: PartitionSummary;
  }> = [];

  for (const key of keys) {
    const previous = before.get(key)!;
    const current = after.get(key)!;
    if (previous.queryIdentity !== current.queryIdentity) continue;
    if (previous.reuseScope === 'unknown' || current.reuseScope === 'unknown')
      return inconclusive();
    if (previous.reuseScope !== 'batch-local' || current.reuseScope !== 'batch-local') continue;
    if (
      previous.keys === null ||
      current.keys === null ||
      previous.batchBoundaries === null ||
      current.batchBoundaries === null
    )
      return inconclusive();
    const previousSummary = summarizePartition(previous);
    const currentSummary = summarizePartition(current);
    if (!sameMultiset(previousSummary.multiset, currentSummary.multiset)) return inconclusive();
    matched.push({ current, previousSummary, currentSummary });
  }

  const diagnostics: LoopQueryBatchKeyLocalityDiagnostic[] = [];
  for (const { current, previousSummary, currentSummary } of matched) {
    if (currentSummary.location.additionalReads <= previousSummary.location.additionalReads)
      continue;
    diagnostics.push({
      code: 'batch-key-locality-lost',
      loopIdentity: current.loopIdentity,
      siteIdentity: current.siteIdentity,
      loopName: current.loopName,
      queryIdentity: current.queryIdentity,
      before: previousSummary.location,
      after: currentSummary.location,
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    validatorVersion: LOOP_QUERY_BATCH_KEY_LOCALITY_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
