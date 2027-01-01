interface Source {
  readonly file: string;
  readonly line?: number;
}

interface Entry {
  readonly namespace: string;
  readonly key: string;
  readonly filledAtMs: number;
  readonly lifetime:
    { readonly state: 'finite'; readonly ms: number } | { readonly state: 'unknown' };
  readonly coordinatedInvalidation: boolean;
  readonly renewal: boolean;
  readonly source: Source;
}

interface Dependency {
  readonly parent: Pick<Entry, 'namespace' | 'key'>;
  readonly derived: Pick<Entry, 'namespace' | 'key'>;
  readonly source: Source;
}

export interface CacheEntryTtlInversionSource {
  readonly role: 'parent' | 'derived' | 'dependency';
  readonly namespace: string;
  readonly key: string;
  readonly file: string;
  readonly line?: number;
}

export interface CacheEntryTtlInversion {
  readonly namespace: string;
  readonly derivedKey: string;
  readonly derivedExpiresAtMs: number;
  readonly limitingInputs: readonly {
    readonly namespace: string;
    readonly key: string;
    readonly expiresAtMs: number;
  }[];
  readonly gapMs: number;
  readonly sources: readonly CacheEntryTtlInversionSource[];
  readonly evidenceLevel: 'model_inferred';
}

export interface CacheEntryTtlUnknownLifetime {
  readonly namespace: string;
  readonly key: string;
  readonly role: 'parent' | 'derived';
  readonly reason:
    'unknown-lifetime' | 'different-fill-time' | 'coordinated-invalidation' | 'renewal';
  readonly sources: readonly CacheEntryTtlInversionSource[];
  readonly evidenceLevel: 'model_inferred';
}

export interface CacheEntryTtlInversionResult {
  readonly unit: 'ms';
  readonly inversions: CacheEntryTtlInversion[];
  readonly unknownLifetimes: CacheEntryTtlUnknownLifetime[];
}

const MAX_ENTRIES = 1000;
const MAX_IDENTITY_LENGTH = 128;
const MAX_FILE_LENGTH = 1024;
const IDENTITY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(): never {
  throw new Error('invalid normalized cache entry ttl inversion input');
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
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'file' && key !== 'line'))
    fail();
  if (typeof value.file !== 'string' || !value.file.trim() || value.file.length > MAX_FILE_LENGTH)
    fail();
  if (value.line !== undefined && (!Number.isSafeInteger(value.line) || (value.line as number) < 1))
    fail();
  return { file: value.file, ...(value.line === undefined ? {} : { line: value.line as number }) };
}

function parseTime(value: unknown, positive: boolean): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (positive ? 1 : 0))
    fail();
  return value;
}

function parseEntry(value: unknown): Entry {
  if (
    !isRecord(value) ||
    Object.keys(value).some(
      (key) =>
        ![
          'namespace',
          'key',
          'filledAtMs',
          'lifetime',
          'coordinatedInvalidation',
          'renewal',
          'source',
        ].includes(key),
    )
  )
    fail();
  if (!validIdentity(value.namespace) || !validIdentity(value.key)) fail();
  if (typeof value.coordinatedInvalidation !== 'boolean' || typeof value.renewal !== 'boolean')
    fail();
  if (!isRecord(value.lifetime)) fail();
  let lifetime: Entry['lifetime'];
  if (value.lifetime.state === 'unknown' && Object.keys(value.lifetime).length === 1)
    lifetime = { state: 'unknown' };
  else if (
    value.lifetime.state === 'finite' &&
    Object.keys(value.lifetime).length === 2 &&
    'ms' in value.lifetime
  ) {
    const ms = parseTime(value.lifetime.ms, true);
    if (!Number.isSafeInteger((value.filledAtMs as number) + ms)) fail();
    lifetime = { state: 'finite', ms };
  } else fail();
  return {
    namespace: value.namespace,
    key: value.key,
    filledAtMs: parseTime(value.filledAtMs, false),
    lifetime,
    coordinatedInvalidation: value.coordinatedInvalidation,
    renewal: value.renewal,
    source: parseSource(value.source),
  };
}

function identity(namespace: string, key: string): string {
  return JSON.stringify([namespace, key]);
}
function source(
  role: CacheEntryTtlInversionSource['role'],
  entry: Pick<Entry, 'namespace' | 'key' | 'source'>,
): CacheEntryTtlInversionSource {
  return { role, namespace: entry.namespace, key: entry.key, ...entry.source };
}
function sortSources(sources: CacheEntryTtlInversionSource[]): CacheEntryTtlInversionSource[] {
  return sources.sort(
    (a, b) =>
      compare(a.namespace, b.namespace) ||
      compare(a.key, b.key) ||
      compare(a.file, b.file) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      compare(a.role, b.role),
  );
}

