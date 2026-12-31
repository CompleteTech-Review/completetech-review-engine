export type CacheExpiryConcentrationCode = 'capacity-exceeded' | 'timing-unknown';

interface Source {
  readonly file: string;
  readonly line?: number;
}

type ExpiryTiming =
  { readonly state: 'instant'; readonly offsetSeconds: number } | { readonly state: 'unknown' };

interface CohortEntry {
  readonly environment: string;
  readonly resource: string;
  readonly timing: ExpiryTiming;
  readonly keyCount: number;
  readonly source: Source;
}

export interface CacheExpiryConcentrationSource {
  readonly file: string;
  readonly line?: number;
}

export interface CacheExpiryBurstWitness {
  readonly windowStartOffsetSeconds: number;
  readonly windowEndOffsetSeconds: number;
  readonly peakKeyCount: number;
  readonly cohortCount: number;
  readonly sources: readonly CacheExpiryConcentrationSource[];
}

export interface CacheExpiryConcentrationObservation {
  readonly code: CacheExpiryConcentrationCode;
  readonly environment: string;
  readonly resource: string;
  readonly peakKeyCount?: number;
  readonly capacity: number;
  readonly windowSeconds: number;
  readonly witness?: CacheExpiryBurstWitness;
  readonly sources: readonly CacheExpiryConcentrationSource[];
  readonly evidenceLevel: 'model_inferred';
}

export interface CacheExpiryConcentrationResult {
  readonly unit: 'seconds';
  readonly timeOrigin: string;
  readonly windowSeconds: number;
  readonly capacity: number;
  readonly observations: CacheExpiryConcentrationObservation[];
}

interface InstantBucket {
  readonly offsetSeconds: number;
  keyCount: number;
  cohortCount: number;
  readonly sources: CacheExpiryConcentrationSource[];
}

const MAX_ENTRIES = 1000;
const MAX_IDENTITY_LENGTH = 128;
const MAX_FILE_LENGTH = 1024;
const IDENTITY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
const INVALID_INPUT_MESSAGE = 'invalid normalized cache expiry concentration input';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(): never {
  throw new Error(INVALID_INPUT_MESSAGE);
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function addSafe(a: number, b: number): number {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) fail();
  return sum;
}

function validIdentity(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= MAX_IDENTITY_LENGTH && IDENTITY_PATTERN.test(value)
  );
}

function parseTimeOrigin(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_IDENTITY_LENGTH || !value.trim()) {
    fail();
  }
  return value;
}

function parseSource(value: unknown): Source {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'file' && key !== 'line')) {
    fail();
  }
  if (typeof value.file !== 'string' || value.file.length > MAX_FILE_LENGTH || !value.file.trim()) {
    fail();
  }
  if (
    value.line !== undefined &&
    (!Number.isSafeInteger(value.line) || (value.line as number) < 1)
  ) {
    fail();
  }
  return {
    file: value.file,
    ...(value.line === undefined ? {} : { line: value.line as number }),
  };
}

function parsePositiveInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    fail();
  }
  return value;
}

function parseNonNegativeInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail();
  }
  return value;
}

function parseTiming(value: unknown): ExpiryTiming {
  if (!isRecord(value)) fail();
  const keys = Object.keys(value);
  if (value.state === 'instant' && keys.length === 2 && 'offsetSeconds' in value) {
    return { state: 'instant', offsetSeconds: parseNonNegativeInteger(value.offsetSeconds) };
  }
  if (value.state === 'unknown' && keys.length === 1) {
    return { state: 'unknown' };
  }
  return fail();
}

function parseCohorts(value: unknown): CohortEntry[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) fail();
  return value.map((entry) => {
    if (
      !isRecord(entry) ||
      Object.keys(entry).some(
        (key) => !['environment', 'resource', 'timing', 'keyCount', 'source'].includes(key),
      )
    ) {
      fail();
    }
    if (!validIdentity(entry.environment) || !validIdentity(entry.resource)) fail();
    return {
      environment: entry.environment,
      resource: entry.resource,
      timing: parseTiming(entry.timing),
      keyCount: parsePositiveInteger(entry.keyCount),
      source: parseSource(entry.source),
    };
  });
}

function groupKey(environment: string, resource: string): string {
  return JSON.stringify([environment, resource]);
}

