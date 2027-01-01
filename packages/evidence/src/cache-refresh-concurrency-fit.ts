export type CacheRefreshConcurrencyFitCode =
  'within-capacity' | 'shortfall' | 'duration-missing' | 'unsafe-total';

interface Source {
  readonly file: string;
  readonly line?: number;
}

interface Pool {
  readonly id: string;
  readonly concurrency: number;
  readonly waveDurationSeconds: number | null;
}

interface Group {
  readonly id: string;
  readonly keyCount: number;
  readonly source: Source;
}

interface Window {
  readonly poolId: string;
  readonly id: string;
  readonly expiresInSeconds: number;
  readonly groups: readonly Group[];
}

export interface CacheRefreshConcurrencyFitGroup {
  readonly id: string;
  readonly keyCount: number;
  readonly file: string;
  readonly line?: number;
}

export interface CacheRefreshConcurrencyFitObservation {
  readonly code: CacheRefreshConcurrencyFitCode;
  readonly poolId: string;
  readonly windowId: string;
  readonly totalKeys?: number;
  readonly requiredWaves?: number;
  readonly availableWaves?: number;
  readonly shortfallKeys?: number;
  readonly groups: readonly CacheRefreshConcurrencyFitGroup[];
  readonly evidenceLevel: 'model_inferred';
}

export interface CacheRefreshConcurrencyFitResult {
  readonly unit: 'seconds';
  readonly observations: CacheRefreshConcurrencyFitObservation[];
}

const MAX_ENTRIES = 1000;
const MAX_IDENTITY_LENGTH = 128;
const MAX_FILE_LENGTH = 1024;
const IDENTITY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(): never {
  throw new Error('invalid normalized cache refresh concurrency fit input');
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validIdentity(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= MAX_IDENTITY_LENGTH && IDENTITY_PATTERN.test(value)
  );
}

function positiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function parseSource(value: unknown): Source {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'file' && key !== 'line'))
    fail();
  if (typeof value.file !== 'string' || value.file.length > MAX_FILE_LENGTH || !value.file.trim())
    fail();
  if (value.line !== undefined && (!Number.isSafeInteger(value.line) || (value.line as number) < 1))
    fail();
  return { file: value.file, ...(value.line === undefined ? {} : { line: value.line as number }) };
}

function parsePools(value: unknown): Pool[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) fail();
  const ids = new Set<string>();
  return value.map((entry) => {
    if (
      !isRecord(entry) ||
      Object.keys(entry).some(
        (key) => !['id', 'concurrency', 'waveDurationSeconds'].includes(key),
      ) ||
      !validIdentity(entry.id) ||
      !positiveSafeInteger(entry.concurrency) ||
      (entry.waveDurationSeconds !== null && !positiveSafeInteger(entry.waveDurationSeconds)) ||
      ids.has(entry.id)
    ) {
      fail();
    }
    ids.add(entry.id);
    return {
      id: entry.id,
      concurrency: entry.concurrency,
      waveDurationSeconds: entry.waveDurationSeconds,
    };
  });
}

function parseWindows(value: unknown): Window[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) fail();
  const ids = new Set<string>();
  return value.map((entry) => {
    if (
      !isRecord(entry) ||
      Object.keys(entry).some(
        (key) => !['poolId', 'id', 'expiresInSeconds', 'groups'].includes(key),
      ) ||
      !validIdentity(entry.poolId) ||
      !validIdentity(entry.id) ||
      !positiveSafeInteger(entry.expiresInSeconds) ||
      !Array.isArray(entry.groups) ||
      entry.groups.length === 0 ||
      entry.groups.length > MAX_ENTRIES
    ) {
      fail();
    }
    const identity = JSON.stringify([entry.poolId, entry.id]);
    if (ids.has(identity)) fail();
    ids.add(identity);
    const groupIds = new Set<string>();
    const groups = entry.groups.map((group) => {
      if (
        !isRecord(group) ||
        Object.keys(group).some((key) => !['id', 'keyCount', 'source'].includes(key)) ||
        !validIdentity(group.id) ||
        !positiveSafeInteger(group.keyCount) ||
        groupIds.has(group.id)
      ) {
        fail();
      }
      groupIds.add(group.id);
      return { id: group.id, keyCount: group.keyCount, source: parseSource(group.source) };
    });
    return {
      poolId: entry.poolId,
      id: entry.id,
      expiresInSeconds: entry.expiresInSeconds,
      groups,
    };
  });
}

/** Bounds explicit synchronized refresh groups against caller-declared pool capacity. */
export function compareCacheRefreshConcurrencyFit(
  input: unknown,
): CacheRefreshConcurrencyFitResult {
  if (!isRecord(input) || Object.keys(input).some((key) => key !== 'pools' && key !== 'windows')) {
    fail();
  }
  const pools = parsePools(input.pools);
  const windows = parseWindows(input.windows);
  const poolById = new Map(pools.map((pool) => [pool.id, pool]));
  for (const window of windows) if (!poolById.has(window.poolId)) fail();

  const observations = windows
    .sort((a, b) => compare(a.poolId, b.poolId) || compare(a.id, b.id))
    .map((window): CacheRefreshConcurrencyFitObservation => {
      const pool = poolById.get(window.poolId)!;
      const groups = [...window.groups]
        .sort((a, b) => compare(a.id, b.id))
        .map(({ id, keyCount, source }) => ({ id, keyCount, ...source }));
      const total = window.groups.reduce((sum, group) => sum + BigInt(group.keyCount), 0n);
      const base = {
        poolId: window.poolId,
        windowId: window.id,
        groups,
        evidenceLevel: 'model_inferred' as const,
      };
      if (total > MAX_SAFE) return { ...base, code: 'unsafe-total' };
      const totalKeys = Number(total);
      if (pool.waveDurationSeconds === null)
        return { ...base, code: 'duration-missing', totalKeys };

      const required = (total + BigInt(pool.concurrency) - 1n) / BigInt(pool.concurrency);
      const available = Math.floor(window.expiresInSeconds / pool.waveDurationSeconds);
      const capacity = BigInt(available) * BigInt(pool.concurrency);
      const shortfall = total > capacity ? total - capacity : 0n;
      return {
        ...base,
        code: shortfall > 0n ? 'shortfall' : 'within-capacity',
        totalKeys,
        requiredWaves: Number(required),
        availableWaves: available,
        shortfallKeys: Number(shortfall),
      };
    });
  return { unit: 'seconds', observations };
}
