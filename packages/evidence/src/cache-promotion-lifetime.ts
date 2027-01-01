export type CachePromotionTimeUnit = 'ms' | 's' | 'm' | 'h';

export type CachePromotionObservationCode =
  | 'freshness-extended'
  | 'freshness-preserved'
  | 'promoted-after-source-expiry'
  | 'timing-unavailable';

export interface CachePromotionSource {
  readonly file: string;
  readonly line?: number;
}

export interface CachePromotionLifetimeObservation {
  readonly code: CachePromotionObservationCode;
  readonly routeId: string;
  readonly key: string;
  readonly sourceDeadlineMs?: number;
  readonly destinationDeadlineMs?: number;
  readonly excessMs?: number;
  readonly sources: readonly CachePromotionSource[];
  readonly evidenceLevel: 'model_inferred';
}

export interface CachePromotionLifetimeResult {
  readonly unit: 'ms';
  readonly observations: CachePromotionLifetimeObservation[];
}

type Finite = { readonly state: 'finite'; readonly ms: bigint };
type Time = Finite | { readonly state: 'unknown' };
type Lifetime = Finite | { readonly state: 'unknown' };
type Policy =
  | { readonly kind: 'inherit-remaining-lifetime' }
  | {
      readonly kind: 'fresh-duration';
      readonly duration: Time;
    };
interface ParsedRoute {
  routeId: string;
  key: string;
  insertionOffset: Time;
  promotionOffset: Time;
  sourceLifetime: Lifetime;
  destinationPolicy: Policy;
  source: CachePromotionSource;
}

const MAX_ROUTES = 1000;
const MAX_IDENTITY_LENGTH = 128;
const MAX_FILE_LENGTH = 1024;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const IDENTITY = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
const UNIT_MS: Readonly<Record<CachePromotionTimeUnit, bigint>> = {
  ms: 1n,
  s: 1_000n,
  m: 60_000n,
  h: 3_600_000n,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(): never {
  throw new Error('invalid normalized cache promotion lifetime input');
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function identity(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_IDENTITY_LENGTH && IDENTITY.test(value);
}

function parseTime(value: unknown): Time {
  if (!isRecord(value)) return fail();
  if (value.state === 'unknown' && Object.keys(value).length === 1) return { state: 'unknown' };
  if (
    value.state !== 'finite' ||
    Object.keys(value).length !== 3 ||
    !('value' in value) ||
    !('unit' in value)
  )
    return fail();
  if (typeof value.value !== 'number' || !Number.isSafeInteger(value.value) || value.value < 0)
    return fail();
  if (typeof value.unit !== 'string' || !Object.prototype.hasOwnProperty.call(UNIT_MS, value.unit))
    return fail();
  const ms = BigInt(value.value) * UNIT_MS[value.unit as CachePromotionTimeUnit];
  if (ms > MAX_SAFE) return fail();
  return { state: 'finite', ms };
}

function parseLifetime(value: unknown): Lifetime {
  if (!isRecord(value)) return fail();
  if (value.state === 'unknown' && Object.keys(value).length === 1) return { state: 'unknown' };
  return parseTime(value);
}

function parseSource(value: unknown): CachePromotionSource {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'file' && key !== 'line'))
    return fail();
  if (typeof value.file !== 'string' || !value.file.trim() || value.file.length > MAX_FILE_LENGTH)
    return fail();
  if (value.line !== undefined && (!Number.isSafeInteger(value.line) || (value.line as number) < 1))
    return fail();
  return { file: value.file, ...(value.line === undefined ? {} : { line: value.line as number }) };
}

function parseRoute(value: unknown): ParsedRoute {
  const fields = [
    'routeId',
    'key',
    'insertionOffset',
    'promotionOffset',
    'sourceLifetime',
    'destinationPolicy',
    'source',
  ];
  if (
    !isRecord(value) ||
    Object.keys(value).some((field) => !fields.includes(field)) ||
    fields.some((field) => !(field in value))
  )
    return fail();
  if (!identity(value.routeId) || !identity(value.key)) return fail();
  const rawPolicy = value.destinationPolicy;
  if (!isRecord(rawPolicy)) return fail();
  let destinationPolicy: Policy;
  if (rawPolicy.kind === 'inherit-remaining-lifetime' && Object.keys(rawPolicy).length === 1) {
    destinationPolicy = { kind: 'inherit-remaining-lifetime' };
  } else if (
    rawPolicy.kind === 'fresh-duration' &&
    Object.keys(rawPolicy).length === 2 &&
    'duration' in rawPolicy
  ) {
    destinationPolicy = { kind: 'fresh-duration', duration: parseTime(rawPolicy.duration) };
  } else return fail();
  return {
    routeId: value.routeId,
    key: value.key,
    insertionOffset: parseTime(value.insertionOffset),
    promotionOffset: parseTime(value.promotionOffset),
    sourceLifetime: parseLifetime(value.sourceLifetime),
    destinationPolicy,
    source: parseSource(value.source),
  };
}

function asSafeNumber(value: bigint): number | undefined {
  return value <= MAX_SAFE ? Number(value) : undefined;
}

/** Compare destination expiry with source freshness for caller-normalized related cache tiers. */
export function reviewCachePromotionLifetime(input: unknown): CachePromotionLifetimeResult {
  if (!isRecord(input) || Object.keys(input).some((key) => key !== 'routes')) return fail();
  if (!Array.isArray(input.routes) || input.routes.length > MAX_ROUTES) return fail();
  const routes = input.routes
    .map(parseRoute)
    .sort((a, b) => compare(a.routeId, b.routeId) || compare(a.key, b.key));
  const observations = routes.map((route): CachePromotionLifetimeObservation => {
    const sources = [route.source];
    const base = {
      routeId: route.routeId,
      key: route.key,
      sources,
      evidenceLevel: 'model_inferred' as const,
    };
    if (
      route.insertionOffset.state !== 'finite' ||
      route.promotionOffset.state !== 'finite' ||
      route.sourceLifetime.state !== 'finite' ||
      (route.destinationPolicy.kind === 'fresh-duration' &&
        route.destinationPolicy.duration.state !== 'finite')
    ) {
      return { ...base, code: 'timing-unavailable' };
    }
    const sourceDeadline = route.insertionOffset.ms + route.sourceLifetime.ms;
    const promotion = route.promotionOffset.ms;
    const destinationDeadline =
      route.destinationPolicy.kind === 'inherit-remaining-lifetime'
        ? promotion + (sourceDeadline > promotion ? sourceDeadline - promotion : 0n)
        : promotion +
          (route.destinationPolicy.duration.state === 'finite'
            ? route.destinationPolicy.duration.ms
            : fail());
    if (sourceDeadline > MAX_SAFE || destinationDeadline > MAX_SAFE) return fail();
    const excess = destinationDeadline > sourceDeadline ? destinationDeadline - sourceDeadline : 0n;
    const details = {
      sourceDeadlineMs: asSafeNumber(sourceDeadline)!,
      destinationDeadlineMs: asSafeNumber(destinationDeadline)!,
      excessMs: asSafeNumber(excess)!,
    };
    if (promotion > sourceDeadline)
      return { ...base, ...details, code: 'promoted-after-source-expiry' };
    return {
      ...base,
      ...details,
      code: excess > 0n ? 'freshness-extended' : 'freshness-preserved',
    };
  });
  return { unit: 'ms', observations };
}
