/** Offline comparison of minimum resident cache working sets with usable byte capacity. */
export const CACHE_WORKING_SET_FIT_VERSION = '1.0.0';

const MAX_ENTRIES = 1000;
const MAX_ID_LENGTH = 128;

type KnownBytes = { readonly state: 'known'; readonly bytes: number };
type UnresolvedBytes = { readonly state: 'unknown' | 'unset' };

export interface CacheWorkingSetFamily {
  readonly scope: string;
  readonly cache: string;
  readonly family: string;
  readonly minimumResidentCount: number;
  readonly minimumEntryBytes: KnownBytes | UnresolvedBytes;
}

export interface CacheWorkingSetSnapshot {
  readonly complete: boolean;
  /** True only when the caller has established that key populations are disjoint. */
  readonly disjoint: boolean;
  readonly families: readonly CacheWorkingSetFamily[];
}

export interface CacheWorkingSetBudget {
  readonly scope: string;
  readonly cache: string;
  readonly usableCapacity: KnownBytes | UnresolvedBytes;
}

export interface CompareCacheWorkingSetFitInput {
  readonly base: CacheWorkingSetSnapshot;
  readonly head: CacheWorkingSetSnapshot;
  readonly budgets: {
    readonly base: readonly CacheWorkingSetBudget[];
    readonly head: readonly CacheWorkingSetBudget[];
  };
}

export interface CacheWorkingSetContribution {
  readonly family: string;
  readonly minimumResidentCount: number;
  readonly minimumEntryBytes: number;
  /** Decimal integer string to preserve exact large products. */
  readonly requiredBytes: string;
}

export interface CacheWorkingSetObservation {
  readonly scope: string;
  readonly cache: string;
  readonly code: 'within-capacity' | 'new-deficit' | 'existing-deficit' | 'inconclusive';
  /** Decimal integer strings preserve exact totals above Number.MAX_SAFE_INTEGER. */
  readonly beforeBytes?: string;
  readonly afterBytes?: string;
  readonly capacityBytes?: string;
  readonly deficitBytes?: string;
  readonly contributions: readonly CacheWorkingSetContribution[];
  readonly evidenceLevel: 'model_inferred';
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const identity = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_ID_LENGTH &&
  /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value);
const groupKey = (scope: string, cache: string): string => JSON.stringify([scope, cache]);
const familyKey = (family: string): string => family;
function fail(): never {
  throw new Error('invalid cache working set fit input');
}
function parseBytes(value: unknown): KnownBytes | UnresolvedBytes {
  if (!record(value)) return fail();
  if (
    value.state === 'known' &&
    Object.keys(value).length === 2 &&
    Number.isSafeInteger(value.bytes) &&
    (value.bytes as number) >= 0
  ) {
    return { state: 'known', bytes: value.bytes as number };
  }
  if ((value.state === 'unknown' || value.state === 'unset') && Object.keys(value).length === 1)
    return { state: value.state };
  return fail();
}
function parseFamilies(value: unknown): CacheWorkingSetFamily[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) return fail();
  const seen = new Set<string>();
  return value.map((entry) => {
    if (
      !record(entry) ||
      Object.keys(entry).some(
        (key) =>
          !['scope', 'cache', 'family', 'minimumResidentCount', 'minimumEntryBytes'].includes(key),
      )
    )
      return fail();
    if (
      !identity(entry.scope) ||
      !identity(entry.cache) ||
      !identity(entry.family) ||
      !Number.isSafeInteger(entry.minimumResidentCount) ||
      (entry.minimumResidentCount as number) < 0
    )
      return fail();
    const id = JSON.stringify([entry.scope, entry.cache, entry.family]);
    if (seen.has(id)) return fail();
    seen.add(id);
    return {
      scope: entry.scope,
      cache: entry.cache,
      family: entry.family,
      minimumResidentCount: entry.minimumResidentCount as number,
      minimumEntryBytes: parseBytes(entry.minimumEntryBytes),
    };
  });
}
function parseBudgets(value: unknown): CacheWorkingSetBudget[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) return fail();
  const seen = new Set<string>();
  return value.map((entry) => {
    if (
      !record(entry) ||
      Object.keys(entry).some((key) => !['scope', 'cache', 'usableCapacity'].includes(key)) ||
      !identity(entry.scope) ||
      !identity(entry.cache)
    )
      return fail();
    const id = groupKey(entry.scope, entry.cache);
    if (seen.has(id)) return fail();
    seen.add(id);
    return {
      scope: entry.scope,
      cache: entry.cache,
      usableCapacity: parseBytes(entry.usableCapacity),
    };
  });
}
function parseSnapshot(value: unknown): {
  complete: boolean;
  disjoint: boolean;
  families: CacheWorkingSetFamily[];
} {
  if (
    !record(value) ||
    Object.keys(value).some((key) => !['complete', 'disjoint', 'families'].includes(key)) ||
    typeof value.complete !== 'boolean' ||
    typeof value.disjoint !== 'boolean'
  )
    return fail();
  return {
    complete: value.complete,
    disjoint: value.disjoint,
    families: parseFamilies(value.families),
  };
}
function sum(families: readonly CacheWorkingSetFamily[]): bigint | null {
  let total = 0n;
  for (const family of families) {
    if (family.minimumEntryBytes.state !== 'known') return null;
    total += BigInt(family.minimumResidentCount) * BigInt(family.minimumEntryBytes.bytes);
  }
  return total;
}