/** Compares caller-confirmed dependency edges with exact finite lifetimes and common fill times. */
export function reviewCacheEntryTtlInversion(input: unknown): CacheEntryTtlInversionResult {
  if (
    !isRecord(input) ||
    Object.keys(input).some((key) => key !== 'entries' && key !== 'dependencies')
  )
    fail();
  if (
    !Array.isArray(input.entries) ||
    input.entries.length > MAX_ENTRIES ||
    !Array.isArray(input.dependencies) ||
    input.dependencies.length > MAX_ENTRIES
  )
    fail();
  const entries = new Map<string, Entry>();
  for (const raw of input.entries) {
    const entry = parseEntry(raw);
    const id = identity(entry.namespace, entry.key);
    if (entries.has(id)) fail();
    entries.set(id, entry);
  }
  const dependencies: Dependency[] = input.dependencies.map((raw: unknown) => {
    if (
      !isRecord(raw) ||
      Object.keys(raw).some((key) => !['parent', 'derived', 'confirmed', 'source'].includes(key)) ||
      raw.confirmed !== true
    )
      fail();
    const parseRef = (ref: unknown): Pick<Entry, 'namespace' | 'key'> => {
      if (
        !isRecord(ref) ||
        Object.keys(ref).some((key) => key !== 'namespace' && key !== 'key') ||
        !validIdentity(ref.namespace) ||
        !validIdentity(ref.key)
      )
        fail();
      return { namespace: ref.namespace, key: ref.key };
    };
    const parent = parseRef(raw.parent);
    const derived = parseRef(raw.derived);
    if (
      identity(parent.namespace, parent.key) === identity(derived.namespace, derived.key) ||
      !entries.has(identity(parent.namespace, parent.key)) ||
      !entries.has(identity(derived.namespace, derived.key))
    )
      fail();
    return { parent, derived, source: parseSource(raw.source) };
  });

  const inversions: CacheEntryTtlInversion[] = [];
  const unknownLifetimes: CacheEntryTtlUnknownLifetime[] = [];
  const byDerived = new Map<string, Dependency[]>();
  for (const dependency of dependencies) {
    const id = identity(dependency.derived.namespace, dependency.derived.key);
    byDerived.set(id, [...(byDerived.get(id) ?? []), dependency]);
  }
  for (const related of byDerived.values()) {
    const derived = entries.get(identity(related[0]!.derived.namespace, related[0]!.derived.key))!;
    const parents = related.map((edge) => ({
      edge,
      entry: entries.get(identity(edge.parent.namespace, edge.parent.key))!,
    }));
    const allSources = sortSources([
      source('derived', derived),
      ...parents.flatMap(({ edge, entry }) => [
        source('parent', entry),
        { role: 'dependency' as const, namespace: entry.namespace, key: entry.key, ...edge.source },
      ]),
    ]);
    const issues = parents
      .map(({ edge, entry }) => {
        const reason: CacheEntryTtlUnknownLifetime['reason'] | undefined =
          entry.coordinatedInvalidation || derived.coordinatedInvalidation
            ? 'coordinated-invalidation'
            : entry.renewal || derived.renewal
              ? 'renewal'
              : entry.filledAtMs !== derived.filledAtMs
                ? 'different-fill-time'
                : entry.lifetime.state === 'unknown' || derived.lifetime.state === 'unknown'
                  ? 'unknown-lifetime'
                  : undefined;
        return { entry, edge, reason };
      })
      .filter(
        (item): item is typeof item & { reason: NonNullable<typeof item.reason> } =>
          item.reason !== undefined,
      );
    if (issues.length > 0) {
      for (const issue of issues) {
        const affected = issue.entry.lifetime.state === 'unknown' ? issue.entry : derived;
        unknownLifetimes.push({
          namespace: affected.namespace,
          key: affected.key,
          role: affected === derived ? 'derived' : 'parent',
          reason: issue.reason,
          sources: allSources,
          evidenceLevel: 'model_inferred',
        });
      }
      continue;
    }
    const derivedExpiry =
      derived.filledAtMs +
      (derived.lifetime as { readonly state: 'finite'; readonly ms: number }).ms;
    const parentExpiries = parents.map(({ entry }) => ({
      namespace: entry.namespace,
      key: entry.key,
      expiresAtMs:
        entry.filledAtMs + (entry.lifetime as { readonly state: 'finite'; readonly ms: number }).ms,
    }));
    const earliest = Math.min(...parentExpiries.map((item) => item.expiresAtMs));
    if (derivedExpiry <= earliest) continue;
    const limitingInputs = parentExpiries
      .filter((item) => item.expiresAtMs === earliest)
      .sort((a, b) => compare(a.namespace, b.namespace) || compare(a.key, b.key));
    inversions.push({
      namespace: derived.namespace,
      derivedKey: derived.key,
      derivedExpiresAtMs: derivedExpiry,
      limitingInputs,
      gapMs: derivedExpiry - earliest,
      sources: allSources,
      evidenceLevel: 'model_inferred',
    });
  }
  inversions.sort(
    (a, b) =>
      compare(a.namespace, b.namespace) ||
      compare(a.derivedKey, b.derivedKey) ||
      a.limitingInputs[0]!.expiresAtMs - b.limitingInputs[0]!.expiresAtMs,
  );
  unknownLifetimes.sort(
    (a, b) =>
      compare(a.namespace, b.namespace) || compare(a.key, b.key) || compare(a.reason, b.reason),
  );
  return { unit: 'ms', inversions, unknownLifetimes };
}
