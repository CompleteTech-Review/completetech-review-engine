type BoundState = 'known' | 'unset' | 'unknown';
type ProducerState = 'known' | 'unknown' | 'dynamic';
type AccountingConvention = 'encoded-entry' | 'encoded-entry-plus-overhead';
type Code = 'at-limit' | 'exceeded-limit' | 'unresolved';
type Reason =
  | 'missing-ceiling'
  | 'ambiguous-ceiling'
  | 'missing-producer-bound'
  | 'unknown-ceiling'
  | 'unknown-producer-bound'
  | 'dynamic-encoding'
  | 'incompatible-unit'
  | 'incompatible-accounting'
  | 'arithmetic-overflow';

interface Source {
  readonly file: string;
  readonly line?: number;
}
interface Identity {
  readonly environment: string;
  readonly namespace: string;
  readonly cache: string;
}
interface Ceiling extends Identity {
  readonly bound: { readonly state: BoundState; readonly bytes?: unknown };
  readonly unit: string;
  readonly accounting: AccountingConvention;
  readonly overheadBytes?: unknown;
  readonly source: Source;
}
interface Producer extends Identity {
  readonly producer: string;
  readonly configuration: string;
  readonly maximumEncodedBytes: {
    readonly state: ProducerState;
    readonly bytes?: unknown;
  };
  readonly unit: string;
  readonly accounting: AccountingConvention;
  readonly overheadBytes?: unknown;
  readonly source: Source;
}

export interface CacheEntrySizeObservation {
  readonly code: Code;
  readonly reason?: Reason;
  readonly environment: string;
  readonly namespace: string;
  readonly cache: string;
  readonly producer: string;
  readonly configuration: string;
  readonly producerMaximumBytes?: number;
  readonly ceilingBytes?: number;
  readonly producerTotalBytes?: number;
  readonly ceilingTotalBytes?: number;
  readonly sources: readonly {
    readonly role: 'ceiling' | 'producer';
    readonly file: string;
    readonly line?: number;
  }[];
  readonly evidenceLevel: 'model_inferred';
}

const MAX_ENTRIES = 1000;
const IDENTITY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function fail(): never {
  throw new Error('invalid normalized cache entry size input');
}
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function validIdentity(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128 && IDENTITY_PATTERN.test(value);
}
function parseSource(value: unknown): Source {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'file' && key !== 'line'))
    fail();
  if (typeof value.file !== 'string' || !value.file.trim() || value.file.length > 1024) fail();
  if (value.line !== undefined && (!Number.isSafeInteger(value.line) || (value.line as number) < 1))
    fail();
  return { file: value.file, ...(value.line === undefined ? {} : { line: value.line as number }) };
}
function parseAccounting(value: unknown): AccountingConvention {
  if (value !== 'encoded-entry' && value !== 'encoded-entry-plus-overhead') fail();
  return value;
}
function parseCommon(entry: Record<string, unknown>): Identity {
  if (
    !validIdentity(entry.environment) ||
    !validIdentity(entry.namespace) ||
    !validIdentity(entry.cache)
  )
    fail();
  return { environment: entry.environment, namespace: entry.namespace, cache: entry.cache };
}
function parseCeilings(value: unknown): Ceiling[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) fail();
  return value.map((entry) => {
    if (
      !isRecord(entry) ||
      Object.keys(entry).some(
        (key) =>
          ![
            'environment',
            'namespace',
            'cache',
            'bound',
            'unit',
            'accounting',
            'overheadBytes',
            'source',
          ].includes(key),
      )
    )
      fail();
    if (!isRecord(entry.bound)) fail();
    const boundKeys = Object.keys(entry.bound);
    if (entry.bound.state === 'known' && boundKeys.length === 2 && 'bytes' in entry.bound) {
      // Numeric validity is handled during comparison to preserve unresolved arithmetic outcomes.
    } else if (
      (entry.bound.state === 'unset' || entry.bound.state === 'unknown') &&
      boundKeys.length === 1
    ) {
      // Valid unresolved state.
    } else fail();
    if (typeof entry.unit !== 'string' || !entry.unit || entry.unit.length > 32) fail();
    return {
      ...parseCommon(entry),
      bound: entry.bound as Ceiling['bound'],
      unit: entry.unit,
      accounting: parseAccounting(entry.accounting),
      ...(Object.hasOwn(entry, 'overheadBytes') ? { overheadBytes: entry.overheadBytes } : {}),
      source: parseSource(entry.source),
    };
  });
}
function parseProducers(value: unknown): Producer[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) fail();
  return value.map((entry) => {
    if (
      !isRecord(entry) ||
      Object.keys(entry).some(
        (key) =>
          ![
            'environment',
            'namespace',
            'cache',
            'producer',
            'configuration',
            'maximumEncodedBytes',
            'unit',
            'accounting',
            'overheadBytes',
            'source',
          ].includes(key),
      )
    )
      fail();
    if (!validIdentity(entry.producer) || !validIdentity(entry.configuration)) fail();
    if (!isRecord(entry.maximumEncodedBytes)) fail();
    const boundKeys = Object.keys(entry.maximumEncodedBytes);
    if (
      entry.maximumEncodedBytes.state === 'known' &&
      boundKeys.length === 2 &&
      'bytes' in entry.maximumEncodedBytes
    ) {
      // Numeric validity is handled during comparison to preserve unresolved arithmetic outcomes.
    } else if (
      (entry.maximumEncodedBytes.state === 'unknown' ||
        entry.maximumEncodedBytes.state === 'dynamic') &&
      boundKeys.length === 1
    ) {
      // Valid unresolved state.
    } else fail();
    if (typeof entry.unit !== 'string' || !entry.unit || entry.unit.length > 32) fail();
    return {
      ...parseCommon(entry),
      producer: entry.producer,
      configuration: entry.configuration,
      maximumEncodedBytes: entry.maximumEncodedBytes as Producer['maximumEncodedBytes'],
      unit: entry.unit,
      accounting: parseAccounting(entry.accounting),
      ...(Object.hasOwn(entry, 'overheadBytes') ? { overheadBytes: entry.overheadBytes } : {}),
      source: parseSource(entry.source),
    };
  });
}
function identityKey(item: Identity): string {
  return JSON.stringify([item.environment, item.namespace, item.cache]);
}
function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
function total(bound: unknown, overhead: unknown): number | undefined {
  const bytes = numberOrUndefined(bound);
  const extra = overhead === undefined ? 0 : numberOrUndefined(overhead);
  if (bytes === undefined || extra === undefined || !Number.isSafeInteger(bytes + extra))
    return undefined;
  return bytes + extra;
}

