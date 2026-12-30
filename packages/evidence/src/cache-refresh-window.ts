export type CacheRefreshTimeUnit = 'ms' | 's' | 'm' | 'h';

export type CacheRefreshWindowObservationCode =
  | 'positive-headroom'
  | 'refresh-reaches-boundary'
  | 'refresh-starts-after-expiry'
  | 'expiry-disabled'
  | 'timing-unavailable'
  | 'missing-expiry'
  | 'missing-schedule'
  | 'missing-duration'
  | 'conflicting-expiries'
  | 'conflicting-schedules'
  | 'conflicting-durations';

interface Source {
  readonly file: string;
  readonly line?: number;
}

type FiniteMs = { readonly state: 'finite'; readonly ms: bigint };
type ExpiryValue = FiniteMs | { readonly state: 'disabled' | 'unknown' };
type TimingValue = FiniteMs | { readonly state: 'unknown' };

interface ExpiryEntry {
  readonly environment: string;
  readonly resource: string;
  readonly value: ExpiryValue;
  readonly source: Source;
}

interface TimingEntry {
  readonly environment: string;
  readonly resource: string;
  readonly value: TimingValue;
  readonly source: Source;
}

export interface CacheRefreshSource {
  readonly role: 'expiry' | 'schedule' | 'duration';
  readonly file: string;
  readonly line?: number;
}

export interface CacheRefreshWindowObservation {
  readonly code: CacheRefreshWindowObservationCode;
  readonly environment: string;
  readonly resource: string;
  readonly expiryMs?: number;
  readonly refreshAfterMs?: number;
  readonly maxRefreshDurationMs?: number;
  readonly completionMs?: number;
  readonly headroomMs?: number;
  readonly sources: readonly CacheRefreshSource[];
  readonly evidenceLevel: 'model_inferred';
}

export interface CacheRefreshWindowResult {
  readonly unit: 'ms';
  readonly observations: CacheRefreshWindowObservation[];
}

const MAX_ENTRIES = 1000;
const MAX_IDENTITY_LENGTH = 128;
const MAX_FILE_LENGTH = 1024;
const IDENTITY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
const MAX_SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

const UNIT_TO_MS: Readonly<Record<CacheRefreshTimeUnit, bigint>> = {
  ms: 1n,
  s: 1_000n,
  m: 60_000n,
  h: 3_600_000n,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(): never {
  throw new Error('invalid normalized cache refresh window input');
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

function parseUnit(value: unknown): CacheRefreshTimeUnit {
  if (typeof value !== 'string' || !Object.prototype.hasOwnProperty.call(UNIT_TO_MS, value)) {
    fail();
  }
  return value as CacheRefreshTimeUnit;
}

function parseFiniteMs(value: unknown, unit: unknown): FiniteMs {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    fail();
  }
  const factor = UNIT_TO_MS[parseUnit(unit)];
  const ms = BigInt(value) * factor;
  if (ms > MAX_SAFE_INTEGER_BIGINT) {
    fail();
  }
  return { state: 'finite', ms };
}

function parseExpiry(value: unknown): ExpiryValue {
  if (!isRecord(value)) fail();
  const keys = Object.keys(value);
  if (value.state === 'finite' && keys.length === 3 && 'value' in value && 'unit' in value) {
    return parseFiniteMs(value.value, value.unit);
  }
  if ((value.state === 'disabled' || value.state === 'unknown') && keys.length === 1) {
    return { state: value.state };
  }
  return fail();
}

function parseTiming(value: unknown): TimingValue {
  if (!isRecord(value)) fail();
  const keys = Object.keys(value);
  if (value.state === 'finite' && keys.length === 3 && 'value' in value && 'unit' in value) {
    return parseFiniteMs(value.value, value.unit);
  }
  if (value.state === 'unknown' && keys.length === 1) {
    return { state: 'unknown' };
  }
  return fail();
}

function parseEntries<T>(
  value: unknown,
  field: string,
  parseValue: (raw: unknown) => T,
): { environment: string; resource: string; value: T; source: Source }[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) fail();
  return value.map((entry) => {
    if (
      !isRecord(entry) ||
      Object.keys(entry).some((key) => !['environment', 'resource', field, 'source'].includes(key))
    ) {
      fail();
    }
    if (!validIdentity(entry.environment) || !validIdentity(entry.resource)) fail();
    return {
      environment: entry.environment,
      resource: entry.resource,
      value: parseValue(entry[field]),
      source: parseSource(entry.source),
    };
  });
}

function groupKey(environment: string, resource: string): string {
  return JSON.stringify([environment, resource]);
}

function signature(value: ExpiryValue | TimingValue): string {
  return value.state === 'finite' ? `finite:${value.ms.toString()}` : value.state;
}

function safeNumber(value: bigint): number | undefined {
  return value <= MAX_SAFE_INTEGER_BIGINT ? Number(value) : undefined;
}

