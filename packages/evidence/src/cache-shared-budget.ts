type Limit =
  { readonly state: 'known'; readonly bytes: unknown } | { readonly state: 'unset' | 'unknown' };
type Source = { readonly file: string; readonly line?: number };
type Member = { readonly resource: string; readonly maximum?: Limit; readonly source: Source };
type Pool = {
  readonly environment: string;
  readonly pool: string;
  readonly budget: Limit;
  readonly source: Source;
  readonly members: readonly Member[];
};
type Code =
  | 'exact-budget'
  | 'overcommitted-pool'
  | 'incomplete-membership'
  | 'duplicate-resource-assignment'
  | 'unknown-total';

export interface CacheSharedBudgetObservation {
  readonly code: Code;
  readonly environment: string;
  readonly pool: string;
  readonly totalBytes?: number;
  readonly budgetBytes?: number;
  readonly reason?: 'arithmetic-overflow' | 'unknown-limit' | 'invalid-limit' | 'invalid-budget';
  readonly members: readonly {
    readonly resource: string;
    readonly file: string;
    readonly line?: number;
  }[];
  readonly evidenceLevel: 'model_inferred';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function fail(): never {
  throw new Error('invalid normalized shared cache budget input');
}
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function identity(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= 128 && /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value)
  );
}
function source(value: unknown): Source {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'file' && key !== 'line'))
    fail();
  if (typeof value.file !== 'string' || !value.file.trim() || value.file.length > 1024) fail();
  if (value.line !== undefined && (!Number.isSafeInteger(value.line) || (value.line as number) < 1))
    fail();
  return { file: value.file, ...(value.line === undefined ? {} : { line: value.line as number }) };
}
function limit(value: unknown): Limit | undefined {
  if (!isRecord(value)) return undefined;
  if (value.state === 'known' && Object.keys(value).length === 2 && 'bytes' in value)
    return { state: 'known', bytes: value.bytes };
  if ((value.state === 'unset' || value.state === 'unknown') && Object.keys(value).length === 1)
    return { state: value.state };
  return undefined;
}
function parsePool(value: unknown): Pool {
  if (
    !isRecord(value) ||
    Object.keys(value).some(
      (key) => !['environment', 'pool', 'budget', 'source', 'members'].includes(key),
    )
  )
    fail();
  if (!identity(value.environment) || !identity(value.pool)) fail();
  const budget = limit(value.budget);
  if (!budget || !Array.isArray(value.members) || value.members.length > 1000) fail();
  const members = value.members.map((entry): Member => {
    if (
      !isRecord(entry) ||
      Object.keys(entry).some((key) => !['resource', 'maximum', 'source'].includes(key))
    )
      fail();
    if (!identity(entry.resource)) fail();
    const memberSource = source(entry.source);
    if (!('maximum' in entry)) return { resource: entry.resource, source: memberSource };
    const maximum = limit(entry.maximum);
    if (!maximum) fail();
    return { resource: entry.resource, maximum, source: memberSource };
  });
  return {
    environment: value.environment,
    pool: value.pool,
    budget,
    source: source(value.source),
    members,
  };
}
function knownBytes(value: Limit): number | undefined {
  if (
    value.state !== 'known' ||
    typeof value.bytes !== 'number' ||
    !Number.isSafeInteger(value.bytes) ||
    value.bytes < 0
  )
    return undefined;
  return value.bytes;
}
function poolKey(pool: Pick<Pool, 'environment' | 'pool'>): string {
  return JSON.stringify([pool.environment, pool.pool]);
}

/** Compares complete caller-normalized cache membership against an explicit shared byte budget. */
export function reviewCacheSharedBudget(input: unknown): {
  observations: CacheSharedBudgetObservation[];
} {
  if (
    !isRecord(input) ||
    Object.keys(input).some((key) => key !== 'pools') ||
    !Array.isArray(input.pools) ||
    input.pools.length > 1000
  )
    fail();
  const pools = input.pools
    .map(parsePool)
    .sort((a, b) => compare(a.environment, b.environment) || compare(a.pool, b.pool));
  const seenPools = new Set<string>();
  const assignments = new Set<string>();
  const observations: CacheSharedBudgetObservation[] = [];
  for (const item of pools) {
    const id = poolKey(item);
    if (seenPools.has(id)) fail();
    seenPools.add(id);
    const members = [...item.members].sort(
      (a, b) =>
        compare(a.resource, b.resource) ||
        compare(a.source.file, b.source.file) ||
        (a.source.line ?? 0) - (b.source.line ?? 0),
    );
    const locations = members.map(({ resource, source: itemSource }) => ({
      resource,
      ...itemSource,
    }));
    const add = (code: Code, details: Partial<CacheSharedBudgetObservation> = {}) =>
      observations.push({
        code,
        environment: item.environment,
        pool: item.pool,
        members: locations,
        evidenceLevel: 'model_inferred',
        ...details,
      });
    if (members.some((member) => member.maximum === undefined)) {
      add('incomplete-membership');
      continue;
    }
    if (
      members.some((member) =>
        assignments.has(JSON.stringify([item.environment, member.resource])),
      ) ||
      new Set(members.map((member) => member.resource)).size !== members.length
    ) {
      add('duplicate-resource-assignment');
      continue;
    }
    for (const member of members)
      assignments.add(JSON.stringify([item.environment, member.resource]));
    const budget = knownBytes(item.budget);
    if (budget === undefined) {
      add('unknown-total', {
        reason: item.budget.state === 'known' ? 'invalid-budget' : 'unknown-limit',
      });
      continue;
    }
    let total = 0;
    let unknown = false;
    let overflow = false;
    for (const member of members) {
      const bytes = knownBytes(member.maximum!);
      if (bytes === undefined) {
        unknown = true;
        break;
      }
      if (total > Number.MAX_SAFE_INTEGER - bytes) {
        overflow = true;
        break;
      }
      total += bytes;
    }
    if (overflow) add('unknown-total', { reason: 'arithmetic-overflow', budgetBytes: budget });
    else if (unknown)
      add('unknown-total', {
        reason: members.some((member) => member.maximum!.state === 'known')
          ? 'invalid-limit'
          : 'unknown-limit',
        budgetBytes: budget,
      });
    else if (total > budget) add('overcommitted-pool', { totalBytes: total, budgetBytes: budget });
    else add('exact-budget', { totalBytes: total, budgetBytes: budget });
  }
  return { observations };
}
