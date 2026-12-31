/** Computes analytical query dispatch wave lower bounds from caller-confirmed groups. */
export const LOOP_QUERY_POOL_WAVES_VERSION = '1.0.0';

export interface LoopQueryPoolWaveSite {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  /** Normalized query call count for the analyzed loop, or null when unknown. */
  readonly callCount: number | null;
  /** Null means the caller cannot establish bounded pool membership. */
  readonly pool: { readonly poolIdentity: string; readonly capacity: number } | null;
}

export interface LoopQueryPoolWaveGroup {
  readonly groupIdentity: string;
  /** Sites the caller confirms may dispatch simultaneously. */
  readonly sites: readonly {
    readonly functionIdentity: string;
    readonly siteIdentity: string;
  }[];
}

export interface LoopQueryPoolWaveSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryPoolWaveSite[];
  readonly groups: readonly LoopQueryPoolWaveGroup[];
}

export interface LoopQueryPoolWavesInput {
  readonly before: LoopQueryPoolWaveSnapshot;
  readonly after: LoopQueryPoolWaveSnapshot;
}

interface WaveEstimate {
  readonly minimumWaves: number;
  /** Largest lower bound if each site used its pool without competing sites. */
  readonly largestPerSiteWaves: number;
  /** Additional waves caused by simultaneous sites sharing pools. */
  readonly contentionWaves: number;
}

export type LoopQueryPoolWavesResult =
  | {
      readonly validatorVersion: typeof LOOP_QUERY_POOL_WAVES_VERSION;
      readonly status: 'complete';
      readonly evidenceLevel: 'model_inferred';
      readonly groups: readonly {
        readonly groupIdentity: string;
        readonly before: WaveEstimate;
        readonly after: WaveEstimate;
        readonly contentionWavesIncreased: boolean;
      }[];
    }
  | {
      readonly validatorVersion: typeof LOOP_QUERY_POOL_WAVES_VERSION;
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

function inconclusive(): LoopQueryPoolWavesResult {
  return {
    validatorVersion: LOOP_QUERY_POOL_WAVES_VERSION,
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

function estimate(
  group: LoopQueryPoolWaveGroup,
  sites: Map<string, LoopQueryPoolWaveSite>,
): WaveEstimate | null {
  const poolCounts = new Map<string, { capacity: number; count: number }>();
  let largestPerSiteWaves = 0;
  for (const member of group.sites) {
    const site = sites.get(siteKey(member.functionIdentity, member.siteIdentity))!;
    if (site.callCount === null || site.pool === null) return null;
    const siteWaves =
      Math.floor(site.callCount / site.pool.capacity) +
      (site.callCount % site.pool.capacity === 0 ? 0 : 1);
    largestPerSiteWaves = Math.max(largestPerSiteWaves, siteWaves);
    const pool = poolCounts.get(site.pool.poolIdentity) ?? {
      capacity: site.pool.capacity,
      count: 0,
    };
    if (site.callCount > Number.MAX_SAFE_INTEGER - pool.count) return null;
    pool.count += site.callCount;
    poolCounts.set(site.pool.poolIdentity, pool);
  }
  let minimumWaves = 0;
  for (const pool of poolCounts.values()) {
    const waves =
      Math.floor(pool.count / pool.capacity) + (pool.count % pool.capacity === 0 ? 0 : 1);
    minimumWaves = Math.max(minimumWaves, waves);
  }
  return { minimumWaves, largestPerSiteWaves, contentionWaves: minimumWaves - largestPerSiteWaves };
}

/** Caller supplies normalized call counts, pool membership, and simultaneous dispatch groups. */
export function assessLoopQueryPoolWaves(input: LoopQueryPoolWavesInput): LoopQueryPoolWavesResult {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query pool waves input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (!before.complete || !after.complete || before.groups.size !== after.groups.size)
    return inconclusive();

  const results: Extract<LoopQueryPoolWavesResult, { status: 'complete' }>['groups'][number][] = [];
  for (const [groupIdentity, beforeGroup] of [...before.groups].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const afterGroup = after.groups.get(groupIdentity);
    if (!afterGroup || JSON.stringify(beforeGroup.sites) !== JSON.stringify(afterGroup.sites))
      return inconclusive();
    const beforeEstimate = estimate(beforeGroup, before.sites);
    const afterEstimate = estimate(afterGroup, after.sites);
    if (!beforeEstimate || !afterEstimate) return inconclusive();
    results.push({
      groupIdentity,
      before: beforeEstimate,
      after: afterEstimate,
      contentionWavesIncreased: afterEstimate.contentionWaves > beforeEstimate.contentionWaves,
    });
  }
  return {
    validatorVersion: LOOP_QUERY_POOL_WAVES_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    groups: results,
  };
}
