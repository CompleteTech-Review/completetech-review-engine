import type {
  LoopQueryPoolWaveGroup,
  LoopQueryPoolWaveSite,
  LoopQueryPoolWaveSnapshot,
} from './loop-query-pool-waves.js';

/** Computes analytical pool saturation margins and wave sensitivity from caller-confirmed groups. */
export const LOOP_QUERY_POOL_SATURATION_MARGIN_VERSION = '1.0.0';

export interface LoopQueryPoolSaturationMarginInput {
  readonly before: LoopQueryPoolWaveSnapshot;
  readonly after: LoopQueryPoolWaveSnapshot;
  /** Caller-declared increment in simultaneous work applied to each pool independently. */
  readonly additionalCalls: number;
}

export interface PoolSaturationMargin {
  readonly poolIdentity: string;
  readonly capacity: number;
  readonly callCount: number;
  readonly minimumWaves: number;
  /** Additional calls this pool can absorb without increasing its own minimum wave count. */
  readonly poolHeadroom: number;
  /** Additional calls this pool can absorb without increasing the group's minimum wave count. */
  readonly groupHeadroom: number;
  /** Smallest increase in calls to this pool that adds another group wave. */
  readonly groupWaveTrigger: number;
  /** True when this pool ties for the group's minimum wave count. */
  readonly isBottleneck: boolean;
  /** Sensitivity evaluation for the caller-declared additionalCalls increment on this pool alone. */
  readonly projectedCallCount: number;
  readonly projectedPoolWaves: number;
  readonly projectedGroupWaves: number;
  readonly localWavesIncreased: boolean;
  readonly groupWavesIncreased: boolean;
  readonly localWaveHiddenBySibling: boolean;
}

export interface GroupSaturationMargin {
  readonly minimumWaves: number;
  readonly pools: readonly PoolSaturationMargin[];
}

export type LoopQueryPoolSaturationMarginResult =
  | {
      readonly validatorVersion: typeof LOOP_QUERY_POOL_SATURATION_MARGIN_VERSION;
      readonly status: 'complete';
      readonly evidenceLevel: 'model_inferred';
      readonly additionalCalls: number;
      readonly groups: readonly {
        readonly groupIdentity: string;
        readonly before: GroupSaturationMargin;
        readonly after: GroupSaturationMargin;
      }[];
    }
  | {
      readonly validatorVersion: typeof LOOP_QUERY_POOL_SATURATION_MARGIN_VERSION;
      readonly status: 'inconclusive';
      readonly evidenceLevel: 'model_inferred';
      readonly groups: readonly [];
    };

const ENTRY_LIMIT = 10_000;

function validText(value: unknown, limit = 512): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}

function siteKey(functionIdentity: string, siteIdentity: string): string {
  return `${functionIdentity.length}:${functionIdentity}${siteIdentity}`;
}

function waveCount(count: number, capacity: number): number {
  return Math.floor(count / capacity) + (count % capacity === 0 ? 0 : 1);
}

function inconclusive(): LoopQueryPoolSaturationMarginResult {
  return {
    validatorVersion: LOOP_QUERY_POOL_SATURATION_MARGIN_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    groups: [],
  };
}

function normalizeSnapshot(value: LoopQueryPoolWaveSnapshot) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites) ||
    !Array.isArray(value.groups) ||
    value.sites.length > ENTRY_LIMIT ||
    value.groups.length > ENTRY_LIMIT
  )
    throw new Error('invalid loop query pool wave snapshot');

  const sites = new Map<string, LoopQueryPoolWaveSite>();
  const capacities = new Map<string, number>();
  for (const site of value.sites) {
    if (
      !site ||
      typeof site !== 'object' ||
      Array.isArray(site) ||
      !validText(site.functionIdentity) ||
      !validText(site.siteIdentity) ||
      (site.callCount !== null && (!Number.isSafeInteger(site.callCount) || site.callCount < 0))
    )
      throw new Error('invalid loop query pool wave site');
    if (site.pool !== null) {
      if (
        !site.pool ||
        typeof site.pool !== 'object' ||
        Array.isArray(site.pool) ||
        !validText(site.pool.poolIdentity) ||
        !Number.isSafeInteger(site.pool.capacity) ||
        site.pool.capacity < 1
      )
        throw new Error('invalid loop query pool membership');
      const priorCapacity = capacities.get(site.pool.poolIdentity);
      if (priorCapacity !== undefined && priorCapacity !== site.pool.capacity)
        throw new Error('contradictory loop query pool capacity');
      capacities.set(site.pool.poolIdentity, site.pool.capacity);
    }
    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query pool wave site');
    sites.set(key, site);
  }

  const groups = new Map<string, LoopQueryPoolWaveGroup>();
  for (const group of value.groups) {
    if (
      !group ||
      typeof group !== 'object' ||
      Array.isArray(group) ||
      !validText(group.groupIdentity) ||
      !Array.isArray(group.sites) ||
      group.sites.length === 0 ||
      group.sites.length > ENTRY_LIMIT
    )
      throw new Error('invalid loop query dispatch group');
    if (groups.has(group.groupIdentity)) throw new Error('duplicate loop query dispatch group');
    const members = new Set<string>();
    for (const member of group.sites) {
      if (
        !member ||
        typeof member !== 'object' ||
        Array.isArray(member) ||
        !validText(member.functionIdentity) ||
        !validText(member.siteIdentity)
      )
        throw new Error('invalid loop query dispatch group member');
      const key = siteKey(member.functionIdentity, member.siteIdentity);
      if (members.has(key) || !sites.has(key))
        throw new Error('invalid loop query dispatch group membership');
      members.add(key);
    }
    groups.set(group.groupIdentity, {
      groupIdentity: group.groupIdentity,
      sites: [...members]
        .map((key) => {
          const member = sites.get(key)!;
          return { functionIdentity: member.functionIdentity, siteIdentity: member.siteIdentity };
        })
        .sort((a, b) =>
          siteKey(a.functionIdentity, a.siteIdentity).localeCompare(
            siteKey(b.functionIdentity, b.siteIdentity),
          ),
        ),
    });
  }
  return { complete: value.complete, sites, groups };
}

