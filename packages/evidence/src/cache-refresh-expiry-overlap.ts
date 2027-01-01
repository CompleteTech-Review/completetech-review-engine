export type CacheRefreshObservationCode =
  | 'cold-start-gap'
  | 'recurring-gap'
  | 'absent-ttl'
  | 'overlapping-refresh-unsupported'
  | 'conflicting-schedules';

interface Source {
  readonly file: string;
  readonly line?: number;
}

type InitialExpiryValue =
  { readonly state: 'finite'; readonly seconds: number } | { readonly state: 'absent' };

type RefreshTtlValue =
  { readonly state: 'finite'; readonly seconds: number } | { readonly state: 'absent' };

interface RefreshSpec {
  readonly offsetSeconds: number;
  readonly intervalSeconds: number;
  readonly completionDelaySeconds: number;
  readonly ttl: RefreshTtlValue;
}

interface ScheduleEntry {
  readonly environment: string;
  readonly cache: string;
  readonly key: string;
  readonly initialExpiry: InitialExpiryValue;
  readonly refresh: RefreshSpec;
  readonly source: Source;
}

export interface CacheRefreshGap {
  readonly startSeconds: number;
  readonly endSeconds: number;
}

export interface CacheRefreshSource {
  readonly file: string;
  readonly line?: number;
}

export interface CacheRefreshObservation {
  readonly code: CacheRefreshObservationCode;
  readonly environment: string;
  readonly cache: string;
  readonly key: string;
  readonly gap?: CacheRefreshGap;
  readonly sources: readonly CacheRefreshSource[];
  readonly evidenceLevel: 'model_inferred';
}

export interface CacheRefreshExpiryReviewResult {
  readonly unit: 'seconds';
  readonly horizonSeconds: number;
  readonly observations: CacheRefreshObservation[];
}

const MAX_ENTRIES = 1000;
const MAX_IDENTITY_LENGTH = 128;
const MAX_FILE_LENGTH = 1024;
const IDENTITY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(): never {
  throw new Error('invalid normalized cache refresh schedule input');
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validIdentity(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= MAX_IDENTITY_LENGTH && IDENTITY_PATTERN.test(value)
  );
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

function parsePositiveSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    fail();
  }
  return value;
}

function parseNonNegativeSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail();
  }
  return value;
}

function parseInitialExpiry(value: unknown): InitialExpiryValue {
  if (!isRecord(value)) fail();
  const keys = Object.keys(value);
  if (value.state === 'finite' && keys.length === 2 && 'seconds' in value) {
    return { state: 'finite', seconds: parseNonNegativeSeconds(value.seconds) };
  }
  if (value.state === 'absent' && keys.length === 1) {
    return { state: 'absent' };
  }
  return fail();
}

function parseRefreshTtl(value: unknown): RefreshTtlValue {
  if (!isRecord(value)) fail();
  const keys = Object.keys(value);
  if (value.state === 'finite' && keys.length === 2 && 'seconds' in value) {
    return { state: 'finite', seconds: parsePositiveSeconds(value.seconds) };
  }
  if (value.state === 'absent' && keys.length === 1) {
    return { state: 'absent' };
  }
  return fail();
}

function parseRefresh(value: unknown): RefreshSpec {
  if (
    !isRecord(value) ||
    Object.keys(value).some(
      (key) =>
        key !== 'offsetSeconds' &&
        key !== 'intervalSeconds' &&
        key !== 'completionDelaySeconds' &&
        key !== 'ttl',
    )
  ) {
    fail();
  }
  return {
    offsetSeconds: parseNonNegativeSeconds(value.offsetSeconds),
    intervalSeconds: parsePositiveSeconds(value.intervalSeconds),
    completionDelaySeconds: parseNonNegativeSeconds(value.completionDelaySeconds),
    ttl: parseRefreshTtl(value.ttl),
  };
}