function appendToMap<T>(
  map: Map<string, T[]>,
  environment: string,
  resource: string,
  item: T,
): void {
  const id = groupKey(environment, resource);
  const existing = map.get(id);
  if (existing) {
    existing.push(item);
  } else {
    map.set(id, [item]);
  }
}

/**
 * Checks whether a caller-normalized ahead-of-expiry refresh schedule and maximum refresh
 * duration can fit inside a cache entry's explicit finite lifetime, keyed by environment and
 * resource. All finite durations are converted to exact integer milliseconds before comparison.
 */
export function reviewCacheRefreshWindow(input: unknown): CacheRefreshWindowResult {
  if (
    !isRecord(input) ||
    Object.keys(input).some(
      (key) => key !== 'expiries' && key !== 'schedules' && key !== 'durations',
    )
  ) {
    fail();
  }

  const expiries = new Map<string, ExpiryEntry[]>();
  const schedules = new Map<string, TimingEntry[]>();
  const durations = new Map<string, TimingEntry[]>();

  for (const item of parseEntries(input.expiries, 'expiry', parseExpiry)) {
    appendToMap(expiries, item.environment, item.resource, item);
  }
  for (const item of parseEntries(input.schedules, 'refreshAfter', parseTiming)) {
    appendToMap(schedules, item.environment, item.resource, item);
  }
  for (const item of parseEntries(input.durations, 'maxRefreshDuration', parseTiming)) {
    appendToMap(durations, item.environment, item.resource, item);
  }

  const ids = [...new Set([...expiries.keys(), ...schedules.keys(), ...durations.keys()])].sort(
    compare,
  );
  const observations: CacheRefreshWindowObservation[] = [];

  for (const id of ids) {
    const expiryList = expiries.get(id) ?? [];
    const scheduleList = schedules.get(id) ?? [];
    const durationList = durations.get(id) ?? [];
    const first = expiryList[0] ?? scheduleList[0] ?? durationList[0]!;
    const sources: CacheRefreshSource[] = [
      ...expiryList.map((item) => ({ role: 'expiry' as const, ...item.source })),
      ...scheduleList.map((item) => ({ role: 'schedule' as const, ...item.source })),
      ...durationList.map((item) => ({ role: 'duration' as const, ...item.source })),
    ].sort(
      (a, b) => compare(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || compare(a.role, b.role),
    );

    const add = (
      code: CacheRefreshWindowObservationCode,
      details: Partial<
        Pick<
          CacheRefreshWindowObservation,
          'expiryMs' | 'refreshAfterMs' | 'maxRefreshDurationMs' | 'completionMs' | 'headroomMs'
        >
      > = {},
    ) =>
      observations.push({
        code,
        environment: first.environment,
        resource: first.resource,
        ...details,
        sources,
        evidenceLevel: 'model_inferred',
      });

    if (new Set(expiryList.map((item) => signature(item.value))).size > 1) {
      add('conflicting-expiries');
      continue;
    }
    if (new Set(scheduleList.map((item) => signature(item.value))).size > 1) {
      add('conflicting-schedules');
      continue;
    }
    if (new Set(durationList.map((item) => signature(item.value))).size > 1) {
      add('conflicting-durations');
      continue;
    }
    if (expiryList.length === 0) {
      add('missing-expiry');
      continue;
    }
    if (scheduleList.length === 0) {
      add('missing-schedule');
      continue;
    }
    if (durationList.length === 0) {
      add('missing-duration');
      continue;
    }

    const expiryValue = expiryList[0]!.value;
    const scheduleValue = scheduleList[0]!.value;
    const durationValue = durationList[0]!.value;

    if (expiryValue.state === 'disabled') {
      add('expiry-disabled');
      continue;
    }
    if (
      expiryValue.state !== 'finite' ||
      scheduleValue.state !== 'finite' ||
      durationValue.state !== 'finite'
    ) {
      add('timing-unavailable');
      continue;
    }

    const expiryMs = expiryValue.ms;
    const refreshAfterMs = scheduleValue.ms;
    const maxRefreshDurationMs = durationValue.ms;
    const completionMs = refreshAfterMs + maxRefreshDurationMs;
    const safeCompletion = safeNumber(completionMs);
    const baseDetails = {
      expiryMs: Number(expiryMs),
      refreshAfterMs: Number(refreshAfterMs),
      maxRefreshDurationMs: Number(maxRefreshDurationMs),
      ...(safeCompletion === undefined ? {} : { completionMs: safeCompletion }),
    };

    if (refreshAfterMs > expiryMs) {
      add('refresh-starts-after-expiry', baseDetails);
    } else if (completionMs >= expiryMs) {
      add('refresh-reaches-boundary', baseDetails);
    } else {
      add('positive-headroom', {
        ...baseDetails,
        headroomMs: Number(expiryMs - completionMs),
      });
    }
  }

  return { unit: 'ms', observations };
}