/** Compares complete disjoint family inventories against explicit usable capacities. */
export function compareCacheWorkingSetFit(input: CompareCacheWorkingSetFitInput): {
  readonly validatorVersion: typeof CACHE_WORKING_SET_FIT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly observations: readonly CacheWorkingSetObservation[];
} {
  if (
    !record(input) ||
    Object.keys(input).some((key) => !['base', 'head', 'budgets'].includes(key)) ||
    !record(input.budgets) ||
    Object.keys(input.budgets).some((key) => key !== 'base' && key !== 'head')
  )
    return fail();
  const base = parseSnapshot(input.base);
  const head = parseSnapshot(input.head);
  const baseBudgets = parseBudgets(input.budgets.base);
  const headBudgets = parseBudgets(input.budgets.head);
  const familyMap = (families: readonly CacheWorkingSetFamily[]) => {
    const map = new Map<string, CacheWorkingSetFamily[]>();
    for (const family of families) {
      const id = groupKey(family.scope, family.cache);
      map.set(id, [...(map.get(id) ?? []), family]);
    }
    return map;
  };
  const beforeMap = familyMap(base.families);
  const afterMap = familyMap(head.families);
  const beforeBudget = new Map(baseBudgets.map((item) => [groupKey(item.scope, item.cache), item]));
  const afterBudget = new Map(headBudgets.map((item) => [groupKey(item.scope, item.cache), item]));
  const ids = [
    ...new Set([
      ...beforeMap.keys(),
      ...afterMap.keys(),
      ...beforeBudget.keys(),
      ...afterBudget.keys(),
    ]),
  ].sort(cmp);
  const observations: CacheWorkingSetObservation[] = [];

  for (const id of ids) {
    const beforeFamilies = beforeMap.get(id) ?? [];
    const afterFamilies = afterMap.get(id) ?? [];
    const representative =
      beforeFamilies[0] ?? afterFamilies[0] ?? beforeBudget.get(id)! ?? afterBudget.get(id)!;
    const beforeByFamily = new Map(beforeFamilies.map((item) => [familyKey(item.family), item]));
    const afterByFamily = new Map(afterFamilies.map((item) => [familyKey(item.family), item]));
    const names = [...new Set([...beforeByFamily.keys(), ...afterByFamily.keys()])].sort(cmp);
    const beforeCap = beforeBudget.get(id)?.usableCapacity;
    const afterCap = afterBudget.get(id)?.usableCapacity;
    const before = sum(beforeFamilies);
    const after = sum(afterFamilies);
    const familiesMatch =
      names.length === beforeFamilies.length && names.length === afterFamilies.length;
    const valid =
      base.complete &&
      head.complete &&
      base.disjoint &&
      head.disjoint &&
      familiesMatch &&
      beforeCap?.state === 'known' &&
      afterCap?.state === 'known' &&
      before !== null &&
      after !== null;
    const contributions = afterFamilies.some((family) => family.minimumEntryBytes.state !== 'known')
      ? []
      : afterFamilies
          .slice()
          .sort((a, b) => cmp(a.family, b.family))
          .map((family) => ({
            family: family.family,
            minimumResidentCount: family.minimumResidentCount,
            minimumEntryBytes: (family.minimumEntryBytes as KnownBytes).bytes,
            requiredBytes: (
              BigInt(family.minimumResidentCount) *
              BigInt((family.minimumEntryBytes as KnownBytes).bytes)
            ).toString(),
          }));
    let code: CacheWorkingSetObservation['code'] = 'inconclusive';
    if (valid) {
      const beforeCapacity = BigInt((beforeCap as KnownBytes).bytes);
      const afterCapacity = BigInt((afterCap as KnownBytes).bytes);
      const wasOver = before! > beforeCapacity;
      const isOver = after! > afterCapacity;
      code = !isOver ? 'within-capacity' : wasOver ? 'existing-deficit' : 'new-deficit';
    }
    observations.push({
      scope: representative.scope,
      cache: representative.cache,
      code,
      ...(valid
        ? {
            beforeBytes: before!.toString(),
            afterBytes: after!.toString(),
            capacityBytes: (afterCap as KnownBytes).bytes.toString(),
            ...(after! > BigInt((afterCap as KnownBytes).bytes)
              ? { deficitBytes: (after! - BigInt((afterCap as KnownBytes).bytes)).toString() }
              : {}),
          }
        : {}),
      contributions,
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    validatorVersion: CACHE_WORKING_SET_FIT_VERSION,
    evidenceLevel: 'model_inferred',
    observations,
  };
}