function analyzeGroup(
  group: LoopQueryPoolWaveGroup,
  sites: Map<string, LoopQueryPoolWaveSite>,
  additionalCalls: number,
): GroupSaturationMargin | null {
  const poolTotals = new Map<string, { capacity: number; count: number }>();
  for (const member of group.sites) {
    const site = sites.get(siteKey(member.functionIdentity, member.siteIdentity))!;
    if (site.callCount === null || site.pool === null) return null;
    const pool = poolTotals.get(site.pool.poolIdentity) ?? {
      capacity: site.pool.capacity,
      count: 0,
    };
    if (site.callCount > Number.MAX_SAFE_INTEGER - pool.count) return null;
    pool.count += site.callCount;
    poolTotals.set(site.pool.poolIdentity, pool);
  }

  let groupMinimumWaves = 0;
  const poolWaves = new Map<string, number>();
  for (const [poolIdentity, pool] of poolTotals) {
    const waves = waveCount(pool.count, pool.capacity);
    poolWaves.set(poolIdentity, waves);
    groupMinimumWaves = Math.max(groupMinimumWaves, waves);
  }

  const pools: PoolSaturationMargin[] = [];
  for (const [poolIdentity, pool] of [...poolTotals].sort(([a], [b]) => a.localeCompare(b))) {
    const minimumWaves = poolWaves.get(poolIdentity)!;
    const remainder = pool.count % pool.capacity;
    const poolHeadroom = remainder === 0 ? 0 : pool.capacity - remainder;
    const extraWaves = groupMinimumWaves - minimumWaves;
    if (extraWaves > 0 && extraWaves > Math.floor(Number.MAX_SAFE_INTEGER / pool.capacity)) {
      return null;
    }
    const siblingSlack = extraWaves * pool.capacity;
    if (poolHeadroom > Number.MAX_SAFE_INTEGER - siblingSlack) return null;
    const groupHeadroom = poolHeadroom + siblingSlack;
    if (groupHeadroom >= Number.MAX_SAFE_INTEGER) return null;
    const groupWaveTrigger = groupHeadroom + 1;

    if (additionalCalls > Number.MAX_SAFE_INTEGER - pool.count) return null;
    const projectedCallCount = pool.count + additionalCalls;
    const projectedPoolWaves = waveCount(projectedCallCount, pool.capacity);
    const projectedGroupWaves = Math.max(groupMinimumWaves, projectedPoolWaves);
    const localWavesIncreased = projectedPoolWaves > minimumWaves;
    const groupWavesIncreased = projectedGroupWaves > groupMinimumWaves;

    pools.push({
      poolIdentity,
      capacity: pool.capacity,
      callCount: pool.count,
      minimumWaves,
      poolHeadroom,
      groupHeadroom,
      groupWaveTrigger,
      isBottleneck: minimumWaves === groupMinimumWaves,
      projectedCallCount,
      projectedPoolWaves,
      projectedGroupWaves,
      localWavesIncreased,
      groupWavesIncreased,
      localWaveHiddenBySibling: localWavesIncreased && !groupWavesIncreased,
    });
  }

  return { minimumWaves: groupMinimumWaves, pools };
}

/**
 * Computes analytical saturation margins and wave sensitivity for each known pool
 * in caller-confirmed simultaneous dispatch groups.
 */
export function assessLoopQueryPoolSaturationMargin(
  input: LoopQueryPoolSaturationMarginInput,
): LoopQueryPoolSaturationMarginResult {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query pool saturation margin input');
  if (!Number.isSafeInteger(input.additionalCalls) || input.additionalCalls < 0)
    throw new Error('invalid loop query pool saturation additionalCalls');

  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (!before.complete || !after.complete || before.groups.size !== after.groups.size)
    return inconclusive();

  const results: Extract<
    LoopQueryPoolSaturationMarginResult,
    { status: 'complete' }
  >['groups'][number][] = [];
  for (const [groupIdentity, beforeGroup] of [...before.groups].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const afterGroup = after.groups.get(groupIdentity);
    if (!afterGroup || JSON.stringify(beforeGroup.sites) !== JSON.stringify(afterGroup.sites))
      return inconclusive();
    const beforeMargin = analyzeGroup(beforeGroup, before.sites, input.additionalCalls);
    const afterMargin = analyzeGroup(afterGroup, after.sites, input.additionalCalls);
    if (!beforeMargin || !afterMargin) return inconclusive();
    results.push({ groupIdentity, before: beforeMargin, after: afterMargin });
  }

  return {
    validatorVersion: LOOP_QUERY_POOL_SATURATION_MARGIN_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    additionalCalls: input.additionalCalls,
    groups: results,
  };
}