/** Compares normalized producer encoded-entry maxima to scoped per-item cache ceilings. */
export function reviewCacheEntrySizeCoverage(input: unknown): {
  observations: CacheEntrySizeObservation[];
} {
  if (
    !isRecord(input) ||
    Object.keys(input).some((key) => key !== 'ceilings' && key !== 'producers')
  )
    fail();
  const ceilings = parseCeilings(input.ceilings);
  const producers = parseProducers(input.producers);
  const byIdentity = new Map<string, Ceiling[]>();
  for (const ceiling of ceilings) {
    const key = identityKey(ceiling);
    byIdentity.set(key, [...(byIdentity.get(key) ?? []), ceiling]);
  }
  const observations: CacheEntrySizeObservation[] = [];
  const ordered = [...producers].sort(
    (a, b) =>
      compare(identityKey(a), identityKey(b)) ||
      compare(a.producer, b.producer) ||
      compare(a.configuration, b.configuration) ||
      compare(a.source.file, b.source.file) ||
      (a.source.line ?? 0) - (b.source.line ?? 0),
  );
  for (const producer of ordered) {
    const matches = byIdentity.get(identityKey(producer)) ?? [];
    const ceiling = matches.length === 1 ? matches[0] : undefined;
    const sources = [
      ...(ceiling
        ? [{ role: 'ceiling' as const, ...ceiling.source }]
        : matches.map((item) => ({ role: 'ceiling' as const, ...item.source }))),
      { role: 'producer' as const, ...producer.source },
    ].sort(
      (a, b) => compare(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || compare(a.role, b.role),
    );
    const base = {
      environment: producer.environment,
      namespace: producer.namespace,
      cache: producer.cache,
      producer: producer.producer,
      configuration: producer.configuration,
      sources,
      evidenceLevel: 'model_inferred' as const,
    };
    const unresolved = (reason: Reason) =>
      observations.push({ ...base, code: 'unresolved', reason });
    if (!ceiling) {
      unresolved(matches.length ? 'ambiguous-ceiling' : 'missing-ceiling');
      continue;
    }
    if (producer.unit !== 'bytes' || ceiling.unit !== 'bytes') {
      unresolved('incompatible-unit');
      continue;
    }
    if (producer.accounting !== ceiling.accounting) {
      unresolved('incompatible-accounting');
      continue;
    }
    if (producer.maximumEncodedBytes.state === 'dynamic') {
      unresolved('dynamic-encoding');
      continue;
    }
    if (producer.maximumEncodedBytes.state === 'unknown') {
      unresolved('unknown-producer-bound');
      continue;
    }
    if (ceiling.bound.state === 'unset') {
      unresolved('missing-ceiling');
      continue;
    }
    if (ceiling.bound.state === 'unknown') {
      unresolved('unknown-ceiling');
      continue;
    }
    const producerBytes = numberOrUndefined(producer.maximumEncodedBytes.bytes);
    const ceilingBytes = numberOrUndefined(ceiling.bound.bytes);
    if (producerBytes === undefined) {
      unresolved('unknown-producer-bound');
      continue;
    }
    if (ceilingBytes === undefined) {
      unresolved('unknown-ceiling');
      continue;
    }
    const producerTotal = total(producerBytes, producer.overheadBytes);
    const ceilingTotal = total(ceilingBytes, ceiling.overheadBytes);
    if (producerTotal === undefined || ceilingTotal === undefined) {
      unresolved('arithmetic-overflow');
      continue;
    }
    if (producerTotal === ceilingTotal) {
      observations.push({
        ...base,
        code: 'at-limit',
        producerMaximumBytes: producerBytes,
        ceilingBytes,
        producerTotalBytes: producerTotal,
        ceilingTotalBytes: ceilingTotal,
      });
    } else if (producerTotal > ceilingTotal) {
      observations.push({
        ...base,
        code: 'exceeded-limit',
        producerMaximumBytes: producerBytes,
        ceilingBytes,
        producerTotalBytes: producerTotal,
        ceilingTotalBytes: ceilingTotal,
      });
    }
  }
  return { observations };
}