function sortSources(
  sources: readonly CacheExpiryConcentrationSource[],
): CacheExpiryConcentrationSource[] {
  return [...sources].sort((a, b) => compare(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0));
}

function buildBuckets(entries: readonly CohortEntry[]): InstantBucket[] {
  const byOffset = new Map<number, InstantBucket>();
  for (const entry of entries) {
    if (entry.timing.state !== 'instant') fail();
    const offset = entry.timing.offsetSeconds;
    const existing = byOffset.get(offset);
    if (existing) {
      existing.keyCount = addSafe(existing.keyCount, entry.keyCount);
      existing.cohortCount += 1;
      existing.sources.push({ ...entry.source });
    } else {
      byOffset.set(offset, {
        offsetSeconds: offset,
        keyCount: entry.keyCount,
        cohortCount: 1,
        sources: [{ ...entry.source }],
      });
    }
  }
  return [...byOffset.values()].sort((a, b) => a.offsetSeconds - b.offsetSeconds);
}

/**
 * Finds the peak number of cache keys expiring within any half-open sliding window
 * `[start, start + windowSeconds)` per `(environment, resource)` cache for complete
 * caller-normalized cohorts sharing a common time origin.
 */
export function reviewCacheExpiryConcentration(input: unknown): CacheExpiryConcentrationResult {
  if (
    !isRecord(input) ||
    Object.keys(input).some(
      (key) =>
        key !== 'timeOrigin' && key !== 'windowSeconds' && key !== 'capacity' && key !== 'cohorts',
    )
  ) {
    fail();
  }

  const timeOrigin = parseTimeOrigin(input.timeOrigin);
  const windowSeconds = parsePositiveInteger(input.windowSeconds);
  const capacity = parsePositiveInteger(input.capacity);
  const cohorts = parseCohorts(input.cohorts);

  const grouped = new Map<string, CohortEntry[]>();
  for (const item of cohorts) {
    const id = groupKey(item.environment, item.resource);
    grouped.set(id, [...(grouped.get(id) ?? []), item]);
  }

  const ids = [...grouped.keys()].sort(compare);
  const observations: CacheExpiryConcentrationObservation[] = [];

  for (const id of ids) {
    const entries = grouped.get(id)!;
    const first = entries[0]!;
    const allSources = sortSources(entries.map((entry) => ({ ...entry.source })));

    if (entries.some((entry) => entry.timing.state === 'unknown')) {
      observations.push({
        code: 'timing-unknown',
        environment: first.environment,
        resource: first.resource,
        capacity,
        windowSeconds,
        sources: allSources,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    const buckets = buildBuckets(entries);
    let right = 0;
    let currentCount = 0;
    let peakCount = 0;
    let peakStartIndex = 0;
    let peakEndIndex = 0;

    for (let left = 0; left < buckets.length; left += 1) {
      const start = buckets[left]!.offsetSeconds;
      while (right < buckets.length && buckets[right]!.offsetSeconds - start < windowSeconds) {
        currentCount = addSafe(currentCount, buckets[right]!.keyCount);
        right += 1;
      }
      if (currentCount > peakCount) {
        peakCount = currentCount;
        peakStartIndex = left;
        peakEndIndex = right;
      }
      currentCount -= buckets[left]!.keyCount;
    }

    if (peakCount > capacity) {
      const windowStartOffsetSeconds = buckets[peakStartIndex]!.offsetSeconds;
      const windowEndOffsetSeconds = addSafe(windowStartOffsetSeconds, windowSeconds);
      const witnessSources: CacheExpiryConcentrationSource[] = [];
      let cohortCount = 0;

      for (let i = peakStartIndex; i < peakEndIndex; i += 1) {
        const bucket = buckets[i]!;
        cohortCount += bucket.cohortCount;
        witnessSources.push(...bucket.sources);
      }

      observations.push({
        code: 'capacity-exceeded',
        environment: first.environment,
        resource: first.resource,
        peakKeyCount: peakCount,
        capacity,
        windowSeconds,
        witness: {
          windowStartOffsetSeconds,
          windowEndOffsetSeconds,
          peakKeyCount: peakCount,
          cohortCount,
          sources: sortSources(witnessSources),
        },
        sources: allSources,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  return {
    unit: 'seconds',
    timeOrigin,
    windowSeconds,
    capacity,
    observations,
  };
}
