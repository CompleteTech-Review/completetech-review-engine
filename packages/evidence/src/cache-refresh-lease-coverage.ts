export type CacheRefreshLeaseFindingCode = 'ownership-gap' | 'coverage-unknown';
export type CacheRefreshLeaseSourceRole = 'lease' | 'refresh' | 'renewal';

export interface CacheRefreshLeaseSource {
  readonly role: CacheRefreshLeaseSourceRole;
  readonly file: string;
  readonly line?: number;
}

export interface CacheRefreshLeaseFinding {
  readonly code: CacheRefreshLeaseFindingCode;
  readonly pool: string;
  readonly firstGapSeconds?: number;
  readonly responsibleSource: CacheRefreshLeaseSource;
  readonly evidenceLevel: 'model_inferred';
}

export interface CacheRefreshLeaseCoverageResult {
  readonly unit: 'seconds';
  readonly findings: CacheRefreshLeaseFinding[];
}

interface Source {
  readonly file: string;
  readonly line?: number;
}

interface Pool {
  readonly id: string;
  readonly lease: { readonly state: 'finite'; readonly seconds: number } | { readonly state: 'unknown' };
  readonly refresh:
    | { readonly state: 'finite'; readonly seconds: number }
    | { readonly state: 'unbounded' | 'unknown' };
  readonly renewal:
    | { readonly state: 'none' }
    | { readonly state: 'unknown'; readonly source: Source }
    | {
        readonly state: 'guaranteed';
        readonly intervalSeconds: number;
        readonly maxRenewals: number;
        readonly source: Source;
      };
  readonly sources: { readonly lease: Source; readonly refresh: Source };
}

const MAX_POOLS = 1000;
const MAX_ID_LENGTH = 128;
const MAX_FILE_LENGTH = 1024;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(): never {
  throw new Error('invalid normalized cache refresh lease input');
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  return Object.keys(value).every((key) => expected.includes(key)) &&
    expected.every((key) => key in value);
}

function parseSeconds(value: unknown, allowZero = false): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < (allowZero ? 0 : 1)
  ) fail();
  return value;
}

function parseSource(value: unknown): Source {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'file' && key !== 'line')) fail();
  if (typeof value.file !== 'string' || !value.file.trim() || value.file.length > MAX_FILE_LENGTH) fail();
  if (value.line !== undefined && (!Number.isSafeInteger(value.line) || (value.line as number) < 1)) fail();
  return { file: value.file, ...(value.line === undefined ? {} : { line: value.line as number }) };
}

function parsePool(value: unknown): Pool {
  if (!isRecord(value) || !exactKeys(value, ['id', 'lease', 'refresh', 'renewal', 'sources'])) fail();
  if (typeof value.id !== 'string' || !ID_PATTERN.test(value.id) || value.id.length > MAX_ID_LENGTH) fail();
  if (!isRecord(value.lease) || !isRecord(value.refresh) || !isRecord(value.renewal) || !isRecord(value.sources)) fail();
  if (!exactKeys(value.sources, ['lease', 'refresh'])) fail();

  let lease: Pool['lease'];
  if (value.lease.state === 'finite' && exactKeys(value.lease, ['state', 'seconds'])) {
    lease = { state: 'finite', seconds: parseSeconds(value.lease.seconds) };
  } else if (value.lease.state === 'unknown' && exactKeys(value.lease, ['state'])) {
    lease = { state: 'unknown' };
  } else fail();

  let refresh: Pool['refresh'];
  if (value.refresh.state === 'finite' && exactKeys(value.refresh, ['state', 'seconds'])) {
    refresh = { state: 'finite', seconds: parseSeconds(value.refresh.seconds) };
  } else if ((value.refresh.state === 'unbounded' || value.refresh.state === 'unknown') && exactKeys(value.refresh, ['state'])) {
    refresh = { state: value.refresh.state };
  } else fail();

  let renewal: Pool['renewal'];
  if (value.renewal.state === 'none' && exactKeys(value.renewal, ['state'])) {
    renewal = { state: 'none' };
  } else if (value.renewal.state === 'unknown' && exactKeys(value.renewal, ['state', 'source'])) {
    renewal = { state: 'unknown', source: parseSource(value.renewal.source) };
  } else if (value.renewal.state === 'guaranteed' && exactKeys(value.renewal, ['state', 'intervalSeconds', 'maxRenewals', 'source'])) {
    renewal = {
      state: 'guaranteed',
      intervalSeconds: parseSeconds(value.renewal.intervalSeconds),
      maxRenewals: parseSeconds(value.renewal.maxRenewals, true),
      source: parseSource(value.renewal.source),
    };
  } else fail();

  return {
    id: value.id,
    lease,
    refresh,
    renewal,
    sources: { lease: parseSource(value.sources.lease), refresh: parseSource(value.sources.refresh) },
  };
}

/** Compares caller-normalized pool ownership leases to declared maximum refresh duration. */
export function reviewCacheRefreshLeaseCoverage(input: unknown): CacheRefreshLeaseCoverageResult {
  if (!isRecord(input) || !exactKeys(input, ['pools']) || !Array.isArray(input.pools) || input.pools.length > MAX_POOLS) fail();
  const pools = input.pools.map(parsePool);
  if (new Set(pools.map(({ id }) => id)).size !== pools.length) fail();

  const findings: CacheRefreshLeaseFinding[] = [];
  const add = (code: CacheRefreshLeaseFindingCode, pool: Pool, source: CacheRefreshLeaseSource, firstGapSeconds?: number) => {
    findings.push({ code, pool: pool.id, ...(firstGapSeconds === undefined ? {} : { firstGapSeconds }), responsibleSource: source, evidenceLevel: 'model_inferred' });
  };

  for (const pool of pools.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
    if (pool.lease.state === 'unknown') {
      add('coverage-unknown', pool, { role: 'lease', ...pool.sources.lease });
      continue;
    }
    if (pool.refresh.state === 'unknown') {
      add('coverage-unknown', pool, { role: 'refresh', ...pool.sources.refresh });
      continue;
    }
    if (pool.renewal.state === 'unknown') {
      add('coverage-unknown', pool, { role: 'renewal', ...pool.renewal.source });
      continue;
    }

    let coverageSeconds = pool.lease.seconds;
    let responsible: CacheRefreshLeaseSource = { role: 'lease', ...pool.sources.lease };
    if (pool.renewal.state === 'guaranteed') {
      if (pool.renewal.intervalSeconds >= pool.lease.seconds) {
        responsible = { role: 'renewal', ...pool.renewal.source };
      } else {
        const extension = pool.renewal.intervalSeconds * pool.renewal.maxRenewals;
        coverageSeconds += extension;
        if (!Number.isSafeInteger(coverageSeconds)) fail();
        if (pool.renewal.maxRenewals > 0) responsible = { role: 'renewal', ...pool.renewal.source };
      }
    }

    if (pool.refresh.state === 'unbounded' || pool.refresh.seconds >= coverageSeconds) {
      add('ownership-gap', pool, responsible, coverageSeconds);
    }
  }
  return { unit: 'seconds', findings };
}