function parseSchedules(value: unknown): ScheduleEntry[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) fail();
  return value.map((entry) => {
    if (
      !isRecord(entry) ||
      Object.keys(entry).some(
        (key) =>
          key !== 'environment' &&
          key !== 'cache' &&
          key !== 'key' &&
          key !== 'initialExpiry' &&
          key !== 'refresh' &&
          key !== 'source',
      )
    ) {
      fail();
    }
    if (
      !validIdentity(entry.environment) ||
      !validIdentity(entry.cache) ||
      !validIdentity(entry.key)
    ) {
      fail();
    }
    return {
      environment: entry.environment,
      cache: entry.cache,
      key: entry.key,
      initialExpiry: parseInitialExpiry(entry.initialExpiry),
      refresh: parseRefresh(entry.refresh),
      source: parseSource(entry.source),
    };
  });
}

function groupKey(environment: string, cache: string, key: string): string {
  return JSON.stringify([environment, cache, key]);
}

function scheduleSignature(entry: ScheduleEntry): string {
  return JSON.stringify([
    entry.initialExpiry.state === 'finite' ? `finite:${entry.initialExpiry.seconds}` : 'absent',
    entry.refresh.offsetSeconds,
    entry.refresh.intervalSeconds,
    entry.refresh.completionDelaySeconds,
    entry.refresh.ttl.state === 'finite' ? `finite:${entry.refresh.ttl.seconds}` : 'absent',
  ]);
}

function minBigInt(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

/**
 * Reviews caller-normalized periodic cache refresh schedules against an explicit expiry horizon
 * in seconds, assuming on-time successful refreshes and TTL reset on success. Computes the first
 * uncovered half-open interval `[startSeconds, endSeconds)` per key in O(1) time without iterating
 * across the horizon.
 */
export function reviewCacheRefreshExpiryOverlap(input: unknown): CacheRefreshExpiryReviewResult {
  if (
    !isRecord(input) ||
    Object.keys(input).some((key) => key !== 'horizonSeconds' && key !== 'schedules')
  ) {
    fail();
  }

  const horizonSeconds = parsePositiveSeconds(input.horizonSeconds);
  const horizon = BigInt(horizonSeconds);
  const grouped = new Map<string, ScheduleEntry[]>();

  for (const entry of parseSchedules(input.schedules)) {
    const id = groupKey(entry.environment, entry.cache, entry.key);
    grouped.set(id, [...(grouped.get(id) ?? []), entry]);
  }

  const ids = [...grouped.keys()].sort(compare);
  const observations: CacheRefreshObservation[] = [];

  for (const id of ids) {
    const entries = grouped.get(id)!;
    const first = entries[0]!;
    const sources: CacheRefreshSource[] = entries
      .map((item) => ({ ...item.source }))
      .sort((a, b) => compare(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0));

    const add = (code: CacheRefreshObservationCode, gap?: CacheRefreshGap) =>
      observations.push({
        code,
        environment: first.environment,
        cache: first.cache,
        key: first.key,
        ...(gap === undefined ? {} : { gap }),
        sources,
        evidenceLevel: 'model_inferred',
      });

    if (new Set(entries.map(scheduleSignature)).size > 1) {
      add('conflicting-schedules');
      continue;
    }

    const { initialExpiry, refresh } = first;

    if (refresh.completionDelaySeconds > refresh.intervalSeconds) {
      add('overlapping-refresh-unsupported');
      continue;
    }

    if (initialExpiry.state === 'absent' || refresh.ttl.state === 'absent') {
      add('absent-ttl');
      continue;
    }

    const e0 = BigInt(initialExpiry.seconds);
    if (e0 >= horizon) {
      continue;
    }

    const firstCompletion = BigInt(refresh.offsetSeconds) + BigInt(refresh.completionDelaySeconds);
    if (firstCompletion > e0) {
      add('cold-start-gap', {
        startSeconds: Number(e0),
        endSeconds: Number(minBigInt(firstCompletion, horizon)),
      });
      continue;
    }

    const interval = BigInt(refresh.intervalSeconds);
    const ttl = BigInt(refresh.ttl.seconds);
    const firstResetExpiry = firstCompletion + ttl;

    if (firstResetExpiry >= horizon) {
      continue;
    }

    if (ttl < interval) {
      const nextCompletion = firstCompletion + interval;
      add('recurring-gap', {
        startSeconds: Number(firstResetExpiry),
        endSeconds: Number(minBigInt(nextCompletion, horizon)),
      });
    }
  }

  return { unit: 'seconds', horizonSeconds, observations };
}
